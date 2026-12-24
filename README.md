# doc-to-map

A [Claude Code](https://claude.com/claude-code) skill that turns any document into a mind map you can explore, saved as a single offline HTML file.

It's for seeing a document, or any body of information, more clearly: as a map. You see the whole of it at once and how its parts fit together, then open whichever part you need. That helps with many things: studying, making a long text easier to read, finding your way around a manual, a contract or a pile of notes.

![The Rust Book as a map: its chapters, then all 533 items zoomed out, a search, an item's code in the panel, focus mode, Present, the All around and Org chart layouts, the Dark and Blueprint themes and the outline view](examples/demo.gif)

<sub>The map in the demo is the whole of [The Rust Programming Language](https://doc.rust-lang.org/book/) (Klabnik, Nichols, Krycho and the Rust Community, MIT or Apache 2.0), made with `/doc-to-map https://doc.rust-lang.org/book/ site`.</sub>

**Try it in your browser:** [the Rust Book map](https://virtualgh.github.io/doc-to-map/rust-book.html), or a small one, [Photosynthesis](https://virtualgh.github.io/doc-to-map/), made from [these notes](examples/photosynthesis.md). They're the same files as in [examples](examples): download one and it works offline.

## What you get

### 📄 From any source
| | |
|---|---|
| **One HTML file** | No server and no internet; it opens in any modern browser. Send it to someone and it just works. |
| **Any document** | Notes, PDFs, Word, Excel, PowerPoint, images, transcripts and web pages. With no file, Claude maps a topic from its own knowledge, and the page says so. |
| **The whole document** | Claude reads every section in full and puts each subheading under its section, with its key points, terms, lists and steps, folded so the first view stays clean. Long documents are written a branch at a time, so a whole book fits. |
| **Web pages and doc sites** | Give a web address and Claude maps the page's article, without its menus. Add `site` for a doc site or online book (mdBook, Sphinx, MkDocs, Docusaurus…): every page in its menu, in order, each item linked back to its page. The fetcher asks each site's robots.txt first. |
| **Nothing invented** | Every node comes from the source, with its page, heading, line or cell. Anything Claude adds itself has a dashed border and a label saying it's Claude's. |
| **Import** | An OPML file (from XMind, MindNode, Freeplane, Workflowy, Logseq and most outliners) or a Markdown outline becomes a map as it is; a script converts it, so it costs no tokens. |

### 🗺️ Read it your way
| | |
|---|---|
| **Built to read** | Set in Atkinson Hyperlegible, embedded so it works offline. Branches fold, Levels (<kbd>1</kbd>–<kbd>4</kbd>) show as much as you want, search highlights the matches, and a side panel shows the detail. |
| **Zoom out, see it all** | Far out, items turn into coloured bars and the branch names stay readable, like the names on a city map. |
| **Focus** | <kbd>F</kbd> dims everything except one item, what's inside it and what it links to. |
| **Six layouts** | Two sides, All around, Right-hand tree, Org chart, Timeline and Fishbone. Each remembers where you dragged things; add `around`, `tree`, `org`, `timeline` or `fishbone` when you ask and the map opens that way. |
| **Outline view** | The same map as a list you read top to bottom, with all the text. Easier on a phone and with a screen reader. |
| **Themes** | Light, Dark, High contrast and Blueprint; Auto follows your system. A test checks every theme for contrast (text at least 7:1) and for branch colours that stay apart with colour blindness. |
| **A wide panel** | Drag the bar to make the panel wider, or press `⧉` to open it in its own window and give the map the whole page. |
| **Links that say why** | Links have a type (depends on, blocks, supports, contradicts…) and a label. Claude can suggest links the document doesn't state, drawn dotted, for you to accept or reject. |
| **Your language** | Buttons and messages in English or Italian, from the map's `lang`. |

### 💻 Code and formulas
| | |
|---|---|
| **Code** | From a programming book, docs or a tutorial, each concept gets a short, complete example from the source, coloured (Rust, Python, JavaScript, Go, C, Java, shell, TOML, JSON, SQL and the basics of any other language), with a Copy button. Items with code carry a `</>` mark. |
| **Formulas** | Math written in TeX (`$\pi r^2$`) shows as math, in items, the panel, Present and print. KaTeX is built into a map only when it has a formula, and a price like `$20` stays text. |

### 🎓 Study and present
| | |
|---|---|
| **Present** | Full screen, one item at a time in outline order, zoomed in, with its text and code in a caption (<kbd>P</kbd>, then the arrow keys). Fold branches or pick Levels first to choose how much it shows. |
| **Study with Quiz me** | Read the map, then test yourself on it. Pick an item, press **Quiz me** and choose how deep to go: Claude asks you questions on it and what's inside it, one at a time. You answer in your own words; a half-right answer gets a hint and a second try, then you see what was right and what to fix. The next quiz starts from what you missed. See [Study a map with Quiz me](#study-a-map-with-quiz-me). |
| **Exercises** (in development) | Tasks to solve on your own, such as a piece of code to write, with Claude checking your solution. Not in this version yet. |
| **Quiz questions** | Add `quiz` when you ask and Claude writes a question or two for the items worth testing; the panel shows them under "Check yourself", and the Anki export uses them. |
| **Print** | The map on one landscape page, then the whole outline with all the text. Or a worksheet: the map with its last items blank and numbered, and the answers on the next page. |
| **Presets** | Name one when you ask (`study`, `paper`, `meeting`, `project`, `requirements`, `contract` or `process`) and the map uses its kinds of item and statuses: action items with an owner and a due date, requirements covered or missing, terms to review. |

### ✏️ Edit, and keep it in step
| | |
|---|---|
| **Yours to edit** | Add, rename, move and delete nodes, set a status, tags or a colour, write your own notes, and add links (<kbd>L</kbd>), with undo. <kbd>?</kbd> shows the keys. |
| **Saves itself** | In Chrome and Edge, Save writes straight back to the file; other browsers download the updated page. Unsaved changes are kept in the browser. |
| **Ask Claude** | On any item, ask Claude to explain it, give an example, break it down or check it (<kbd>A</kbd>). `/doc-to-map ask <map>` answers every request from the source, as new items marked as Claude's. |
| **Back to Claude** | **Copy for Claude** copies a short list of what you changed, to paste into Claude Code. Claude keeps your nodes, links and notes when it updates the map. |
| **Follows the source** | When the document changes, `/doc-to-map refresh <map>` updates the map and keeps your work, then shows what changed. |
| **Checklists both ways** | Tick a task in the map and `/doc-to-map checklist <map>` writes `[x]` back to your Markdown file; tick it in the file and a refresh brings it into the map. |

### 📦 Share and organise
| | |
|---|---|
| **Export** | Markdown, OPML, JSON Canvas (an Obsidian canvas with every item and link), Mermaid, Anki flashcards (importing again updates the cards) or JSON. |
| **Library** | `/doc-to-map library <folder>`: one page for all the maps in a folder, a search across them all that opens a map at the item, and the ideas that come up in more than one map. No tokens. |
| **Join maps** | `/doc-to-map join a.map.html b.map.html "Title"` puts several maps in one, each as a branch, keeping your notes, statuses and links. Add `by topic` and Claude regroups them. |
| **Mermaid too** | `mermaid` writes a read-only Mermaid mind map note, which Obsidian displays. |

## Install
In Claude Code:
```
/plugin marketplace add VirtualGH/doc-to-map
/plugin install doc-to-map@doc-to-map
```
On Claude Code 2.1.275 or later, one line does both: `/plugin install doc-to-map --marketplace VirtualGH/doc-to-map`.

As a plugin, the skill is called `/doc-to-map:doc-to-map`. Claude also uses it by itself when you ask for a mind map of a file.

Without the plugin system, copy the `plugins/doc-to-map/skills/doc-to-map` folder into `~/.claude/skills/`; then it's `/doc-to-map`, as in the examples below.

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

## Study a map with Quiz me
Reading a map isn't yet knowing it. Quiz me has Claude question you on the part you're studying and tells you what you got, what you missed and what to go over again.

1. Open the map's file in your browser (download it first if it's online), pick an item and press **Quiz me**.
2. Choose **Low** (only the main ideas), **Medium** (the details that matter too) or **High** (almost every item), then press **Open Claude Code** and allow it in the browser.
3. Claude Code opens in a terminal with the request already written. Press Enter there and go back to your tab: the quiz starts in it by itself. Other quizzes in that tab start at once, while that Claude Code session stays open.

- **This first version works with the Claude Code CLI only**, not with the Claude desktop app. You need the CLI, logged in, and doc-to-map on the same computer. With another AI, **Copy for another AI** copies the instructions and the item's text to paste into its chat.
- Claude gets only the item you picked and what's inside it, never your notes. Questions and results, not your answers, are saved next to the map in `<name>.quiz.json`; you can move or delete them from the page.
- It uses your Claude plan or API credit, like any other request.
- A map made before this version has no Quiz me button. Rebuild it once, and your changes stay: `python <skill folder>/scripts/build.py old.map.html -o old.map.html --force`.
- **Still in development: exercises.** Next to the questions there will be tasks to solve on your own, for example in your code editor, with Claude checking what you did.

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

`build.py` checks the outline and builds the page. Claude never sees the page's own code, which keeps each run cheap. `read.py` turns a map back into its outline, so Claude can change or extend it later. For a refresh, Claude writes a fresh outline that keeps the ids of the items it already had, and `merge.py` merges it by fixed rules: your items, notes and edits stay, and Claude's items follow the source. See [SKILL.md](plugins/doc-to-map/skills/doc-to-map/SKILL.md) for the full format, and [examples/](examples/) for a source, its outline and the built map (photosynthesis), and a whole book (the Rust Book).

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
- These runs came before maps began to cover every section (December 2026), so long documents now cost more than the table shows.
- The documents: [examples/photosynthesis.md](examples/photosynthesis.md), Wikipedia's "Water cycle" article, the Federal Reserve press conference of 18 September 2024, and "Attention Is All You Need" (Vaswani et al., 2017).

## Development
```
python -m unittest discover -s tests
node --test "tests/*.test.js"
node tests/browser_smoke.mjs
node tests/quiz_smoke.mjs
```
The last two use headless Chrome, Edge or Brave (set `CHROME` to pick one) and need Node 22 or later: one edits a map and checks the saved page, the other takes quizzes with a fake Claude.

`node tools/demo_gif.mjs` records the GIF above from the Rust Book example map (it also needs ffmpeg).

## Licence
[MIT](LICENSE) © 2026 Andrea Fantini. The maps you make are yours. Each map carries the MIT notice for the page code inside it.

Built in: the Atkinson Hyperlegible Next and Mono fonts (SIL Open Font License 1.1, in [`page/fonts`](plugins/doc-to-map/skills/doc-to-map/page/fonts)) and, in maps with formulas, [KaTeX](https://katex.org) with its fonts (MIT, in [`page/katex`](plugins/doc-to-map/skills/doc-to-map/page/katex)). Their licences go into each map with them.
