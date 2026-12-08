"""Print the text of a document for doc-to-map, or say which image file to Read.

docx: headings as '#' lines, list items as '- ', paragraphs, tables as ' | ' rows.
xlsx: each sheet as '## <name>' and ' | ' rows, capped at --max-rows.
pptx: each slide as '## Slide <n>' with its text, then its speaker notes as '> ' lines.
pdf (needs pypdf): the bookmarks, then '## Page <n>' with its text; pages with no text or with
  images are marked and listed at the end, so only those need reading as pages.
Images: png, jpg, gif and webp are read as they are, unless they're big; then (with Pillow) a
  smaller copy is made. bmp, tiff and heic are copied to PNG or JPEG (needs Pillow, and
  pillow-heif for heic).

docx, xlsx and pptx need only the standard library.
Text longer than --max-chars, and image copies, are written next to the outline as
<name>.dtm-extract.*; build.py and merge.py delete them.

Usage: extract.py <file> [--pages 1-5,8] [--out <folder>] [--max-rows N] [--max-chars N] [--full]
Exit codes: 0 done, 1 can't read the file, 4 a library is missing (the message says what to do).
"""
import argparse
import logging
import os
import posixpath
import re
import struct
import sys
import unicodedata
import zipfile
import xml.etree.ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
S = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PR = "{http://schemas.openxmlformats.org/package/2006/relationships}"

MARK = ".dtm-extract"            # build.py and merge.py delete <stem>.dtm-extract*
PDF_ASK_OVER = 100               # pages: over this, without --pages, show only the bookmarks
BOOKMARK_LINES = 150
MIN_IMAGE_SIDE = 100             # px: smaller images (bullets, small logos) aren't counted
DRAWING_PATHS = 200              # line and curve segments on a page that mark a chart, table or diagram
PATH_OPS = re.compile(rb"(?<=\s)(?:re|l|c|v|y)(?=\s)")
READ_AS_IS = ("png", "jpg", "jpeg", "gif", "webp")
CONVERT = ("bmp", "tif", "tiff", "heic", "heif")
SHRINK_OVER = 2000               # px on the long edge
SHRINK_TO = 1568
MAX_EDGE = 2576                  # what Claude reads at most (long edge, pixels, tokens)
MAX_PIXELS = 3_750_000
MAX_TOKENS = 4784
MAX_BYTES = 5 * 1024 * 1024
MAX_FRAMES = 20


class Missing(Exception):
    """A library is missing: exit 4."""


class Unreadable(Exception):
    """The file can't be read: exit 1."""


# ---------- docx, xlsx, pptx ----------

def rels(z, path):
    """Relationship id -> target path inside the zip, for the part at path."""
    folder, name = posixpath.split(path)
    rel_path = posixpath.join(folder, "_rels", name + ".rels")
    if rel_path not in z.namelist():
        return {}
    out = {}
    for r in ET.fromstring(z.read(rel_path)).iter(PR + "Relationship"):
        target = r.get("Target")
        out[r.get("Id")] = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join(folder, target))
    return out


def para_text(p, ns):
    return "".join(t.text or "" for t in p.iter(ns + "t")).strip()


def heading_styles(z):
    """Word style id -> heading level, from the built-in style names (English in every language)."""
    levels = {}
    if "word/styles.xml" not in z.namelist():
        return levels
    for style in ET.fromstring(z.read("word/styles.xml")).iter(W + "style"):
        name_el = style.find(W + "name")
        name = (name_el.get(W + "val", "") if name_el is not None else "").lower()
        m = re.fullmatch(r"heading (\d)", name)
        if m:
            levels[style.get(W + "styleId")] = int(m.group(1))
        elif name == "title":
            levels[style.get(W + "styleId")] = 1
    return levels


def docx(z):
    levels = heading_styles(z)
    body = ET.fromstring(z.read("word/document.xml")).find(W + "body")
    for el in body:
        if el.tag == W + "p":
            text = para_text(el, W)
            if not text:
                continue
            ppr = el.find(W + "pPr")
            style = ppr.find(W + "pStyle") if ppr is not None else None
            level = levels.get(style.get(W + "val")) if style is not None else None
            if level:
                yield "#" * level + " " + text
            elif ppr is not None and ppr.find(W + "numPr") is not None:
                yield "- " + text
            else:
                yield text
        elif el.tag == W + "tbl":
            for row in el.iter(W + "tr"):
                cells = [" ".join(para_text(p, W) for p in c.iter(W + "p")).strip() for c in row.iter(W + "tc")]
                yield " | ".join(cells)
            yield ""


def col_index(ref):
    n = 0
    for ch in re.match(r"[A-Z]+", ref).group(0):
        n = n * 26 + ord(ch) - 64
    return n - 1


def xlsx(z, max_rows):
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")).iter(S + "si"):
            shared.append("".join(t.text or "" for t in si.iter(S + "t")))
    targets = rels(z, "xl/workbook.xml")
    for sheet in ET.fromstring(z.read("xl/workbook.xml")).iter(S + "sheet"):
        rows = list(ET.fromstring(z.read(targets[sheet.get(R + "id")])).iter(S + "row"))
        yield f"## {sheet.get('name')} ({len(rows)} rows)"
        for row in rows[:max_rows]:
            values = {}
            for c in row.iter(S + "c"):
                kind = c.get("t")
                if kind == "inlineStr":
                    v = "".join(t.text or "" for t in c.iter(S + "t"))
                else:
                    node = c.find(S + "v")
                    v = node.text if node is not None else ""
                    if kind == "s" and v:
                        v = shared[int(v)]
                values[col_index(c.get("r"))] = v or ""
            if values:
                yield " | ".join(values.get(i, "") for i in range(max(values) + 1))
        if len(rows) > max_rows:
            yield f"... {len(rows) - max_rows} more rows"
        yield ""


def shape_lines(part, only_body=False):
    lines = []
    for sp in part.iter(P + "sp"):
        if only_body:
            ph = sp.find(f"{P}nvSpPr/{P}nvPr/{P}ph")
            if ph is None or ph.get("type") != "body":
                continue
        for p in sp.iter(A + "p"):
            text = para_text(p, A)
            if text:
                lines.append(text)
    for tbl in part.iter(A + "tbl"):
        for tr in tbl.iter(A + "tr"):
            lines.append(" | ".join(" ".join(para_text(p, A) for p in tc.iter(A + "p")) for tc in tr.iter(A + "tc")))
    return lines


def pptx(z):
    targets = rels(z, "ppt/presentation.xml")
    ids = ET.fromstring(z.read("ppt/presentation.xml")).find(P + "sldIdLst")
    for n, sld in enumerate(ids if ids is not None else [], 1):
        path = targets[sld.get(R + "id")]
        yield f"## Slide {n}"
        yield from shape_lines(ET.fromstring(z.read(path)))
        for target in rels(z, path).values():
            if "notesSlide" in target and target in z.namelist():
                for line in shape_lines(ET.fromstring(z.read(target)), only_body=True):
                    yield "> " + line
        yield ""


def office(path, ext, a):
    try:
        with zipfile.ZipFile(path) as z:
            make = {"docx": docx, "xlsx": lambda zz: xlsx(zz, a.max_rows), "pptx": pptx}[ext]
            return list(make(z)), []
    except (zipfile.BadZipFile, KeyError, ET.ParseError) as e:
        raise Unreadable(f"Can't read {os.path.basename(path)}: it isn't a valid .{ext} file ({e}).")


# ---------- shared helpers ----------

def parse_pages(spec, count):
    """'1-5,8' -> [1, 2, 3, 4, 5, 8], checked against the page count."""
    pages = set()
    for part in spec.replace(" ", "").split(","):
        m = re.fullmatch(r"(\d+)(?:-(\d+))?", part)
        if not m:
            raise Unreadable(f"--pages {spec}: write page numbers and ranges, like 1-5,8.")
        first, last = int(m.group(1)), int(m.group(2) or m.group(1))
        if first < 1 or last < first:
            raise Unreadable(f"--pages {spec}: {part} isn't a range of pages.")
        pages.update(range(first, last + 1))
    outside = sorted(p for p in pages if p > count)
    if outside:
        raise Unreadable(f"--pages {spec}: the file has {count} page{'s' if count != 1 else ''}.")
    return sorted(pages)


def ranges(numbers):
    """[1, 2, 3, 7, 9, 10] -> '1-3, 7, 9-10'"""
    out, start = [], None
    for i, n in enumerate(numbers):
        if start is None:
            start = n
        if i + 1 == len(numbers) or numbers[i + 1] != n + 1:
            out.append(str(start) if start == n else f"{start}-{n}")
            start = None
    return ", ".join(out)


def text_tokens(chars):
    return max(1, round(chars / 4))


def extract_path(a, stem, suffix):
    os.makedirs(a.out, exist_ok=True)
    return os.path.join(a.out, stem + MARK + suffix)


# ---------- pdf ----------

def unreadable_text(text):
    """True when most of the text is private-use, unassigned, control or replacement characters,
    which is what a PDF font without a character map gives."""
    chars = [c for c in text if not c.isspace()]
    if not chars:
        return False
    bad = sum(1 for c in chars if c == "�" or unicodedata.category(c) in ("Co", "Cn", "Cc"))
    return bad / len(chars) > 0.3


def clean_lines(text):
    out, blank = [], False
    for line in text.splitlines():
        line = line.rstrip()
        if not line:
            if out and not blank:
                out.append("")
            blank = True
            continue
        out.append(line)
        blank = False
    while out and not out[-1]:
        out.pop()
    return out


def resolve(obj):
    return obj.get_object() if hasattr(obj, "get_object") else obj


def path_count(data):
    return len(PATH_OPS.findall(data or b""))


def page_figures(page):
    """-> (images of at least MIN_IMAGE_SIDE px a side, line and curve segments drawn), counting
    the page and the forms it draws, two deep. Many segments mean a chart, a table or a diagram."""
    images = paths = 0

    def walk(resources, depth):
        nonlocal images, paths
        xobjects = resolve(resolve(resources or {}).get("/XObject")) or {}
        for key in list(xobjects.keys()):
            x = resolve(xobjects[key])
            subtype = x.get("/Subtype")
            if subtype == "/Image":
                if min(int(resolve(x.get("/Width", 0))), int(resolve(x.get("/Height", 0)))) >= MIN_IMAGE_SIDE:
                    images += 1
            elif subtype == "/Form" and depth < 2:
                paths += path_count(x.get_data())
                walk(x.get("/Resources"), depth + 1)

    try:
        contents = page.get_contents()
        paths += path_count(contents.get_data() if contents is not None else b"")
        walk(page.get("/Resources"), 0)
    except Exception:
        pass  # a broken page: keep what was counted
    return images, paths


def bookmark_lines(reader):
    lines = []

    def walk(items, depth):
        for item in items:
            if isinstance(item, list):
                if depth < 2:
                    walk(item, depth + 1)
                continue
            title = " ".join(str(getattr(item, "title", "") or "").split())
            if not title:
                continue
            try:
                page = reader.get_destination_page_number(item) + 1
            except Exception:
                page = None
            lines.append("  " * depth + "- " + title + (f" · p{page}" if page and page > 0 else ""))

    try:
        walk(reader.outline, 0)
    except Exception:
        return []
    if len(lines) > BOOKMARK_LINES:
        lines = lines[:BOOKMARK_LINES] + [f"... {len(lines) - BOOKMARK_LINES} more bookmarks"]
    return lines


def pdf(path, a):
    name = os.path.basename(path)
    try:
        import pypdf
    except ImportError:
        raise Missing("pypdf isn't installed, so read the PDF itself: Read with pages, up to 20 pages per call.\n"
                      "Tip: `pip install pypdf` lets doc-to-map read PDFs as text, often 5 to 10 times cheaper.")
    logging.getLogger("pypdf").setLevel(logging.ERROR)
    try:
        reader = pypdf.PdfReader(path)
        if reader.is_encrypted:
            try:
                opened = reader.decrypt("")
            except pypdf.errors.DependencyError:
                raise Missing(f"{name} is encrypted, and pypdf needs the cryptography package to open it. "
                              "Read the PDF itself, with pages.")
            if not opened:
                raise Unreadable(f"{name} is password-protected. Ask the user for a copy without a password.")
        count = len(reader.pages)
    except (Missing, Unreadable):
        raise
    except Exception as e:
        raise Unreadable(f"pypdf can't read {name} ({e}). Read the PDF itself, with pages.")

    lines = [f"# {name} · {count} page{'s' if count != 1 else ''}"]
    marks = bookmark_lines(reader)
    if marks:
        lines += ["", "## Bookmarks"] + marks
    if not a.pages and count > PDF_ASK_OVER:
        return lines, [f"{count} pages, more than {PDF_ASK_OVER}: ask the user which pages or chapters to map "
                       "(the bookmarks above list them), then run again with --pages, for example --pages 1-40."]

    pages = parse_pages(a.pages, count) if a.pages else list(range(1, count + 1))
    no_text, with_images, with_drawings, chars = [], [], [], 0
    for n in pages:
        page = reader.pages[n - 1]
        try:
            text = page.extract_text() or ""
        except Exception:
            text = None
        images, paths = page_figures(page)
        tags = []
        if text is None:
            tags.append("couldn't read the text")
        elif len(text.strip()) < 20:
            tags.append("no text")
        elif unreadable_text(text):
            tags.append("text unreadable")
        has_text = not tags
        if not has_text:
            no_text.append(n)
        if images:
            tags.append(f"{images} image{'s' if images != 1 else ''}")
            if has_text:
                with_images.append(n)
        if paths >= DRAWING_PATHS:
            tags.append("drawings")
            if has_text:
                with_drawings.append(n)
        lines += ["", f"## Page {n}" + "".join(f" · {t}" for t in tags)]
        if has_text:
            body = clean_lines(text)
            chars += sum(len(line) + 1 for line in body)
            lines += body

    def pages_text(numbers):
        return f"page{'s' if len(numbers) != 1 else ''} {ranges(numbers)}"

    shown = f"{len(pages)} of {count} pages" if len(pages) != count else f"{count} page{'s' if count != 1 else ''}"
    summary = [f"{shown}, {chars:,} characters of text, about {text_tokens(chars):,} tokens." if chars
               else f"{shown}, no usable text."]
    if no_text:
        summary.append(f"No usable text on {pages_text(no_text)}: Read them with pages "
                       "(a scan, a figure or a blank page).")
    if with_images:
        summary.append(f"Images on {pages_text(with_images)}: Read a page with pages if its picture matters.")
    if with_drawings:
        summary.append(f"Drawings on {pages_text(with_drawings)} (a chart, a table or a diagram; the text lost "
                       "its layout): Read a page with pages if its layout matters.")
    return lines, summary


# ---------- images ----------

def image_tokens(w, h):
    """About how many tokens Claude spends reading a w x h image (about 1 per 28 x 28 px, after
    it scales the image down to MAX_EDGE and MAX_PIXELS)."""
    scale = min(1.0, MAX_EDGE / max(w, h), (MAX_PIXELS / (w * h)) ** 0.5)
    return min(MAX_TOKENS, max(1, round(w * scale * h * scale / 784)))


def header_size(path):
    """(width, height) from the file header of a PNG, GIF, JPEG or WebP, or None."""
    try:
        with open(path, "rb") as f:
            head = f.read(32)
            if head[:8] == b"\x89PNG\r\n\x1a\n" and head[12:16] == b"IHDR":
                return struct.unpack(">II", head[16:24])
            if head[:6] in (b"GIF87a", b"GIF89a"):
                return struct.unpack("<HH", head[6:10])
            if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
                kind = head[12:16]
                if kind == b"VP8 ":
                    w, h = struct.unpack("<HH", head[26:30])
                    return w & 0x3FFF, h & 0x3FFF
                if kind == b"VP8L":
                    bits = struct.unpack("<I", head[21:25])[0]
                    return 1 + (bits & 0x3FFF), 1 + ((bits >> 14) & 0x3FFF)
                if kind == b"VP8X":
                    return 1 + int.from_bytes(head[24:27], "little"), 1 + int.from_bytes(head[27:30], "little")
                return None
            if head[:2] == b"\xff\xd8":
                f.seek(2)
                while True:
                    b = f.read(1)
                    while b and b != b"\xff":
                        b = f.read(1)
                    while b == b"\xff":
                        b = f.read(1)
                    if not b:
                        return None
                    marker = b[0]
                    if marker == 0x01 or 0xD0 <= marker <= 0xD8:
                        continue
                    length = struct.unpack(">H", f.read(2))[0]
                    if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                        f.read(1)
                        h, w = struct.unpack(">HH", f.read(4))
                        return w, h
                    f.seek(length - 2, 1)
    except (OSError, struct.error):
        return None
    return None


def size_text(w, h):
    return f"{w} × {h} px, about {image_tokens(w, h):,} tokens"


def is_big(path, w, h):
    return max(w, h) > SHRINK_OVER or os.path.getsize(path) > MAX_BYTES


def image_without_pillow(path, ext):
    name = os.path.basename(path)
    if ext in CONVERT:
        extra = " (and pillow-heif)" if ext in ("heic", "heif") else ""
        raise Missing(f"Read can't open .{ext} files, and Pillow{extra} isn't installed to convert {name}. "
                      "Ask the user to save it as PNG or JPEG.\n"
                      f"Tip: `pip install Pillow{' pillow-heif' if extra else ''}` lets doc-to-map open "
                      "TIFF, BMP and HEIC images and shrink big photos.")
    size = header_size(path)
    if not size:
        return [], [f"{name}: Read it as it is."]
    w, h = size
    out = [f"{name}: {size_text(w, h)}. Read it as it is."]
    if is_big(path, w, h):
        out.append("Tip: `pip install Pillow` lets doc-to-map make a smaller copy of big images, "
                   "which costs about half the tokens.")
    return [], out


def prepare(im, target, as_jpeg):
    """A copy of one frame, turned upright, in a mode PNG or JPEG can store, no bigger than target."""
    from PIL import Image, ImageOps
    im = ImageOps.exif_transpose(im)
    if im.mode in ("1", "P"):
        im = im.convert("RGBA" if "transparency" in im.info else ("L" if im.mode == "1" else "RGB"))
    elif im.mode not in ("L", "LA", "RGB", "RGBA"):
        im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
    if as_jpeg and im.mode in ("LA", "RGBA"):
        back = Image.new("RGB", im.size, "white")
        back.paste(im, mask=im.getchannel("A"))
        im = back
    if max(im.size) > target:
        resample = getattr(Image, "Resampling", Image).LANCZOS
        im.thumbnail((target, target), resample)
    return im


def save(im, path, as_jpeg):
    if as_jpeg:
        im.save(path, "JPEG", quality=85, optimize=True)
    else:
        im.save(path, "PNG", optimize=True)


def image(path, ext, a):
    name = os.path.basename(path)
    stem = os.path.splitext(name)[0]
    try:
        from PIL import Image, ImageOps  # noqa: F401
    except ImportError:
        return image_without_pillow(path, ext)
    if ext in ("heic", "heif"):
        try:
            import pillow_heif
            pillow_heif.register_heif_opener()
        except ImportError:
            raise Missing(f"Pillow can't open .{ext} files without pillow-heif, so {name} can't be read. "
                          "Ask the user to save it as JPEG or PNG.\n"
                          "Tip: `pip install pillow-heif` lets doc-to-map open iPhone photos (HEIC).")
    try:
        im = Image.open(path)
        im.size  # noqa: B018 - the header is read here
    except Exception as e:
        raise Unreadable(f"Can't open {name} as an image ({e}).")

    w, h = im.size
    try:
        if im.getexif().get(0x0112) in (5, 6, 7, 8):
            w, h = h, w
    except Exception:
        pass
    as_jpeg = ext in ("jpg", "jpeg", "heic", "heif")
    suffix = ".jpg" if as_jpeg else ".png"

    if ext in READ_AS_IS:
        if not is_big(path, w, h) or (a.full and os.path.getsize(path) <= MAX_BYTES):
            return [], [f"{name}: {size_text(w, h)}. Read it as it is."]
        target = MAX_EDGE if a.full else SHRINK_TO
        copy = prepare(im, target, as_jpeg)
        out = extract_path(a, stem, suffix)
        save(copy, out, as_jpeg)
        cw, ch = copy.size
        lines = [f"{name}: {size_text(w, h)}.",
                 f"Read this smaller copy instead: {out} ({size_text(cw, ch)})."]
        if not a.full:
            lines.append("Read the original only if small print or fine detail matters.")
        return [], lines

    frames = getattr(im, "n_frames", 1) if ext in ("tif", "tiff") else 1
    wanted = parse_pages(a.pages, frames) if a.pages else list(range(1, min(frames, MAX_FRAMES) + 1))
    made = []
    for n in wanted:
        try:
            im.seek(n - 1)
            frame = im.copy()
            target = MAX_EDGE if a.full else (SHRINK_TO if max(frame.size) > SHRINK_OVER else max(frame.size))
            copy = prepare(frame, target, as_jpeg)
        except Exception as e:
            raise Unreadable(f"Can't read page {n} of {name} ({e}).")
        out = extract_path(a, stem, (f"-p{n}" if frames > 1 else "") + suffix)
        save(copy, out, as_jpeg)
        made.append(f"{out} ({size_text(*copy.size)})")
    pages = f"{frames} pages, " if frames > 1 else ""
    lines = [f"{name}: {pages}{w} × {h} px. Read can't open .{ext} files, so Read "
             + ("this copy:" if len(made) == 1 else "these copies:")] + made
    if not a.pages and frames > MAX_FRAMES:
        lines.append(f"... {frames - MAX_FRAMES} more pages: run again with --pages {MAX_FRAMES + 1}-{frames} if they matter.")
    return [], lines


# ---------- main ----------

def write_result(lines, summary, a, stem):
    text = "\n".join(lines).strip("\n")
    if text and len(text) > a.max_chars:
        path = extract_path(a, stem, ".txt")
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(text + "\n")
        print(f"The text is long ({len(text):,} characters, about {text_tokens(len(text)):,} tokens), "
              f"so it's saved to:\n{path}\nRead it in parts. build.py deletes it after the build.")
    elif text:
        print(text)
    if summary:
        if text and len(text) <= a.max_chars:
            print()
        print("\n".join(summary))


def main():
    ap = argparse.ArgumentParser(description="Print the text of a document, or say which image file to Read.")
    ap.add_argument("file")
    ap.add_argument("--pages", help="pdf and tiff: pages to read, like 1-5,8")
    ap.add_argument("--out", help="folder for long text and image copies (default: the file's folder)")
    ap.add_argument("--max-rows", type=int, default=200, help="xlsx: rows per sheet (default 200)")
    ap.add_argument("--max-chars", type=int, default=20000, help="longer text goes to a file (default 20000)")
    ap.add_argument("--full", action="store_true", help="images: copies up to 2576 px, the most Claude reads")
    a = ap.parse_args()
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    a.out = os.path.abspath(a.out or os.path.dirname(os.path.abspath(a.file)))
    name = os.path.basename(a.file)
    stem, ext = os.path.splitext(name)
    ext = ext.lower().lstrip(".")
    known = ("docx", "xlsx", "pptx", "pdf") + READ_AS_IS + CONVERT
    if ext not in known:
        sys.exit(f"{name}: only .docx, .xlsx, .pptx, .pdf and images ({', '.join('.' + e for e in READ_AS_IS + CONVERT)}) "
                 "are supported. Save older files (.doc, .xls, .ppt) in the new format first.")
    if not os.path.isfile(a.file):
        sys.exit(f"Can't find {a.file}.")
    try:
        if ext == "pdf":
            lines, summary = pdf(a.file, a)
        elif ext in READ_AS_IS + CONVERT:
            lines, summary = image(a.file, ext, a)
        else:
            lines, summary = office(a.file, ext, a)
        write_result(lines, summary, a, stem)
    except Missing as e:
        print(e, file=sys.stderr)
        return 4
    except Unreadable as e:
        print(e, file=sys.stderr)
        return 1
    except OSError as e:
        print(f"Can't read or write {e.filename or a.file}: {e.strerror or e}.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
