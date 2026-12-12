---
name: doc-to-map
description: Turn a document (md, txt, csv, pdf, docx, xlsx, pptx, image or transcript) or a topic into an interactive mind map saved as one offline HTML file, or a Mermaid mind map for Obsidian. Use when the user asks to map, mind-map, diagram, visualize or outline a document, notes or a topic.
argument-hint: "<file or topic> [preset] [\"focus\"] [out <folder>] [around|tree|org|timeline|fishbone] [quiz] [mermaid] | import <file> | refresh <map.html> | ask <map.html> | library <folder> | join <maps…> | checklist <map.html>"
license: MIT
---

# Document → mind map

You write a short outline. The scripts turn it into the page. Never write or edit HTML, CSS or JS for a map, and don't read the files in `page/`.

**Scripts:** in `scripts/` inside this skill's base directory (`<skill>` below). Run them with `python3`, or on Windows with `py -3` (or `python`). They need only the standard library; `pypdf` and `Pillow`, if installed, make PDFs and images cheaper to read.

## Input
- A file path → map that file. Text in quotes → the focus: what to keep and what to leave out. `out <folder>` → where to write (default: the file's folder). A shape (all around, a tree on the right, an org chart, a timeline, a fishbone) → `layout:` in the header (see **Write the outline**); otherwise the map opens with branches left and right, and the user can switch in the page. `mermaid` → a Mermaid note instead of the page.
- A preset named by the user: study, paper, meeting, project, requirements, contract or process → `preset: <name>` in the header. Read `<skill>/presets/<name>.json` first: follow its `guide`, and use only its kinds and statuses. Never pick one yourself; without a name the map is generic. The user can also switch the preset in the page.
- `quiz` → also write questions to check yourself with: `?` lines (see **Content rules**). The page's Study mode, the panel and the Anki export use them; without them the page makes its cards from the map's text.
- A subject but no file ("map the French Revolution") → a **topic map** from your own knowledge: leave out `source:`, and the page says it isn't from a document.
- An `.opml` file, or `import <file.md>` (a Markdown outline to take as it is) → **Import**, below; nothing to read or write yourself.
- `refresh <map.html>`, or the user says a map's source changed → see **Refresh a map from its source**.
- `ask <map.html>`, or the user wants you to answer the requests they left in a map (Ask Claude) → Read `<skill>/guides/ask.md` and follow it.
- `library <folder>`, or the user wants one page for their maps → run `python3 "<skill>/scripts/library.py" "<folder>"` (add `--recursive` for subfolders, `--title "…"` if they name it). It writes `library.html` in the folder: a card per map, one search across them all (a result opens its map at the item; any map opens at an item with `map.html#<id>`), and the items with the same name in more than one map. Run it again after adding maps. Give the user the file's path.
- `join <map.html> <map.html> … ["Title"] [by topic]`, or the user wants one map from several → Read `<skill>/guides/join.md` and follow it.
- Nothing → ask for a file or a topic.

## Read the source
- md, txt, csv, html, json: Read. A csv over about 200 rows: the header and the first rows; map the columns and what the rows hold.
- docx, xlsx, pptx, pdf and images (png, jpg, gif, webp, bmp, tiff, heic): `python3 "<skill>/scripts/extract.py" "<file>"`, with `--out "<out folder>"` when that isn't the file's folder. Old .doc, .xls or .ppt → ask the user to save it in the new format.
  - Long text goes to a file it names: Read that file in parts.
  - pdf: it prints the bookmarks and each page's text. Then Read with `pages` the pages it lists with no usable text, and those with images or drawings whose picture or layout matters (a chart, diagram, table, form or score), and any page whose text looks scrambled. Over 100 pages it shows only the bookmarks: ask which pages or chapters to map, then run it again with `--pages 1-40`.
  - Images: it says which file to Read: the image, a smaller copy, or a copy in a format Read opens.
  - Exit 4 (a library is missing): do what it says. A pdf then goes to Read with `pages`, up to 20 pages per call; over 60 pages, ask which pages or chapters to map.
  - A line starting `Tip:`: repeat it once at the end of your reply.
- Anything else: say the format isn't supported and stop.

## Import
`python3 "<skill>/scripts/convert.py" "<file>"` (add `--out`, `--preset`, and `--lang <code>` when the labels it prints aren't English) turns OPML or a Markdown outline into `<name>.outline.txt` as it is: headings, bullets and checkboxes, with no summary. Then **Build**. Exit 2: the outline exists; ask before `--force`.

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

- **Header** (`key: value` lines, then `---`): `title` (required); `subtitle`; `preset` (only when the user names one); `source` (the file name; one line per file; none for a topic map); `lang` (the document's language code, default `en`; the page's buttons are in Italian for `it`, English for any other); `focus` (the user's quoted text); `layout` (only when the user asks for a shape: `around` for all around the centre, `tree` for everything on the right, `org` for an org chart, `timeline`, `fishbone` for causes, `sides` for the default).
- **Nodes:** `- Label {attributes} :: text`, indented 2 spaces per level. Exactly one top-level node, the root. Its children are the branches.
- **Details**, one level deeper than their node: `+ list item`; `= Name: value` (a fact); `> more text` (a new paragraph); `~ note` (the user's own note, written in the page); `? Question :: Answer` (only with `quiz`); `-> #id type :: label` (a link to another node); `-> #id type suggested :: label` (a link you suggest: see **Content rules**).
- **Attributes** (all optional, separated by spaces; quote values that contain spaces):
  - `#id`: only on nodes that a link points to.
  - `closed`: starts folded.
  - Position in the source: `p=12` (page; in a PDF, its place in the file, as extract.py and `pages` count), `line=40-52`, `h="Heading"`, `cell=Sheet1!B4`, `region="top left"`. Add `src=s2` for the second `source:`.
  - `kind=` topic, note, term, example, question, task, decision, risk or idea (generic; another preset has its own).
  - `status=` todo, doing, done, blocked, open or closed (generic; another preset has its own). Use it only when the document gives one.
  - `tags=a,b`.
  - `origin=claude` on anything that isn't in the source.
  - `left` or `right` (branches only) and `c1` to `c9` (colour; an item's colour also goes to what's inside it). Both are set automatically and the user can change them, so leave them out.
- **Link types:** relates (the default), depends-on, blocks, contradicts, example-of, supports.
- A label can't contain ` :: ` and can't end with `}`.

## Content rules
- Put in nothing that isn't in the source. If a gap or question matters, add it with `kind=question origin=claude`, so it's marked as yours. In a topic map everything is yours, and the page marks it so.
- Keep labels short (6 words or fewer), in the document's own words and language. Put the detail in the text, lists and facts: the map stays readable, and the side panel shows the explanation. Don't copy whole sections.
- Follow the document's structure: headings, sections, sheets, slides, or the parts of an image. The focus, if given, decides what stays. Use up to about 9 branches with up to about 10 children each, and split bigger groups. Any depth works; 3 or 4 levels read best.
- Add source anchors (`p=`, `h=`, `line=`, `cell=`) wherever the source has pages, headings, lines or cells.
- Checklist lines in a Markdown source (`- [ ]`, `- [x]`): one item each, with the preset's task kind, `status=todo` or `done`, and `line=` on its exact line, so the statuses can be written back.
- With `quiz`: 1–2 `?` lines on the items worth testing (key ideas, terms, formulas, steps), about one item in two or three, never the root. Ask what the item says, and answer from the source in a sentence or two, in its language. A question can't contain ` :: `.
- Formulas: when the source has math, write it in TeX, `$...$` within a line and `$$...$$` on its own, in labels, text, lists, facts and `?` lines. The page shows it as math (KaTeX, built into maps with a formula: about 640 KB more). Prices stay text (`$20 to $30`); write `\$` for a dollar sign that could pair up. Chemistry goes in `\mathrm{}`: `$\mathrm{6CO_2 + 6H_2O \to C_6H_{12}O_6 + 6O_2}$` (no `\ce`).
- Fold (`closed`) reference branches, such as a glossary, history or appendices, so the first view shows the main content.
- Add links where the document states the relation, at most about one per 5 nodes.
- Where two items clearly relate, depend on each other or contradict each other but the document doesn't say so, add the link with `suggested`, at most about one per 10 items. Look hardest for contradictions, within a source or between sources. The page marks a suggestion as yours, and the user accepts or rejects it.
- Never copy passwords, keys, tokens or other secrets. Leave out e-mail addresses, phone numbers and ID numbers unless the user asks for them. Keep a URL only if it's a public http(s) address.

## Build
Run `python3 "<skill>/scripts/build.py" "<outline>"`. It writes `<name>.map.html` next to the outline and deletes the outline. With `--mermaid` it writes `<name>.mermaid.md` instead, a read-only Mermaid mind map that Obsidian shows.
- If the outline is invalid, it lists the problems with line numbers. Fix the outline and run it again.
- If the output already exists, it stops. Ask the user before running it again with `--force`.
- It prints warnings, such as long labels or crowded nodes. Fix them when that's easy.

## The user edits the map in the page
The page lets the user add, rename, move and delete nodes, set kind, status and tags, and write notes. It marks their work:
- `origin=user`: a node they added.
- `edited=label,status,…`: fields they changed on a source or Claude node (`parent` means they moved it, `order` that they reordered what's inside).
- `~ note` lines: their notes.
- `stale`: a node no longer in the source, kept because it has their work.
- `user` after a link's type: a link they added, changed, or accepted from your suggestions. The links they deleted or rejected are listed by Copy for Claude and `read.py --changes`.

These are the user's work. Keep them exactly as they are unless the user asks otherwise.

To export a map (Markdown, OPML, JSON Canvas for Obsidian, Mermaid or JSON), point the user to the page's **Export** button; don't convert it yourself.

When the user pastes text that starts with `Changes in the doc-to-map map`, it came from the page's **Copy for Claude** button. For a saved map, `python3 "<skill>/scripts/read.py" "<map.html>" --changes` prints the same text. A `Preset changed by the user` section means the map now uses that preset: use its kinds and statuses from then on (Read its file). A `Requests to Claude` section lists what they asked with Ask Claude: offer to answer it with `ask`. If the text says `Not saved yet`, ask the user to save the map first (Save in Chrome or Edge; Download in other browsers, then replace the old file) before you change the file.

## Change an existing map
`python3 "<skill>/scripts/read.py" "<map.html>" -o "<name>.outline.txt"` writes the map's outline, with every node's id. Edit that file, keep the ids, then build it with `--force` once the user agrees. The build keeps what the outline doesn't hold (where the user moved things, folds and deleted nodes). A `layout:` line sets the layout: write `around` or `sides` when the user asks to switch; without the line the layout stays. Use `--ids` for just the tree of ids and labels, or `--json` for the raw data.
`build.py "<map.html>" --force` rebuilds a map with the current page code and keeps its data. It also adds KaTeX when the user typed a map's first formula in the page, which then asks them to have you rebuild it.

## Refresh a map from its source
The source changed, and the map should follow it without losing the user's work.
1. If the map may be open with unsaved changes, ask the user to save it first, unless they said it's saved.
2. Run `python3 "<skill>/scripts/read.py" "<map.html>" --base -o "<name>.outline.txt"`, then Read that file. It's the map as you last built it, with every id and without the user's work. Its `// source` lines say whether each source changed since the build:
   - all unchanged → tell the user, and stop unless they want a rebuild anyway (for example with a new focus);
   - not found → ask where the source is.
3. If the outline's header has `imported:`, don't edit it: run `python3 "<skill>/scripts/convert.py" "<source>" --map "<map.html>" --force`, which writes the fresh outline with the ids, and go to step 4. Otherwise read the source again (see **Read the source**). Edit the outline so it matches the source, following **Write the outline** and **Content rules**:
   - If the outline has `?` lines, write them for new items too, and fix those whose answer changed.
   - Change only items whose part of the source changed. Leave the others as they are: don't reword them or add details you left out before, or the page shows changes the source didn't make.
   - The same item keeps its `#id`, even if it's reworded or moved. Give it the source's new label, text and place.
   - A new item gets no `#id`, unless a link points to it.
   - Delete the lines of items that are no longer in the source.
   - The `//` lines at the end list items the user deleted and items kept for the user. If one of them is in the source again, give the item that id. They also list links the user deleted and suggestions they rejected: don't add those again.
   - Keep the header's `id:`, `preset:` and `source:` lines; use that preset's kinds and statuses (Read its file unless it's generic). Add `layout:` only if the user asks for another layout; without it the map keeps the one they picked. Never write `origin=user`, `edited=`, `asked=`, `~` notes or a link's `user`: the user's work stays in the map, and the merge keeps it.
4. Run `python3 "<skill>/scripts/merge.py" "<map.html>" "<name>.outline.txt"`. It merges, keeps the old map as `<map.html>.bak`, deletes the outline and prints a report.
   - Exit 1: fix the problems it lists and run it again.
   - Exit 3: the outline looks like it lost ids (a new item has the label of one that left, or most items left). Add the missing ids and run it again. Use `--force` only if the change is real.
5. Reply with the report's first lines and its "Needs a look" list. Ask the user to reload the page: it opens on **What changed**, where they settle each item.

## Write statuses back to a checklist
`checklist <map.html>`, or the user wants the statuses they set in the map written to the Markdown source: ask them to save the map, run `python3 "<skill>/scripts/checklist.py" "<map.html>" --dry-run`, show its lines, and run it without `--dry-run` once they agree. It sets `[x]` for done and `[ ]` for to do, changes nothing else, and keeps `<file>.bak`. Exit 3: the file changed meanwhile; run it again.

## Output
Reply with the path of the file you created, plus one line on what the map covers.
