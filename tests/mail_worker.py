import sys
import smtplib
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib/mail"))
from worker import collect, inbox, parse_letter, send_outbound


def source(uid, subject="官网留言：仓储报价"):
    message = EmailMessage()
    message["From"] = "示例客户 <buyer@example.test>"
    message["Subject"] = subject
    message.set_content("网站表单系统\n留言内容：鞋服需要分仓报价。\n请联系我。")
    message.add_alternative("<p>HTML 备用正文</p>", subtype="html")
    message.add_attachment(b"attachment content", maintype="application", subtype="octet-stream", filename="test.txt")
    raw = message.as_bytes()
    meta = f'1 (UID {uid} RFC822.SIZE {len(raw)} INTERNALDATE "24-Nov-2026 10:02:01 +0800"'.encode()
    return meta, raw


class FakeInbox:
    def __init__(self):
        self.ids = list(range(101, 151))
        self.fetches = []
        self.readonly = None

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def login(self, address, secret):
        assert address == "office@example.test" and secret == "fixture"

    def select(self, folder, readonly=False):
        assert folder == "INBOX"
        self.readonly = readonly
        return "OK", []

    def response(self, flag):
        assert flag == "UIDVALIDITY"
        return flag, [b"88"]

    def uid(self, method, *args):
        if method == "SEARCH":
            return "OK", [" ".join(map(str, self.ids)).encode()]
        assert method == "FETCH" and "BODY.PEEK[]" in args[1]
        ids = [int(i) for i in args[0].split(",")]
        self.fetches.extend(ids)
        return "OK", [source(uid, "系统通知" if uid == 101 else "官网留言") for uid in ids]


if __name__ == "__main__":
    outbound = {"op": "send-customer", "address": "office@example.test", "secret": "fixture",
                "to": "buyer@example.test", "subject": "仓配资料", "body": "资料说明",
                "messageId": "<test-01@example.test>"}
    with patch("worker.smtplib.SMTP_SSL") as smtp:
        client = smtp.return_value
        assert send_outbound(outbound) == {"state": "sent"}
        args, kwargs = client.send_message.call_args
        assert args[0]["Message-ID"] == outbound["messageId"]
        assert kwargs["to_addrs"] == [outbound["to"]]
        for code, outcome in [(550, "refused"), (451, "retry")]:
            client.send_message.side_effect = smtplib.SMTPRecipientsRefused({outbound["to"]: (code, b"fixture")})
            assert send_outbound(outbound) == {"state": outcome}
        client.send_message.side_effect = smtplib.SMTPServerDisconnected("fixture")
        assert send_outbound(outbound) == {"state": "unknown"}
        client.login.side_effect = smtplib.SMTPServerDisconnected("fixture")
        assert send_outbound(outbound) == {"state": "retry"}
    header, raw = source(123)
    letter = parse_letter(raw, header, "官网")
    assert letter["uid"] == 123 and letter["category"] == "inquiry" and letter["summary"] == "鞋服需要分仓报价。"
    assert letter["replyAddress"] == "buyer@example.test"
    assert parse_letter(b"Reply-To: other@example.test\r\n" + raw, header, "")["replyAddress"] == "other@example.test"
    assert parse_letter(b"Reply-To: a@example.test,b@example.test\r\n" + raw, header, "")["replyAddress"] == ""
    assert letter["received"] > 0 and "attachment" not in letter["body"]
    assert parse_letter(raw, header, "absent") is None
    html = EmailMessage()
    html["Subject"] = "系统通知"
    html.set_content("<html><head><title>HIDDEN</title></head><body><p>已收件</p><style>HIDDEN</style><p>下一行</p></body></html>", subtype="html")
    text = parse_letter(html.as_bytes(), b'1 (UID 8 RFC822.SIZE 234567)', "")
    assert text["category"] == "notice" and text["body"] == "已收件\n下一行" and text["clipped"]
    client = FakeInbox()
    job = {"address":"office@example.test", "secret":"fixture", "rule":"官网", "op":"sync"}
    with patch("worker.imaplib.IMAP4_SSL", return_value=client) as connection:
        first = inbox(job)
        assert client.readonly is True and connection.call_args.args == ("imap.qiye.aliyun.com", 993)
    assert client.fetches == list(range(111,151)) and first["hasOlder"]
    cursor = {k:first[k] for k in ("oldest","newest","validity")}
    assert collect(client, {**job,**cursor}, "88")["letters"] == []
    older = collect(client,{**job, **cursor, "op":"older"}, "88")
    assert len(older["letters"]) == 9 and older["oldest"] == 101 and not older["hasOlder"]
    client.ids.extend(range(151,195))
    fresh = collect(client,{**job,**cursor}, "88")
    assert fresh["newest"] == 190 and fresh["hasNewer"]
    assert collect(client,{**job,**cursor}, "89")["oldest"] == 155
