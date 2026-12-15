# doc-to-map

A [Claude Code](https://claude.com/claude-code) skill that turns any document into a mind map you can explore, saved as a single offline HTML file.

It's for seeing a document, or any body of information, more clearly: as a map. You see the whole of it at once and how its parts fit together, then open whichever part you need. That helps with many things: studying, making a long text easier to read, finding your way around a manual, a contract or a pile of notes.

> **Work in progress.** v0.1 isn't released yet. What works today: maps that cover the whole document, at any depth, from md, txt, csv, pdf, docx, xlsx, pptx, images, web pages and whole doc sites; labelled links between nodes, including links Claude suggests; search, folding, focus mode, drag and zoom; six layouts (two sides, all around, a tree on the right, an org chart, a timeline and a fishbone); an outline view; four themes; print; editing in the page with undo and saving; refreshing a map from its source without losing your edits; the page in English or Italian; presets for study, papers, meetings, projects, requirements, contracts and processes; exports to Markdown, OPML, JSON Canvas, Mermaid, Anki and JSON; imports from OPML and Markdown outlines; checklists written back to Markdown; quiz questions, worksheets and a Present mode (Study mode is switched off while it's reworked); formulas shown as math; code examples, coloured; requests to Claude left in the page and answered in the map; a library page for a folder of maps; joining maps into one. Next up: the v0.1 release.

![A map of study notes on photosynthesis: adding an item, focus mode, a request to Claude, the All around, Org chart and Timeline layouts, levels, Present, Study, themes and the outline view](examples/demo.gif)

## What you get
- **One HTML file:** no server and no internet, and it opens in any modern browser. Send it to someone and it just works.
- **Any document:** notes, PDFs, Word, Excel, PowerPoint, images, transcripts and web pages. If you give no file, Claude maps a topic from its own knowledge and the page says so.
- **The whole document:** Claude reads every section in full and puts each subheading under its section, with its key points, terms, lists and steps, folded so the first view stays clean. The map is for learning the document and for looking things up in it. Long documents are written a branch at a time, so a whole book fits.
- **Web pages and online docs:** give a web address and Claude maps the page's article, without its menus. Add `site` for a doc site or online book (mdBook, Sphinx, MkDocs, Docusaurus and the like): every page in its menu, in order. Each item links back to its page, at its heading, and a refresh fetches the site again and rereads only the pages that changed. The fetcher asks each site's robots.txt first.
- **Nothing invented:** every node comes from the source, with its page, heading, line or cell. Anything Claude adds itself, such as a gap or a question, has a dashed border and a label saying it's Claude's.
- **Built to read:** set in Atkinson Hyperlegible, a typeface made so similar letters are easy to tell apart, embedded so it works offline. Branches fold, the Levels buttons (or keys `1` to `4`) show as many levels as you want, search highlights the matches, and a side panel shows the detail. Zoomed far out, items turn into coloured bars and the branch names stay readable, like the names on a city map. Focus mode (`F`) dims everything except one item, what's inside it and what it links to.
- **Outline view:** the same map as a list you read top to bottom, with all the text. Easier on a phone and with a screen reader, and the panel works the same.
- **A panel as wide as you like:** drag the bar between the map and the panel to make the panel wider (the map gets narrower), or press `⧉` to open the panel in its own window, like a browser's inspector, and give the map the whole page. The window follows the selection and edits as before; close it to dock the panel again.
- **Themes:** Light, Dark, High contrast and Blueprint; Auto follows your system. Every theme is checked by a test for contrast (text at least 7:1) and for branch colours that stay apart with colour blindness.
- **Print:** the map as you see it on one landscape page, then the whole outline with all the text. Or a worksheet: the map with its last items blank and numbered, and the answers on the next page.
- **Quiz questions:** add `quiz` when you ask for a map and Claude also writes a question or two for the items worth testing; the panel shows them under "Check yourself", and the Anki export uses them. (Study mode, which went through the map card by card, is switched off for now while it's reworked.)
- **Formulas:** when your notes have math, Claude writes it in TeX (`$\pi r^2$`) and the map shows it as math: in items, the panel, Present and print. The math typesetter, KaTeX, is built into a map only when it has a formula, and a price like `$20` stays text. The Anki export turns formulas into Anki's own math.
- **Code:** from a programming book, docs or a tutorial, Claude keeps the source's code: each concept gets a short, complete example in a code block, coloured (Rust, Python, JavaScript, Go, C, Java, shell, TOML, JSON and SQL, and the basics for any other language) with a Copy button, in the panel, Outline, Present and print. Names like `impl` show as code in the text, and items with code carry a `</>` mark on the map. The colouring is built into the page, so it works offline.
- **Present:** full screen, one item at a time in outline order, zoomed in with its text in a caption (`P`, then the arrow keys). Fold branches or pick Levels first to choose how much it shows.
- **Your language:** the page's buttons and messages are in English or Italian, from the map's `lang`.
- **Links that say why:** links between nodes have a type (depends on, blocks, supports, contradicts…) and a label, shown when they matter. Claude can also suggest links the document doesn't state, drawn dotted, for you to accept or reject; contradictions are marked in red.
- **Six layouts:** the same map drawn another way, from the menu. Two sides puts the branches left and right of the centre; All around spreads them all around it (drag a branch round to turn it); Right-hand tree puts them all on the right; Org chart hangs them below the root, with short lists in columns; Timeline sets them along a line in order, above and below; Fishbone puts causes on bones that lead to the effect. Each layout remembers where you dragged things. Add `around`, `tree`, `org`, `timeline` or `fishbone` when you ask for a map and it opens that way.
- **Yours to edit:** add, rename, move and delete nodes (or delete one and keep what's inside it), set a status, tags or a colour, write your own notes, and add or change links (`L`), with undo. Press `?` in the map for the keys.
- **Saves itself:** in Chrome and Edge, Save writes straight back to the file. Other browsers download the updated page. Unsaved changes are kept in the browser, so closing the tab doesn't lose them.
- **Back to Claude:** **Copy for Claude** copies a short list of what you changed, to paste into Claude Code. Claude keeps your nodes, links, changes and notes when it updates the map.
- **Ask Claude:** on any item, ask Claude to explain it, give an example, break it down, check it against the source, or anything you write (`A`). Then `/doc-to-map ask <map>` answers every request from the source, as new items under the ones you asked about, marked as Claude's; the page opens on them.
- **Follows the source:** when the document changes, `/doc-to-map refresh <map>` updates the map and keeps your work. The page then shows what changed, and asks you about the few cases where the source and your edits disagree.
- **Presets for the job:** name one when you ask (`study`, `paper`, `meeting`, `project`, `requirements`, `contract` or `process`) and the map uses its kinds of item and statuses: action items with an owner and a due date, requirements covered or missing, terms you understood or need to review. Without one it's generic. You can switch it later in the map's panel.
- **Export:** the Export button saves the map as Markdown (a document to read), OPML (for outliners and most mind-map apps), JSON Canvas (an Obsidian canvas you can keep editing, with every item and link), Mermaid, Anki flashcards (importing them again updates the cards) or JSON.
- **Checklists both ways:** tick a task in the map and `/doc-to-map checklist <map>` writes `[x]` or `[ ]` back to your Markdown file, changing nothing else; tick it in the file and a refresh brings it into the map.
- **Import:** an OPML file (exported from XMind, MindNode, Freeplane, Workflowy, Logseq and most outliners) or a Markdown outline becomes a map as it is: a script converts it, so Claude doesn't read or rewrite it; checkboxes become tasks, and a refresh follows the file later.
- **Library:** `/doc-to-map library <folder>` makes one page for all the maps in a folder: a card for each with its progress, one search across them all that opens a map at the item, and the ideas that come up in more than one map. A script does it, so it costs no tokens; any map also opens at an item with `map.html#<id>`.
- **Join maps:** `/doc-to-map join a.map.html b.map.html "Title"` puts several maps in one, each as a branch, keeping your notes, statuses, links, study progress and requests. Add `by topic` and Claude regroups the items by what they're about.
- **Mermaid too:** `mermaid` writes a read-only Mermaid mind map note, which Obsidian displays.

## Install
In Claude Code:
```
/plugin marketplace add VirtualGH/doc-to-map
/plugin install doc-to-map@doc-to-map
```
On Claude Code 2.1.275 or later, one line does both: `/plugin install doc-to-map --marketplace VirtualGH/doc-to-map`.

As a plugin, the skill is called `/doc-to-map:doc-to-map`. Claude also uses it by itself when you ask for a mind map of a file.

Without the plugin system, copy the `skills/doc-to-map` folder into `~/.claude/skills/`; then it's `/doc-to-map`, as in the examples below.

You need Python 3.8 or later. The scripts use only the standard library.

Optional, to spend fewer tokens: `pip install pypdf Pillow`.
- **pypdf:** Claude reads a PDF's text instead of its page images, and looks at a page only when it has no text, a picture or a chart. That's often 5 to 10 times cheaper.
- **Pillow:** big photos are shrunk to about half the tokens, and BMP and TIFF images (scans with several pages too) are converted so Claude can read them. Add `pillow-heif` for iPhone photos (HEIC).

Without them, Claude reads PDFs and images as before, and says once that they'd help.

## Use
```
/doc-to-map notes.pdf
/doc-to-map report.docx "only the budget and the risks" out maps
/doc-to-map lecture.pptx around
/doc-to-map incident-report.md fishbone
/doc-to-map chapter3.pdf study quiz
/doc-to-map call-transcript.txt meeting
/doc-to-map plan.opml
/doc-to-map import outline.md
/doc-to-map lecture.pptx mermaid
/doc-to-map https://en.wikipedia.org/wiki/Water_cycle
/doc-to-map https://doc.rust-lang.org/book/ site
/doc-to-map "the French Revolution"
/doc-to-map refresh notes.map.html
/doc-to-map checklist todo.map.html
/doc-to-map ask notes.map.html
/doc-to-map library maps
/doc-to-map join week1.map.html week2.map.html "Biology" by topic
```

## How it works
Claude reads the document and writes a short outline:

```
title: Photosynthesis
source: lecture3.pdf
---
- Photosynthesis :: Plants turn light, water and CO2 into sugar and oxygen.
  - Light reactions {#light p=3} :: Light energy becomes chemical energy.
  - Calvin cycle {p=7} :: Fixes CO2 into sugar.
    -> #light depends-on :: needs ATP and NADPH
```

`build.py` checks the outline and builds the page. Claude never sees the page's own code, which keeps each run cheap. `read.py` turns a map back into its outline, so Claude can change or extend it later. For a refresh, Claude writes a fresh outline that keeps the ids of the items it already had, and `merge.py` merges it by fixed rules: your items, notes and edits stay, and Claude's items follow the source. See [SKILL.md](skills/doc-to-map/SKILL.md) for the full format, and [examples/](examples/) for a source, its outline and the built map.

## What it costs
Measured on 2026-12-09: one run each, in a new headless Claude Code session (`claude -p`, high effort), at API prices. On a Pro or Max plan there's no bill per run; it counts toward your plan's usage.

| Run | Opus 5.5 | Sonnet 5.5 |
|---|---|---|
| Mermaid map of short notes (340 words) | $0.19 · 22 s | $0.08 · 13 s |
| Map of a 2,900-word article | $0.30 · 41 s | $0.13 · 25 s |
| Meeting map of a one-hour transcript (8,700 words) | $0.42 · 48 s | $0.22 · 41 s |
| Study map of a 15-page paper (PDF, its text read with pypdf) | $0.44 · 55 s | $0.22 · 43 s |
| Refresh after the article changed | $0.33 · 40 s | $0.17 · 37 s |
| Editing and exporting in the page | $0 | $0 |

- Each figure includes starting a new session (about $0.05 on Opus, $0.03 on Sonnet). Inside a long conversation a run costs more, because everything said before is read again at each step.
- The page's code never enters Claude's context: Claude writes only the outline, and its whole output per run, thinking and reply included, was 2,000 to 6,000 tokens.
- These runs came before maps began to cover every section (December 2026), so long documents now cost more than the table shows. New figures come with the release.
- The documents: [examples/photosynthesis.md](examples/photosynthesis.md), Wikipedia's "Water cycle" article, the Federal Reserve press conference of 18 September 2024, and "Attention Is All You Need" (Vaswani et al., 2017).

## Development
```
python -m unittest discover -s tests
node --test "tests/*.test.js"
node tests/browser_smoke.mjs
```
The last one edits a map in headless Chrome, Edge or Brave (set `CHROME` to pick one) and checks the saved page. It needs Node 22 or later.

`node tools/demo_gif.mjs` records the GIF above from the example map (it also needs ffmpeg).

## Licence
[MIT](LICENSE) © 2026 Andrea Fantini. The maps you make are yours. Each map carries the MIT notice for the page code inside it.

Built in: the Atkinson Hyperlegible Next and Mono fonts (SIL Open Font License 1.1, in `page/fonts`) and, in maps with formulas, [KaTeX](https://katex.org) with its fonts (MIT, in `page/katex`). Their licences go into each map with them.
