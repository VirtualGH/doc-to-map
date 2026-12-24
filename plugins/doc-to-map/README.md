# doc-to-map

Turn any document into a mind map you can explore, edit and share, saved as a single offline HTML file.

Give Claude a file (Markdown, text, CSV, PDF, Word, Excel, PowerPoint, an image or a transcript), a web page, a whole doc site, or just a topic. Claude reads all of it and writes the map: every section with its key points, terms, steps and code, each item linked back to its page, heading, line or cell. Anything Claude adds on its own is marked as Claude's.

The map opens in any browser with no internet. In it you can fold branches, search, zoom out to see everything, switch between six layouts and four themes, present it one item at a time, print it, edit it and save it back to the file. It exports to Markdown, OPML, JSON Canvas (Obsidian), Mermaid and Anki. To study it, pick an item and press Quiz me: Claude asks you questions on it and judges your answers (with the Claude Code CLI only for now; exercises are in development). Later, Claude can refresh the map from the source and keep your edits.

**Try it:** [the Rust Book as a map](https://virtualgh.github.io/doc-to-map/rust-book.html) · [a small one](https://virtualgh.github.io/doc-to-map/)

## Install
In Claude Code:
```
/plugin marketplace add VirtualGH/doc-to-map
/plugin install doc-to-map@doc-to-map
```
On Claude Code 2.1.275 or later, one line does both: `/plugin install doc-to-map --marketplace VirtualGH/doc-to-map`.

## Use
```
/doc-to-map:doc-to-map notes.pdf
/doc-to-map:doc-to-map report.docx "only the budget and the risks"
/doc-to-map:doc-to-map https://doc.rust-lang.org/book/ site
```
Or just ask Claude for a mind map of a file.

You need Python 3.8 or later. Optional, to spend fewer tokens: `pip install pypdf Pillow` (the plugin never installs anything itself).

## What it runs, reads and sends
- **Local scripts:** Claude runs the Python scripts in `skills/doc-to-map/scripts` (standard library only) to read your file and build the map. They read only the files you name and write the map next to them. Working files (the outline, text taken from the source) are deleted once the map is built; a refresh keeps the old map as `.bak`.
- **Web pages:** only when you give a web address, `fetch.py` downloads that page, or with `site` the pages listed in that site's menu, after checking the site's robots.txt. It sends nothing but ordinary page requests, with the user agent `doc-to-map/0.1 (+https://github.com/VirtualGH/doc-to-map)`.
- **Quiz me:** only when you start a quiz, `quiz.py` runs on your computer and answers only the map's page there (127.0.0.1, with a random key). It asks your own Claude Code (`claude -p`, with no tools) and sends it the picked item, what's inside it and your answers, never your notes. Questions and results are saved next to the map in `<name>.quiz.json`; your answers aren't. It stops by itself after two hours without use.
- **Nothing else:** no accounts, no telemetry, no other servers. The map is a self-contained file: its fonts and formula renderer (KaTeX) are inside it, and it loads nothing from the internet.

Full documentation, examples and costs: https://github.com/VirtualGH/doc-to-map

MIT licence, © 2026 Andrea Fantini.
