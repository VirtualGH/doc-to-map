# doc-to-map

A [Claude Code](https://claude.com/claude-code) skill that turns any document into a mind map you can explore, saved as a single offline HTML file.

> **Work in progress.** v0.1 isn't released yet. What works today: maps of any depth from md, txt, csv, pdf, docx, xlsx, pptx and images, plus links between nodes, search, folding, drag and zoom, and a Mermaid export. Next up: editing in the page, refreshing a map from its source without losing your edits, themes and readability work.

![A map of study notes on photosynthesis](examples/photosynthesis.png)

## What you get
- **One HTML file:** no server and no internet, and it opens in any modern browser. Send it to someone and it just works.
- **Any document:** notes, PDFs, Word, Excel, PowerPoint, images and transcripts. If you give no file, Claude maps a topic from its own knowledge and the page says so.
- **Nothing invented:** every node comes from the source, with its page, heading, line or cell. Anything Claude adds itself, such as a gap or a question, has a dashed border and a label saying it's Claude's.
- **Built to read:** branches fold, search highlights the matches, links between nodes show on selection, a side panel shows the detail, and the map works on phones.
- **Mermaid too:** `mermaid` writes a read-only Mermaid mind map note, which Obsidian displays.

## Install
For now, copy the `skills/doc-to-map` folder into `~/.claude/skills/`. A plugin install comes with v0.1.

You need Python 3.8 or later. The scripts use only the standard library.

## Use
```
/doc-to-map notes.pdf
/doc-to-map report.docx "only the budget and the risks" out maps
/doc-to-map lecture.pptx mermaid
/doc-to-map "the French Revolution"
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

`build.py` checks the outline and builds the page. Claude never sees the page's own code, which keeps each run cheap. `read.py` turns a map back into its outline, so Claude can change or extend it later. See [SKILL.md](skills/doc-to-map/SKILL.md) for the full format, and [examples/](examples/) for a source, its outline and the built map.

## Development
```
python -m unittest discover -s tests
node --test "tests/*.test.js"
```

## Licence
[MIT](LICENSE) © 2026 Andrea Fantini. The maps you make are yours. Each map carries the MIT notice for the page code inside it.
