# Join maps into one (`join <map.html> <map.html> … ["Title"]`)

The user wants one map made of several. A script joins them: each map becomes a branch of a new root, in the order given, and keeps everything (notes, statuses, links, study progress, requests, folds, moved items). The maps given stay as they are. It costs no tokens; regrouping **by topic** is a second step, only when asked.

1. If the maps may be open with unsaved changes, ask the user to save them first, unless they said they're saved.
2. Run `python3 "<skill>/scripts/join.py" "<a.map.html>" "<b.map.html>" … -o "<out.map.html>" --title "<title>"`.
   - The title: the user's, else leave `--title` out (the maps' titles joined).
   - The output: in the user's folder if they named one, else next to the first map; the file name from the title (lowercase, hyphens), ending in `.map.html`. It won't replace a file: if it exists, ask before adding `--force`.
   - "The maps use different presets": ask which one to use, naming the ones listed, then run again with `--preset <name>`. Kinds and statuses that preset doesn't have are cleared; tell the user which.
3. Tell the user the new map's path and what the script printed: the maps and their id prefixes (`m1-`, `m2-`), and the sources.

## By topic (only when the user asks: `join … by topic`, or "regroup it")

Say first that it costs about as much as writing a new map of that size. Then:

1. Run `python3 "<skill>/scripts/read.py" "<out.map.html>" -o "<out name>.outline.txt"`. Read the outline.
2. Edit it: under the root, put topic branches of your own (`{origin=claude}`), each named for what its items share, and move the items under them. Items about the same thing from different maps go under the same topic, side by side.
   - Move lines; don't rewrite, merge or drop them. Every line keeps its id, attributes, text, details (`=`, `+`, `?`, `->`) and the items inside it. The maps' old roots (`m1-…`) are items too: keep each one, as a topic of its own or inside one.
   - `left` and `right` go only on the root's children: drop them from the lines you move under a topic (the old roots have them). Colours (`c1`…`c9`) can stay.
   - Keep the header as it is (`id:`, `source:`, `preset:` lines).
   - A link (`->`) still points at its `#id`; you may add a few `->` links between items from different maps that are about the same thing.
3. Run `python3 "<skill>/scripts/build.py" "<out name>.outline.txt" -o "<out.map.html>" --force`. The same `id:` keeps the page state. Check its count: the nodes should be the joined map's count plus the topics you added. If any are missing, you dropped lines: put them back and build again.
4. Tell the user the topics you made, and ask them to reload the page.
