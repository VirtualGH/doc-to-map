"""Tests for extract.py on tiny hand-made .docx, .xlsx and .pptx files."""
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXTRACT = os.path.join(ROOT, "skills", "doc-to-map", "scripts", "extract.py")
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


if __name__ == "__main__":
    unittest.main()
