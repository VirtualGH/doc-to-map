---
name: doc-to-map
description: Turn a document (md, txt, csv, pdf, docx, xlsx, pptx, image or transcript) or a topic into an interactive mind map saved as one offline HTML file, or a Mermaid mind map for Obsidian. Use when the user asks to map, mind-map, diagram, visualize or outline a document, notes or a topic.
argument-hint: "<file or topic> [\"focus\"] [out <folder>] [mermaid]"
license: MIT
---

# Document → mind map

You write a short outline. The scripts turn it into the page. Never write or edit HTML, CSS or JS for a map, and don't read the files in `page/`.

**Scripts:** in `scripts/` inside this skill's base directory (`<skill>` below). Run them with `python3`, or on Windows with `py -3` (or `python`). They need only the standard library.

## Input
- A file path → map that file. Text in quotes → the focus: what to keep and what to leave out. `out <folder>` → where to write (default: the file's folder). `mermaid` → a Mermaid note instead of the page.
- A subject but no file ("map the French Revolution") → a **topic map** from your own knowledge: leave out `source:`, and the page says it isn't from a document.
- Nothing → ask for a file or a topic.

## Read the source
- md, txt, csv, html, json: Read. A csv over about 200 rows: the header and the first rows; map the columns and what the rows hold.
- pdf: Read with `pages`, up to 20 pages per call. Over 60 pages → ask which pages or chapters to map.
- Images: Read.
- docx, xlsx, pptx: `python3 "<skill>/scripts/extract.py" "<file>"`. Old .doc, .xls or .ppt → ask the user to save it in the new format.
- Anything else: say the format isn't supported and stop.

## Write the outline
Use Write (UTF-8) to create `<out folder>/<file name without extension>.outline.txt`:

```
title: Photosynthesis
subtitle: Biology 101 · lecture 3
source: lecture3.pdf
lang: en
---
- Photosynthesis :: Plants turn light, water and CO2 into sugar and oxygen.
  = Overall: 6 CO2 + 6 H2O → C6H12O6 + 6 O2
  - Light reactions {#light p=3} :: Light energy becomes chemical energy.
    - Photosystem II {p=4} :: Splits water and releases oxygen.
      + Happens in the thylakoid membrane
  - Calvin cycle {p=7} :: Fixes CO2 into sugar.
    -> #light depends-on :: needs ATP and NADPH
  - Terms {closed}
    - Rubisco {kind=term} :: The enzyme that fixes CO2.
```

- **Header** (`key: value` lines, then `---`): `title` (required); `subtitle`; `source` (the file name; one line per file; none for a topic map); `lang` (the document's language code, default `en`); `focus` (the user's quoted text).
- **Nodes:** `- Label {attributes} :: text`, indented 2 spaces per level. Exactly one top-level node, the root. Its children are the branches.
- **Details**, one level deeper than their node: `+ list item`; `= Name: value` (a fact); `> more text` (a new paragraph); `~ note` (the user's own note, written in the page); `-> #id type :: label` (a link to another node).
- **Attributes** (all optional, separated by spaces; quote values that contain spaces):
  - `#id`: only on nodes that a link points to.
  - `closed`: starts folded.
  - Position in the source: `p=12` (page), `line=40-52`, `h="Heading"`, `cell=Sheet1!B4`, `region="top left"`. Add `src=s2` for the second `source:`.
  - `kind=` topic, note, term, example, question, task, decision, risk or idea.
  - `status=` todo, doing, done, blocked, open or closed. Use it only when the document gives one.
  - `tags=a,b`.
  - `origin=claude` on anything that isn't in the source.
  - On branches only: `left` or `right`, and `c1` to `c9` (colour). Both are set automatically, so leave them out.
- **Link types:** relates (the default), depends-on, blocks, contradicts, example-of, supports.
- A label can't contain ` :: ` and can't end with `}`.

## Content rules
- Put in nothing that isn't in the source. If a gap or question matters, add it with `kind=question origin=claude`, so it's marked as yours. In a topic map everything is yours, and the page marks it so.
- Keep labels short (6 words or fewer), in the document's own words and language. Put the detail in the text, lists and facts: the map stays readable, and the side panel shows the explanation. Don't copy whole sections.
- Follow the document's structure: headings, sections, sheets, slides, or the parts of an image. The focus, if given, decides what stays. Use up to about 9 branches with up to about 10 children each, and split bigger groups. Any depth works; 3 or 4 levels read best.
- Add source anchors (`p=`, `h=`, `line=`, `cell=`) wherever the source has pages, headings, lines or cells.
- Fold (`closed`) reference branches, such as a glossary, history or appendices, so the first view shows the main content.
- Add links only where the document states the relation. Use at most about one link per 5 nodes.
- Never copy passwords, keys, tokens or other secrets. Leave out e-mail addresses, phone numbers and ID numbers unless the user asks for them. Keep a URL only if it's a public http(s) address.

## Build
Run `python3 "<skill>/scripts/build.py" "<outline>"`. It writes `<name>.map.html` next to the outline and deletes the outline. With `--mermaid` it writes `<name>.mermaid.md` instead, a read-only Mermaid mind map that Obsidian shows.
- If the outline is invalid, it lists the problems with line numbers. Fix the outline and run it again.
- If the output already exists, it stops. Ask the user before running it again with `--force`.
- It prints warnings, such as long labels or crowded nodes. Fix them when that's easy.

## The user edits the map in the page
The page lets the user add, rename, move and delete nodes, set kind, status and tags, and write notes. It marks their work:
- `origin=user`: a node they added.
- `edited=label,status,…`: fields they changed on a source or Claude node (`parent` means they moved it).
- `~ note` lines: their notes.

These are the user's work. Keep them exactly as they are unless the user asks otherwise.

When the user pastes text that starts with `Changes in the doc-to-map map`, it came from the page's **Copy for Claude** button. For a saved map, `python3 "<skill>/scripts/read.py" "<map.html>" --changes` prints the same text. If the text says `Not saved yet`, ask the user to save the map first (Save in Chrome or Edge; Download in other browsers, then replace the old file) before you change the file.

## Change an existing map
`python3 "<skill>/scripts/read.py" "<map.html>" -o "<name>.outline.txt"` writes the map's outline, with every node's id. Edit that file, keep the ids, then build it with `--force` once the user agrees. The build keeps what the outline doesn't hold (the user's layout and deleted nodes). Use `--ids` for just the tree of ids and labels, or `--json` for the raw data.
`build.py "<map.html>" --force` rebuilds a map with the current page code and keeps its data.

## Output
Reply with the path of the file you created, plus one line on what the map covers.
