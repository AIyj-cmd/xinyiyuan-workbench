"""Read main-body paragraphs and their embedded images from an OOXML Word document."""

import base64
import hashlib
from io import BytesIO
from itertools import groupby
import json
from pathlib import Path
import posixpath
import re
import sys
import unicodedata
from urllib.parse import unquote, urlsplit
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile


WORD_NAMESPACES = (
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "http://purl.oclc.org/ooxml/wordprocessingml/main",
)
REL_NAMESPACES = (
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "http://purl.oclc.org/ooxml/officeDocument/relationships",
)
MC = "{http://schemas.openxmlformats.org/markup-compatibility/2006}"
MAX_XML = 16 * 1024 * 1024
MAX_IMAGE_BYTES = 40 * 1024 * 1024
PASSWORD_HINT = "文件受密码保护，请在 Word 中另存为无密码的文档后重试。"
INVALID_HINT = "文件损坏或格式与扩展名不符，请用 Word 打开并另存为 .docx 后重试。"


class ImportProblem(Exception):
    pass


class WordTree(ET.TreeBuilder):
    def doctype(self, name, public_id, system_id):
        raise ImportProblem("文档 XML 含有不支持的类型声明，请另存为 .docx 后重试。")


def read_xml(archive, path):
    entry = archive.getinfo(path)
    if entry.flag_bits & 1:
        raise ImportProblem(PASSWORD_HINT)
    if entry.file_size > MAX_XML:
        raise ImportProblem("文档内部结构过大，请拆分文章后重试。")
    with archive.open(entry) as stream:
        data = stream.read(MAX_XML + 1)
    if len(data) > MAX_XML:
        raise ImportProblem("文档内部结构过大，请拆分文章后重试。")
    return ET.fromstring(data, parser=ET.XMLParser(target=WordTree()))


def children(node):
    if node.tag == MC + "AlternateContent":
        branch = node.find(MC + "Choice")
        if branch is None:
            branch = node.find(MC + "Fallback")
        return list(branch) if branch is not None else []
    return node


def drawing_elements(node):
    yield node
    for child in children(node):
        yield from drawing_elements(child)


def browser_image(data):
    try:
        from PIL import Image, ImageOps
    except ImportError:
        raise ImportProblem("本机需要安装 Python Pillow 才能读取 Word 配图。")
    try:
        with Image.open(BytesIO(data)) as image:
            if image.width * image.height > 64_000_000 or max(image.size) > 65535:
                raise ImportProblem("单张配图尺寸过大，请在 Word 中压缩后重试。")
            types = {"PNG": "image/png", "JPEG": "image/jpeg", "GIF": "image/gif", "WEBP": "image/webp"}
            if image.format in types:
                mime = types[image.format]
                width, height = image.size
                if image.format == "JPEG" and image.getexif().get(274) in (5, 6, 7, 8):
                    width, height = height, width
                image.verify()
                return data, mime, width, height
            if image.format in ("BMP", "TIFF"):
                output = BytesIO()
                converted = ImageOps.exif_transpose(image).convert("RGBA")
                converted.save(output, format="PNG")
                return output.getvalue(), "image/png", *converted.size
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        pass
    raise ImportProblem("正文配图损坏或格式不受支持，请在 Word 中转换为 PNG 或 JPEG 后重试。")


class WordImages:
    def __init__(self, archive, directory):
        self.archive = archive
        self.directory = directory
        self.relationships = {}
        rels = "word/_rels/document.xml.rels"
        if rels in archive.namelist():
            self.relationships = {r.get("Id"): r for r in read_xml(archive, rels)}
        self.parts = {}
        self.types = {}
        self.count = 0
        self.bytes_read = 0
        self.bytes_written = 0

    def load(self, ref):
        rel = self.relationships.get(ref)
        if rel is None or not (rel.get("Type") or "").endswith("/image"):
            raise ImportProblem("正文配图的文档关联已丢失，请在 Word 中重新嵌入该图。")
        url = urlsplit(rel.get("Target", ""))
        if rel.get("TargetMode") == "External" or url.scheme or url.netloc:
            raise ImportProblem("文档含外链图片，请在 Word 中将图片嵌入文档后再导入。")
        target = unquote(url.path)
        part = posixpath.normpath(posixpath.join("word", target)).lstrip("/")
        if part not in self.parts:
            try:
                entry = self.archive.getinfo(part)
            except KeyError:
                raise ImportProblem("找不到正文引用的配图，请在 Word 中重新嵌入该图。")
            if entry.flag_bits & 1:
                raise ImportProblem(PASSWORD_HINT)
            self.bytes_read += entry.file_size
            if self.bytes_read > MAX_IMAGE_BYTES:
                raise ImportProblem("文档内配图过大，请压缩图片或拆分文章。")
            data, mime, width, height = browser_image(self.archive.read(entry))
            key = hashlib.sha256(data).hexdigest()
            if key not in self.types:
                self.bytes_written += len(data)
                if self.bytes_written > MAX_IMAGE_BYTES:
                    raise ImportProblem("文档内配图过大，请压缩图片或拆分文章。")
                (self.directory / key).write_bytes(data)
                self.types[key] = mime
            self.parts[part] = (key, width, height)
        return self.parts[part]

    def markdown(self, drawing):
        elements = list(drawing_elements(drawing))
        desc = next((n.get("descr") or n.get("title") for n in elements
                     if n.tag.rsplit("}", 1)[-1] in ("docPr", "cNvPr", "imagedata")
                     and (n.get("descr") or n.get("title"))), "")
        for el in elements:
            kind = el.tag.rsplit("}", 1)[-1]
            if kind not in ("blip", "imagedata"):
                continue
            ref = next((el.get(f"{{{ns}}}{attr}") for attr in ("embed", "id", "link")
                        for ns in REL_NAMESPACES if el.get(f"{{{ns}}}{attr}")), None)
            if not ref:
                raise ImportProblem("无法识别正文配图，请在 Word 中重新嵌入该图。")
            key, width, height = self.load(ref)
            self.count += 1
            alt = " ".join(desc.split())[:240] or f"正文配图 {self.count}"
            alt = re.sub(r"([\\\[\]*_`<>!~&])", r"\\\1", alt)
            yield f"![{alt}](/api/word-images/{key}?w={width}&h={height})"


class WordBold:
    """Resolve the Word run properties that determine bold in body text."""
    def __init__(self, w, root):
        self.w = w
        self.styles = {}
        self.defaults = {}
        self.cache = {}
        self.base = (False, False)
        if root is not None:
            self.base = self.direct(root.find(f"{w}docDefaults/{w}rPrDefault/{w}rPr"), self.base)
            for style in root.findall(w + "style"):
                key = style.get(w + "styleId")
                self.styles[key] = style
                if style.get(w + "default") in ("1", "true", "on"):
                    self.defaults[style.get(w + "type")] = key

    def prop(self, node, name):
        el = node.find(self.w + name) if node is not None else None
        return el.get(self.w + "val", "1").lower() not in ("0", "false", "off") if el is not None else None

    def direct(self, props, inherited):
        result = []
        for name, previous in zip(("b", "bCs"), inherited):
            value = self.prop(props, name)
            result.append(previous if value is None else value)
        return tuple(result)

    def toggles(self, key):
        if key in self.cache:
            return self.cache[key]
        state = [False, False]
        seen = set()
        current = key
        while current in self.styles and current not in seen:
            seen.add(current)
            style = self.styles[current]
            props = style.find(self.w + "rPr")
            # In a style, an enabled toggle inverts the inherited value. In a run, it sets it.
            for i, name in enumerate(("b", "bCs")):
                if self.prop(props, name):
                    state[i] = not state[i]
            parent = style.find(self.w + "basedOn")
            current = parent.get(self.w + "val") if parent is not None else None
        self.cache[key] = tuple(state)
        return self.cache[key]

    def apply_style(self, state, key, kind):
        flip = self.toggles(key or self.defaults.get(kind))
        return tuple(a != b for a, b in zip(state, flip))

    def run(self, node, paragraph):
        props = node.find(self.w + "rPr")
        style = props.find(self.w + "rStyle") if props is not None else None
        inherited = self.apply_style(paragraph, style.get(self.w + "val") if style is not None else "", "character")
        normal, complex_bold = self.direct(props, inherited)
        if self.prop(props, "cs") or self.prop(props, "rtl"):
            return complex_bold, complex_bold
        return normal, complex_bold


def word_markdown(parts):
    # Images are already encoded Markdown. Run boundaries, including spelling/proofing breaks,
    # are not visible in Word and must not create adjacent, ambiguous ** delimiters.
    groups = []
    for kind, runs in groupby(parts, key=lambda item: item[0]):
        text = "".join(value for _, value in runs)
        if kind != "bold":
            groups.append((kind, text))
            continue
        for line in re.split(r"(\n)", text):
            trimmed = line.strip()
            if not trimmed:
                if line:
                    groups.append(("text", line))
                continue
            leading = len(line) - len(line.lstrip())
            if leading:
                groups.append(("text", line[:leading]))
            groups.append(("bold", trimmed))
            trailing = line[len(line.rstrip()):]
            if trailing:
                groups.append(("text", trailing))

    def punctuation(char):
        return unicodedata.category(char)[0] in "PS"

    def literal(text):
        return re.sub(r"([\\*`_~\[\]<>&])", r"\\\1", text)

    output = []
    for i, (kind, text) in enumerate(groups):
        if kind == "image":
            output.append(text)
        elif kind == "bold":
            output.append("**" + literal(text) + "**")
        elif text:
            # CommonMark will otherwise print the stars in e.g. 中文**重点：**下文.
            # An entity on the unstyled side preserves the exact visible text and word spacing.
            left = i > 0 and groups[i-1][0] == "bold" and punctuation(groups[i-1][1][-1])
            right = i+1 < len(groups) and groups[i+1][0] == "bold" and punctuation(groups[i+1][1][0])
            def boundary(char):
                return not char.isspace() and not punctuation(char)
            start = bool(left and boundary(text[0]))
            end = bool(right and boundary(text[-1]))
            if start:
                output.append(f"&#{ord(text[0])};")
            output.append(literal(text[int(start):len(text)-int(end)]))
            if end and (len(text) > 1 or not start):
                output.append(f"&#{ord(text[-1])};")
    markup = "".join(output).strip()
    # A literal list number or heading at the start of a Word line is still ordinary text.
    markup = re.sub(r"(?m)^([ \t]{0,3})(#{1,6}|[-+])(?=[ \t]|$)", r"\1\\\2", markup)
    return re.sub(r"(?m)^([ \t]{0,3}\d{1,9})([.)])(?=[ \t])", r"\1\\\2", markup)


def docx_blocks(archive, images):
    root = read_xml(archive, "word/document.xml")
    w = next(("{" + ns + "}" for ns in WORD_NAMESPACES if root.tag == "{" + ns + "}document"), None)
    body = root.find(w + "body") if w else None
    if body is None:
        raise ImportProblem(INVALID_HINT)
    styles = {}
    style_root = read_xml(archive, "word/styles.xml") if "word/styles.xml" in archive.namelist() else None
    weights = WordBold(w, style_root)
    if style_root is not None:
        for style in style_root.findall(w + "style"):
            name = style.find(w + "name")
            if name is not None:
                styles[style.get(w + "styleId")] = name.get(w + "val", "")

    ignored = {w + tag for tag in ("del", "moveFrom", "object")}
    drawings = {w + "drawing", w + "pict"}
    characters = {w + "tab": "\t", w + "br": "\n", w + "cr": "\n", w + "noBreakHyphen": "‑"}

    def inline(node, paragraph, bold):
        if node.tag == w + "r":
            bold = weights.run(node, paragraph)
        if node.tag == w + "t" or node.tag in characters:
            text = (node.text or "") if node.tag == w + "t" else characters[node.tag]
            if bold[0] == bold[1]:
                yield ("bold" if bold[0] else "text"), text
            else:
                for cs, chars in groupby(text, key=lambda c: unicodedata.bidirectional(c) in ("R", "AL", "AN")):
                    yield ("bold" if bold[int(cs)] else "text"), "".join(chars)
        elif node.tag in drawings:
            for marker in images.markdown(node):
                yield "image", marker
        elif node.tag not in ignored and node.tag not in (w + "pPr", w + "rPr"):
            for child in children(node):
                yield from inline(child, paragraph, bold)

    def table_rows(node):
        for child in children(node):
            if child.tag == w + "tr":
                yield child
            elif child.tag not in ignored and child.tag != w + "tbl":
                yield from table_rows(child)

    def column_count(node, tag, default):
        el = node.find(tag)
        if el is None:
            return default
        value = el.get(w + "val", "")
        # Word supports at most 63 columns. Never allocate using an untrusted span.
        return min(63, int(value)) if value.isascii() and value.isdigit() and len(value) <= 4 else default

    def read_table(table):
        rows, old_rows = [], []
        for tr in table_rows(table):
            cells = [list(blocks(cell)) for cell in tr.findall(w + "tc")]
            if not cells:
                continue
            # Keep the precise previous representation so that user-edited drafts are distinguishable.
            legacy_cells = [[part for block in cell for part in block.get("legacyRows", [block])] for cell in cells]
            legacy = {}
            for key in ("plain", "unformatted", "content", "pictures"):
                values = [" ".join((b.get("legacyContent", b[key]) if key == "content" else b[key])
                                    for b in cell if b[key]) for cell in legacy_cells]
                legacy[key] = (" ".join(v for v in values if v) if key == "pictures" else
                               " ｜ ".join(values) if any(values) else "")
            if legacy["content"]:
                old_rows.append(legacy)
            row = [""] * column_count(tr, f"{w}trPr/{w}gridBefore", 0)
            for cell, xml_cell in zip(legacy_cells, tr.findall(w + "tc")):
                value = " ".join(b["content"] for b in cell if b["content"])
                row.append(re.sub(r"[\r\n]+", " ", value).replace("|", r"\|"))
                row.extend([""] * (column_count(xml_cell, f"{w}tcPr/{w}gridSpan", 1) - 1))
            rows.append(row)
        if not old_rows:
            return None
        width = max(map(len, rows))
        if len(rows) * width > 125000:
            raise ImportProblem("文档表格过大，请拆分后导入。")
        lines = ["| " + " | ".join(row + [""] * (width - len(row))) + " |" for row in rows]
        lines.insert(1, "| " + " | ".join(["---"] * width) + " |")
        return {"plain": "", "pictures": "", "content": "\n".join(lines), "legacyRows": old_rows}

    def blocks(node):
        number = 0
        for child in children(node):
            if child.tag == w + "p":
                style = child.find(f"{w}pPr/{w}pStyle")
                style_id = style.get(w + "val", "") if style is not None else ""
                paragraph = weights.apply_style(weights.base, style_id, "paragraph")
                parts = list(inline(child, paragraph, paragraph))
                unformatted = "".join(value for _, value in parts).strip()
                if not unformatted:
                    continue
                content = word_markdown(parts)
                plain = "".join(value for kind, value in parts if kind != "image").strip()
                pictures = " ".join(value for kind, value in parts if kind == "image")
                is_title = any(re.sub(r"\s+", "", s).casefold() in
                               {"title", "heading1", "标题", "标题1", "一级标题"}
                               for s in (style_id, styles.get(style_id, "")))
                block = {"plain": plain, "unformatted": unformatted, "content": content, "pictures": pictures, "titleStyle": is_title}
                # The workbench Word renderer uses the built-in list styles. Their markers live in
                # the numbering part, outside w:t. Restore them for publishing ordinary body lists.
                list_style = re.sub(r"\s+", "", styles.get(style_id, style_id)).casefold()
                if list_style == "listnumber":
                    number += 1
                    block["legacyContent"] = content
                    block["content"] = f"{number}. {content}"
                else:
                    number = 0
                    if list_style == "listbullet":
                        block["legacyContent"] = content
                        block["content"] = "- " + content
                yield block
            elif child.tag == w + "tbl":
                number = 0
                table = read_table(child)
                if table:
                    yield table
            elif child.tag not in ignored:
                yield from blocks(child)

    return list(blocks(body))


if __name__ == "__main__":
    try:
        with ZipFile(BytesIO(sys.stdin.buffer.read())) as archive:
            images = WordImages(archive, Path(sys.argv[1]))
            blocks = docx_blocks(archive, images)
            result = {"blocks": blocks, "images": images.types, "imageCount": images.count}
            if "--preview" in sys.argv[2:] and images.types:
                from PIL import Image, ImageOps
                first_file = images.directory / next(iter(images.types))
                with Image.open(first_file) as image:
                    image.thumbnail((280, 180))
                    thumbnail = ImageOps.exif_transpose(image).convert("RGB")
                    output = BytesIO()
                    thumbnail.save(output, format="JPEG", quality=78)
                    result["thumbnail"] = "data:image/jpeg;base64," + base64.b64encode(output.getvalue()).decode("ascii")
    except ImportProblem as error:
        result = {"error": str(error)}
    except (BadZipFile, OSError, KeyError, IndexError, ValueError, ET.ParseError, RecursionError, NotImplementedError):
        result = {"error": INVALID_HINT}
    print(json.dumps(result, ensure_ascii=False))
