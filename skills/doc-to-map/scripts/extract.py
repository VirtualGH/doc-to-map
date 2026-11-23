"""Print the text of a .docx, .xlsx or .pptx file for doc-to-map. Standard library only.

docx: headings as '#' lines, list items as '- ', paragraphs, tables as ' | ' rows.
xlsx: each sheet as '## <name>' and ' | ' rows, capped at --max-rows.
pptx: each slide as '## Slide <n>' with its text, then its speaker notes as '> ' lines.

Usage: extract.py <file> [--max-rows N]
"""
import argparse
import posixpath
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
S = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PR = "{http://schemas.openxmlformats.org/package/2006/relationships}"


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
                print("#" * level, text)
            elif ppr is not None and ppr.find(W + "numPr") is not None:
                print("-", text)
            else:
                print(text)
        elif el.tag == W + "tbl":
            for row in el.iter(W + "tr"):
                cells = [" ".join(para_text(p, W) for p in c.iter(W + "p")).strip() for c in row.iter(W + "tc")]
                print(" | ".join(cells))
            print()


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
        print(f"## {sheet.get('name')} ({len(rows)} rows)")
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
                print(" | ".join(values.get(i, "") for i in range(max(values) + 1)))
        if len(rows) > max_rows:
            print(f"... {len(rows) - max_rows} more rows")
        print()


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
        print(f"## Slide {n}")
        for line in shape_lines(ET.fromstring(z.read(path))):
            print(line)
        for target in rels(z, path).values():
            if "notesSlide" in target and target in z.namelist():
                for line in shape_lines(ET.fromstring(z.read(target)), only_body=True):
                    print(">", line)
        print()


def main():
    ap = argparse.ArgumentParser(description="Print the text of a .docx, .xlsx or .pptx file.")
    ap.add_argument("file")
    ap.add_argument("--max-rows", type=int, default=200)
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    ext = a.file.lower().rsplit(".", 1)[-1]
    if ext not in ("docx", "xlsx", "pptx"):
        sys.exit("Only .docx, .xlsx and .pptx are supported. Save older files (.doc, .xls, .ppt) in the new format first.")
    try:
        with zipfile.ZipFile(a.file) as z:
            {"docx": docx, "xlsx": lambda zz: xlsx(zz, a.max_rows), "pptx": pptx}[ext](z)
    except (zipfile.BadZipFile, KeyError, ET.ParseError) as e:
        sys.exit(f"Can't read {a.file}: it isn't a valid .{ext} file ({e}).")


if __name__ == "__main__":
    main()
