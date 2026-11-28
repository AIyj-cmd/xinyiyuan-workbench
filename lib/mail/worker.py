"""Read the AliMail inbox and process workbench mail jobs."""
import email
from email import policy
from email.errors import MessageError
from email.utils import parsedate_to_datetime, getaddresses
from html.parser import HTMLParser
import imaplib
import json
import re
import ssl
import sys
from datetime import timezone

HOST = "imap.qiye.aliyun.com"
BATCH = 40
PREFIX = 128 * 1024


class MailError(Exception):
    pass


class PlainHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.hidden_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "head"):
            self.hidden_depth += 1
        if tag in ("p", "div", "br", "tr", "li", "h1", "h2", "h3"):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "head") and self.hidden_depth:
            self.hidden_depth -= 1
        if tag in ("p", "div", "tr", "li"):
            self.parts.append("\n")

    def handle_data(self, text):
        if not self.hidden_depth:
            self.parts.append(text)


def plaintext(msg):
    part = msg.get_body(preferencelist=("plain", "html"))
    if part is None:
        return ""
    data = part.get_payload(decode=True) or b""
    try:
        text = data.decode(part.get_content_charset() or "utf-8", errors="replace")
    except LookupError:
        text = data.decode("utf-8", errors="replace")
    if part.get_content_subtype() == "html":
        parser = PlainHTML()
        parser.feed(text)
        text = "".join(parser.parts)
    return "\n".join(line.strip() for line in text.splitlines() if line.strip()).replace("\x00", "")


RULES = [
    ("service", ("售后", "投诉", "破损", "错发", "漏发", "退款", "退换", "丢件", "complaint", "damaged", "refund"),
     "核对来信中的订单和异常情况，跟进处理结果。"),
    ("inquiry", ("询价", "询盘", "报价", "咨询", "仓储需求", "代发需求", "想了解", "怎么收费", "多少钱", "询问", "官网留言",
                 "contact form", "quotation", "quote", "inquiry", "pricing"),
     "跟进客户需求，确认货品、单量和期望服务。"),
    ("partner", ("合作", "商务对接", "渠道对接", "partnership", "collaboration"),
     "了解合作范围和对接人，确认下一步。"),
    ("notice", ("系统通知", "登录提醒", "验证码", "安全提醒", "自动通知", "验证邮件", "newsletter", "verification code", "no-reply", "noreply"),
     "阅览通知，按需要处理。"),
]


def header_text(msg, key, fallback):
    try:
        return str(msg.get(key) or fallback)[:500]
    except (MessageError, ValueError, IndexError):
        return next((v[:500] for k, v in msg.raw_items() if k.lower() == key.lower()), fallback)


def parse_letter(raw, meta, rule):
    msg = email.message_from_bytes(raw, policy=policy.default)
    subject = header_text(msg, "Subject", "（无主题）")
    sender = header_text(msg, "From", "")
    if rule and rule.casefold() not in (sender + "\n" + subject).casefold():
        return None
    size = re.search(rb"RFC822\.SIZE\s+(\d+)", meta, re.I)
    clipped = size is not None and int(size[1]) > len(raw)
    try:
        text = plaintext(msg)
    except (MessageError, ValueError, IndexError, AssertionError):
        # A broken HTML or MIME part should still leave a readable envelope in the inbox.
        text, clipped = "", True
    clipped = clipped or len(text) > 20000
    date = re.search(rb'INTERNALDATE "([^"]+)"', meta, re.I)
    try:
        stamp = parsedate_to_datetime(date[1].decode().replace("-", " ", 2) if date else str(msg.get("Date", "")))
        if stamp.tzinfo is None:
            stamp = stamp.replace(tzinfo=timezone.utc)
        when = int(stamp.timestamp() * 1000)
    except (ValueError, TypeError, OverflowError):
        when = 0
    terms = (subject + "\n" + text[:2500] + "\n" + sender).casefold()
    category, action = "other", "查看来信，判断是否需要回复。"
    for kind, keywords, suggestion in RULES:
        if any(word in terms for word in keywords):
            category, action = kind, suggestion
            break
    lines = [line for line in text.splitlines() if line and not line.startswith(">")]
    form_fields = ("留言内容", "客户需求", "咨询内容", "询盘内容", "需求描述", "message:", "message：")
    key_lines = []
    for index, line in enumerate(lines):
        if line.lower().startswith(form_fields):
            value = re.split(r"[:：]", line, maxsplit=1)
            detail = value[-1].strip() if len(value) > 1 else ""
            if not detail and index + 1 < len(lines):
                detail = lines[index + 1]
            if detail:
                key_lines.append(detail)
    excerpt = " ".join(key_lines or lines) or subject
    try:
        reply_headers = msg.get_all("Reply-To") or msg.get_all("From") or []
        addresses = getaddresses([str(value) for value in reply_headers])
    except (MessageError, ValueError, IndexError):
        addresses = []
    reply_address = addresses[0][1] if len(addresses) == 1 else ""
    return {"uid": int(re.search(rb"\bUID\s+(\d+)", meta, re.I)[1]), "subject": subject, "sender": sender,
            "replyAddress": reply_address,
            "received": when, "body": text[:20000], "clipped": bool(clipped), "category": category,
            "summary": excerpt[:180] + ("…" if len(excerpt) > 180 else ""), "action": action}


def collect(client, job, validity):
    ok, listing = client.uid("SEARCH", None, "ALL")
    if ok != "OK":
        raise MailError("收件箱暂时无法列出邮件，请重试。")
    uids = sorted({int(v) for v in listing[0].split()})
    same = validity == job.get("validity")
    newest = job.get("newest", 0) if same else 0
    oldest = job.get("oldest", 0) if same else 0
    if same and oldest and job["op"] == "older":
        selected = [v for v in uids if v < oldest][-BATCH:]
    elif same and newest:
        selected = [v for v in uids if v > newest][:BATCH]
    else:
        selected = uids[-BATCH:]
    letters = []
    for start in range(0, len(selected), 8):
        chunk = selected[start:start + 8]
        ok, rows = client.uid("FETCH", ",".join(map(str, chunk)), f"(UID RFC822.SIZE INTERNALDATE BODY.PEEK[]<0.{PREFIX}>)")
        if ok != "OK":
            raise MailError("阿里邮箱未能读取这批邮件，请重试。")
        for row in rows:
            if isinstance(row, tuple) and isinstance(row[1], bytes):
                letter = parse_letter(row[1], row[0], job.get("rule", ""))
                if letter:
                    letters.append(letter)
    if selected:
        newest = max(newest, selected[-1])
        oldest = min(oldest or selected[0], selected[0])
    return {"validity": validity, "newest": newest, "oldest": oldest, "letters": letters,
            "hasOlder": bool(uids and oldest > uids[0]), "hasNewer": bool(uids and newest < uids[-1])}


def inbox(job):
    try:
        with imaplib.IMAP4_SSL(HOST, 993, ssl_context=ssl.create_default_context(), timeout=18) as client:
            try:
                client.login(job["address"], job["secret"])
            except imaplib.IMAP4.error:
                raise MailError("邮箱验证未通过。请检查完整邮箱地址、三方客户端安全密码及账号的 IMAP 权限。") from None
            if client.select("INBOX", readonly=True)[0] != "OK":
                raise MailError("无法打开收件箱，请检查阿里邮箱的 IMAP 权限。")
            if job["op"] == "verify":
                return {"verified": True}
            values = client.response("UIDVALIDITY")[1]
            if not values or not values[0] or not values[0].isdigit():
                raise MailError("邮箱未返回有效的收件箱版本，请稍后重试。")
            return collect(client, job, values[0].decode())
    except (OSError, imaplib.IMAP4.error):
        raise MailError("暂时无法连接阿里邮箱的加密收信服务，请稍后重试。") from None


if __name__ == "__main__":
    try:
        job = json.load(sys.stdin)
        if job.get("op") not in {"verify", "sync", "older"}:
            raise MailError("不支持的收信操作。")
        result = inbox(job)
    except MailError as error:
        result = {"error": str(error)}
    except Exception:
        result = {"error": "未能解析邮箱返回的数据，请稍后重试。"}
    print(json.dumps(result, ensure_ascii=False))
