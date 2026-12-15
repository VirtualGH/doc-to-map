"""Tests for extract.py on tiny hand-made .docx, .xlsx, .pptx, .pdf and image files.
The PDF tests need pypdf and the image tests need Pillow; they're skipped without them."""
import importlib.util
import os
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(ROOT, "plugins", "doc-to-map", "skills", "doc-to-map", "scripts")
EXTRACT = os.path.join(SCRIPTS, "extract.py")

_spec = importlib.util.spec_from_file_location("extract", EXTRACT)
extract = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(extract)

HAS_PYPDF = importlib.util.find_spec("pypdf") is not None
HAS_PIL = importlib.util.find_spec("PIL") is not None
# Runs extract.py with these modules made unimportable, as if they weren't installed.
WITHOUT = ("import runpy, sys\n"
           "for m in sys.argv.pop(1).split(','): sys.modules[m] = None\n"
           "sys.argv = sys.argv[1:]\n"
           "runpy.run_path(sys.argv[0], run_name='__main__')\n")
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
PR = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"'
PA = ('xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"')


def make(path, parts):
    with zipfile.ZipFile(path, "w") as z:
        for name, text in parts.items():
            z.writestr(name, text)


def rels(*items):
    body = "".join(f'<Relationship Id="{i}" Target="{t}" Type="x"/>' for i, t in items)
    return f"<Relationships {PR}>{body}</Relationships>"


def para(text, style=None, listed=False):
    ppr = ""
    if style or listed:
        ppr = "<w:pPr>" + (f'<w:pStyle w:val="{style}"/>' if style else "") + \
              ("<w:numPr><w:numId w:val=\"1\"/></w:numPr>" if listed else "") + "</w:pPr>"
    return f"<w:p>{ppr}<w:r><w:t>{text}</w:t></w:r></w:p>"


def shape(text, placeholder=None):
    ph = f'<p:nvSpPr><p:nvPr><p:ph type="{placeholder}"/></p:nvPr></p:nvSpPr>' if placeholder else ""
    return f"<p:sp>{ph}<p:txBody><a:p><a:r><a:t>{text}</a:t></a:r></a:p></p:txBody></p:sp>"


class ExtractTest(unittest.TestCase):
    def run_on(self, name, parts):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, name)
            make(path, parts)
            r = subprocess.run([sys.executable, EXTRACT, path], capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(r.returncode, 0, r.stderr)
            return r.stdout

    def test_docx(self):
        styles = (f'<w:styles {W}><w:style w:styleId="Titolo1"><w:name w:val="heading 1"/></w:style>'
                  f'<w:style w:styleId="Titolo2"><w:name w:val="heading 2"/></w:style></w:styles>')
        table = "<w:tbl><w:tr><w:tc>" + para("a") + "</w:tc><w:tc>" + para("b") + "</w:tc></w:tr></w:tbl>"
        body = para("Città", "Titolo1") + para("Sub", "Titolo2") + para("Point", listed=True) + para("Plain") + table
        out = self.run_on("t.docx", {"word/styles.xml": styles,
                                     "word/document.xml": f"<w:document {W}><w:body>{body}</w:body></w:document>"})
        self.assertEqual(out.splitlines()[:5], ["# Città", "## Sub", "- Point", "Plain", "a | b"])

    def test_xlsx(self):
        out = self.run_on("t.xlsx", {
            "xl/workbook.xml": f'<workbook {S} {R}><sheets><sheet name="Budget" r:id="rId1"/></sheets></workbook>',
            "xl/_rels/workbook.xml.rels": rels(("rId1", "worksheets/sheet1.xml")),
            "xl/sharedStrings.xml": f"<sst {S}><si><t>Item</t></si><si><t>Cost</t></si></sst>",
            "xl/worksheets/sheet1.xml": (f'<worksheet {S}><sheetData>'
                                         '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>'
                                         '<row r="2"><c r="A2" t="inlineStr"><is><t>Pens</t></is></c><c r="C2"><v>4</v></c></row>'
                                         "</sheetData></worksheet>"),
        })
        self.assertEqual(out.splitlines()[:3], ["## Budget (2 rows)", "Item |  | Cost", "Pens |  | 4"])

    def test_pptx(self):
        out = self.run_on("t.pptx", {
            "ppt/presentation.xml": f'<p:presentation {PA} {R}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>',
            "ppt/_rels/presentation.xml.rels": rels(("rId2", "slides/slide1.xml")),
            "ppt/slides/slide1.xml": f"<p:sld {PA}><p:cSld><p:spTree>{shape('Title')}{shape('Bullet')}</p:spTree></p:cSld></p:sld>",
            "ppt/slides/_rels/slide1.xml.rels": rels(("rId1", "../slideLayouts/slideLayout1.xml"),
                                                     ("rId2", "../notesSlides/notesSlide1.xml")),
            "ppt/notesSlides/notesSlide1.xml": (f"<p:notes {PA}><p:cSld><p:spTree>"
                                                f"{shape('Say this', 'body')}{shape('1', 'sldNum')}</p:spTree></p:cSld></p:notes>"),
        })
        self.assertEqual(out.splitlines()[:4], ["## Slide 1", "Title", "Bullet", "> Say this"])

    def test_refuses_other_formats(self):
        r = subprocess.run([sys.executable, EXTRACT, "old.doc"], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("new format", r.stderr)


def run(*args, without=None):
    """Runs extract.py (with the modules in `without` hidden) -> CompletedProcess."""
    cmd = [sys.executable, "-c", WITHOUT, without, EXTRACT] if without else [sys.executable, EXTRACT]
    return subprocess.run(cmd + list(args), capture_output=True, text=True, encoding="utf-8")


def pdf_bytes(pages):
    """A small valid PDF. Each page is (text or None, (w, h) of a grey image or None, line segments)."""
    objs, kids, n = {}, [], 3
    for text, image, segments in pages:
        ops, res = [], "/Font << /F1 3 0 R >>"
        for i, line in enumerate(text.split("\n") if text else []):
            esc = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
            ops.append(f"BT /F1 12 Tf 72 {720 - 14 * i} Td ({esc}) Tj ET")
        for i in range(segments):
            ops.append(f"{10 + i % 500} 100 m {20 + i % 500} 200 l S")
        if image:
            w, h = image
            data = zlib.compress(bytes(w * h))
            n += 1
            objs[n] = (f"<< /Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace /DeviceGray "
                       f"/BitsPerComponent 8 /Filter /FlateDecode /Length {len(data)} >>\nstream\n").encode() + data + b"\nendstream"
            res += f" /XObject << /Im1 {n} 0 R >>"
            ops.append(f"q {w} 0 0 {h} 72 72 cm /Im1 Do Q")
        content = "\n".join(ops).encode("latin-1")
        n += 1
        objs[n] = f"<< /Length {len(content)} >>\nstream\n".encode() + content + b"\nendstream"
        n += 1
        objs[n] = (f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << {res} >> "
                   f"/Contents {n - 1} 0 R >>").encode()
        kids.append(n)
    objs[1] = b"<< /Type /Catalog /Pages 2 0 R >>"
    objs[2] = f"<< /Type /Pages /Kids [{' '.join(f'{k} 0 R' for k in kids)}] /Count {len(kids)} >>".encode()
    objs[3] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    out, offsets = bytearray(b"%PDF-1.4\n"), {}
    for i in range(1, n + 1):
        offsets[i] = len(out)
        out += f"{i} 0 obj\n".encode() + objs[i] + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {n + 1}\n0000000000 65535 f \n".encode()
    out += b"".join(f"{offsets[i]:010d} 00000 n \n".encode() for i in range(1, n + 1))
    out += f"trailer\n<< /Size {n + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


def make_pdf(path, pages, bookmarks=(), password=None):
    """Writes the PDF; bookmarks are (title, page index, parent title or None), added with pypdf."""
    with open(path, "wb") as f:
        f.write(pdf_bytes(pages))
    if bookmarks or password:
        import pypdf
        writer = pypdf.PdfWriter()
        writer.append(path)
        made = {}
        for title, page, parent in bookmarks:
            made[title] = writer.add_outline_item(title, page, parent=made.get(parent))
        if password:
            writer.encrypt(password, algorithm="RC4-128")
        with open(path, "wb") as f:
            writer.write(f)


TEXT = "Leaves make sugar from light, water and air."


@unittest.skipUnless(HAS_PYPDF, "pypdf isn't installed")
class PdfTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name
        self.pdf = os.path.join(self.dir, "plants.pdf")
        make_pdf(self.pdf, [("Plants\n" + TEXT, None, 0), (TEXT, (200, 200), 0), (None, (300, 300), 0),
                            (TEXT, None, 250), (TEXT, (50, 50), 0)],
                 bookmarks=[("Plants", 0, None), ("Leaves", 1, "Plants")])

    def tearDown(self):
        self.tmp.cleanup()

    def test_pages_bookmarks_and_marks(self):
        r = run(self.pdf)
        self.assertEqual(r.returncode, 0, r.stderr)
        lines = r.stdout.splitlines()
        self.assertEqual(lines[:5], ["# plants.pdf · 5 pages", "", "## Bookmarks", "- Plants · p1", "  - Leaves · p2"])
        for line in ("## Page 1", "Plants", TEXT, "## Page 2 · 1 image", "## Page 3 · no text · 1 image",
                     "## Page 4 · drawings", "## Page 5"):
            self.assertIn(line, lines)
        self.assertIn("No usable text on page 3: Read them with pages", r.stdout)
        self.assertIn("Images on page 2: Read a page", r.stdout)
        self.assertIn("Drawings on page 4 (a chart", r.stdout)
        self.assertTrue(lines[-4].startswith("5 pages, "), lines[-4])

    def test_pages_option(self):
        r = run(self.pdf, "--pages", "2-3,5")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertNotIn("## Page 1", r.stdout)
        self.assertIn("## Page 5", r.stdout)
        self.assertIn("3 of 5 pages", r.stdout)
        r = run(self.pdf, "--pages", "9")
        self.assertEqual(r.returncode, 1)
        self.assertIn("has 5 pages", r.stderr)
        r = run(self.pdf, "--pages", "two")
        self.assertEqual(r.returncode, 1)

    def test_long_text_goes_to_a_file(self):
        out = os.path.join(self.dir, "maps")
        r = run(self.pdf, "--max-chars", "100", "--out", out)
        self.assertEqual(r.returncode, 0, r.stderr)
        saved = os.path.join(out, "plants.dtm-extract.txt")
        self.assertIn(saved, r.stdout)
        self.assertIn("Read it in parts", r.stdout)
        self.assertIn("No usable text on page 3", r.stdout)
        with open(saved, encoding="utf-8") as f:
            self.assertIn("## Page 4 · drawings", f.read())

    def test_over_100_pages_shows_only_the_bookmarks(self):
        big = os.path.join(self.dir, "book.pdf")
        make_pdf(big, [(TEXT, None, 0)] * 101, bookmarks=[("Part one", 0, None), ("Part two", 60, None)])
        r = run(big)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("- Part two · p61", r.stdout)
        self.assertNotIn("## Page", r.stdout)
        self.assertIn("101 pages, more than 100: ask the user", r.stdout)
        r = run(big, "--pages", "61-62")
        self.assertIn("## Page 62", r.stdout)
        self.assertIn("2 of 101 pages", r.stdout)

    def test_password(self):
        locked = os.path.join(self.dir, "locked.pdf")
        make_pdf(locked, [(TEXT, None, 0)], password="secret")
        r = run(locked)
        self.assertEqual(r.returncode, 1)
        self.assertIn("password-protected", r.stderr)

    def test_not_a_pdf(self):
        bad = os.path.join(self.dir, "bad.pdf")
        with open(bad, "w") as f:
            f.write("hello")
        r = run(bad)
        self.assertEqual(r.returncode, 1)
        self.assertIn("Read the PDF itself", r.stderr)


class WithoutLibrariesTest(unittest.TestCase):
    def test_pdf_without_pypdf(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "a.pdf")
            with open(path, "wb") as f:
                f.write(pdf_bytes([(TEXT, None, 0)]))
            r = run(path, without="pypdf")
            self.assertEqual(r.returncode, 4)
            self.assertIn("Read with pages", r.stderr)
            self.assertIn("Tip: `pip install pypdf`", r.stderr)

    def test_images_without_pillow(self):
        with tempfile.TemporaryDirectory() as tmp:
            big = os.path.join(tmp, "big.png")
            with open(big, "wb") as f:
                f.write(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + struct.pack(">II", 3000, 2000) + b"\x08\x02\x00\x00\x00")
            r = run(big, without="PIL")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("big.png: 3000 × 2000 px, about 4,", r.stdout)
            self.assertIn("Read it as it is.", r.stdout)
            self.assertIn("Tip: `pip install Pillow`", r.stdout)
            tiff = os.path.join(tmp, "scan.tiff")
            with open(tiff, "wb") as f:
                f.write(b"II*\x00")
            r = run(tiff, without="PIL")
            self.assertEqual(r.returncode, 4)
            self.assertIn("ask the user to save it as png or jpeg", r.stderr.lower())
            self.assertEqual(sorted(os.listdir(tmp)), ["big.png", "scan.tiff"])


@unittest.skipUnless(HAS_PIL, "Pillow isn't installed")
class ImageTest(unittest.TestCase):
    def setUp(self):
        from PIL import Image
        self.Image = Image
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def path(self, name):
        return os.path.join(self.dir, name)

    def size_of(self, name):
        with self.Image.open(self.path(name)) as im:
            return im.size

    def test_big_image_gets_a_smaller_copy(self):
        self.Image.new("RGB", (3000, 2000), "teal").save(self.path("big.png"))
        r = run(self.path("big.png"))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Read this smaller copy instead: " + self.path("big.dtm-extract.png"), r.stdout)
        self.assertIn("Read the original only if", r.stdout)
        self.assertEqual(self.size_of("big.dtm-extract.png"), (1568, 1045))
        r = run(self.path("big.png"), "--full")
        self.assertIn("Read it as it is.", r.stdout)

    def test_small_image_is_read_as_it_is(self):
        self.Image.new("RGB", (800, 600), "teal").save(self.path("small.png"))
        r = run(self.path("small.png"))
        self.assertEqual(r.stdout.strip(), "small.png: 800 × 600 px, about 612 tokens. Read it as it is.")
        self.assertEqual(os.listdir(self.dir), ["small.png"])

    def test_rotated_photo(self):
        exif = self.Image.Exif()
        exif[0x0112] = 6  # turned 90°: the camera stored it sideways
        self.Image.new("RGB", (2400, 1200), "teal").save(self.path("photo.jpg"), exif=exif)
        r = run(self.path("photo.jpg"))
        self.assertIn("photo.jpg: 1200 × 2400 px", r.stdout)
        self.assertEqual(self.size_of("photo.dtm-extract.jpg"), (784, 1568))

    def test_tiff_pages_and_bmp_are_converted(self):
        first = self.Image.new("L", (2480, 3508), 200)
        first.save(self.path("scan.tiff"), save_all=True, append_images=[self.Image.new("L", (2480, 3508), 90)])
        r = run(self.path("scan.tiff"))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("scan.tiff: 2 pages, 2480 × 3508 px. Read can't open .tiff files, so Read these copies:", r.stdout)
        self.assertEqual(self.size_of("scan.dtm-extract-p1.png"), (1109, 1568))
        os.remove(self.path("scan.dtm-extract-p1.png"))
        os.remove(self.path("scan.dtm-extract-p2.png"))
        r = run(self.path("scan.tiff"), "--pages", "2")
        self.assertIn("scan.dtm-extract-p2.png", r.stdout)
        self.assertFalse(os.path.exists(self.path("scan.dtm-extract-p1.png")))

        self.Image.new("RGB", (300, 200), "teal").save(self.path("chart.bmp"))
        r = run(self.path("chart.bmp"))
        self.assertIn("Read this copy:", r.stdout)
        self.assertEqual(self.size_of("chart.dtm-extract.png"), (300, 200))
        self.Image.new("RGB", (3000, 2000), "teal").save(self.path("wide.bmp"))
        run(self.path("wide.bmp"), "--full")
        self.assertEqual(self.size_of("wide.dtm-extract.png"), (2576, 1717))

    def test_not_an_image(self):
        with open(self.path("fake.png"), "w") as f:
            f.write("hello")
        r = run(self.path("fake.png"))
        self.assertEqual(r.returncode, 1)
        self.assertIn("Can't open fake.png", r.stderr)


class HelpersTest(unittest.TestCase):
    def write(self, tmp, name, data):
        path = os.path.join(tmp, name)
        with open(path, "wb") as f:
            f.write(data)
        return path

    def test_header_size(self):
        with tempfile.TemporaryDirectory() as tmp:
            png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + struct.pack(">II", 640, 480) + b"\x08\x02\x00\x00\x00"
            gif = b"GIF89a" + struct.pack("<HH", 320, 200) + b"\x00" * 8
            jpeg = (b"\xff\xd8\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00" + b"\x00" * 9
                    + b"\xff\xc0" + struct.pack(">HBHH", 17, 8, 600, 800) + b"\x03" + b"\x00" * 9)
            vp8x = (b"RIFF\x00\x00\x00\x00WEBPVP8X" + b"\x0a\x00\x00\x00" + b"\x00" * 4
                    + (1023).to_bytes(3, "little") + (767).to_bytes(3, "little"))
            vp8l = b"RIFF\x00\x00\x00\x00WEBPVP8L" + b"\x00" * 4 + b"\x2f" + struct.pack("<I", 99 | (49 << 14))
            vp8 = (b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"\x00" * 4 + b"\x00" * 3 + b"\x9d\x01\x2a"
                   + struct.pack("<HH", 300, 150))
            cases = {"a.png": (png, (640, 480)), "a.gif": (gif, (320, 200)), "a.jpg": (jpeg, (800, 600)),
                     "x.webp": (vp8x, (1024, 768)), "l.webp": (vp8l, (100, 50)), "v.webp": (vp8, (300, 150)),
                     "bad.png": (b"not an image", None)}
            for name, (data, size) in cases.items():
                self.assertEqual(extract.header_size(self.write(tmp, name, data)), size, name)

    def test_image_tokens(self):
        self.assertEqual(extract.image_tokens(800, 600), 612)
        self.assertEqual(extract.image_tokens(1568, 1176), 2352)
        self.assertLessEqual(extract.image_tokens(4032, 3024), extract.MAX_TOKENS)
        self.assertGreater(extract.image_tokens(4032, 3024), 4700)

    def test_ranges_pages_and_unreadable_text(self):
        self.assertEqual(extract.ranges([1, 2, 3, 7, 9, 10]), "1-3, 7, 9-10")
        self.assertEqual(extract.parse_pages("3-5, 1", 9), [1, 3, 4, 5])
        with self.assertRaises(extract.Unreadable):
            extract.parse_pages("5-3", 9)
        self.assertTrue(extract.unreadable_text("  ab"))
        self.assertFalse(extract.unreadable_text("Città e campagna, 2026."))

    def test_build_deletes_the_extracts(self):
        with tempfile.TemporaryDirectory() as tmp:
            outline = os.path.join(tmp, "plants.outline.txt")
            for name in ("plants.dtm-extract.txt", "notes.dtm-extract-p1.png", "Notes.DTM-extract.jpg",
                         "other.dtm-extract.txt", "notes.pdf", "notes-dtm-extract.txt"):
                self.write(tmp, name, b"x")
            for keep in (True, False):
                with open(outline, "w", encoding="utf-8") as f:
                    f.write("title: Plants\nsource: notes.pdf\n---\n- Plants\n  - Leaves\n")
                args = [sys.executable, os.path.join(SCRIPTS, "build.py"), outline, "--force"]
                r = subprocess.run(args + (["--keep-outline"] if keep else []), capture_output=True, text=True)
                self.assertEqual(r.returncode, 0, r.stderr)
                if keep:
                    self.assertIn("notes.dtm-extract-p1.png", os.listdir(tmp))
            self.assertEqual(sorted(os.listdir(tmp)),
                             ["notes-dtm-extract.txt", "notes.pdf", "other.dtm-extract.txt", "plants.map.html"])


if __name__ == "__main__":
    unittest.main()
