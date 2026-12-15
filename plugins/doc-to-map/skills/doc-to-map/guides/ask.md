# Answer the requests in a map (`ask <map.html>`)

In the page, the user left requests on items with **Ask Claude**: explain it, give an example, break it down, check the source, or their own words. You answer each one with new items under the item it's on. The page marks them as yours.

1. If the map may be open with unsaved changes, ask the user to save it first, unless they said it's saved.
2. Run `python3 "<skill>/scripts/read.py" "<map.html>" --inbox`. It lists each request (`@a1`) with the item's place in the map, its outline lines (text, details, and its anchor such as `p=12`) and the names of what's inside it. No requests → tell the user and stop.
3. Read what the answers need: the parts of the source the anchors point to (as in **Read the source** in SKILL.md; for a PDF, `extract.py --pages`). For a topic map, answer from your own knowledge.
4. Use Write (UTF-8) to create `<map name>.answers.txt` next to the map:

   ```
   @a1
   - Example: a leaf at noon {p=4} :: In full sun the light reactions run fast: water is split and oxygen leaves through the stomata.
     + ATP and NADPH go on to the Calvin cycle
   @a2
   - Not in the source :: The lecture doesn't say why rubisco is slow.
   ```

   - One block per request: `@<id>`, then outline lines as in **Write the outline**, starting at indent 0. They go under the asked item. Indent details and deeper items as usual.
   - Answer what was asked, briefly, in the map's language:
     - "explain": one item whose text explains;
     - "example": one item, labelled as an example;
     - "break it down": a few items, one per part;
     - "check the source": one item saying what the source says, with its anchor, and whether the item matches it.
   - Take the answer from the source and give anchors (`p=`, `h=`, `line=`; `src=s2` for the second source). If the source doesn't cover it, add one item that says so. Don't fill the gap from your own knowledge unless the user asks you to, or it's a topic map.
   - Allowed: `kind=` and `status=` (the map's preset), `tags=`, `closed`, anchors, `+ = > ?` details, and `-> #id` links (`read.py --ids` lists the ids).
   - Not allowed: `~` notes, `origin=`, `asked=`, `edited=`, colours and sides. The script marks the items as yours.
   - A request you can't answer: leave it out, and tell the user why. It stays in the inbox.
5. Run `python3 "<skill>/scripts/ask.py" "<map.html>" "<map name>.answers.txt"`. It:
   - adds the items as your answers (dashed in the page, kept by a refresh);
   - takes the answered requests out of the inbox;
   - keeps the old page as `<map.html>.bak`;
   - deletes the answers file;
   - prints a report.

   Exit 1: fix the problems it lists and run it again.
6. Reply with the report's lines. Ask the user to reload the page: it opens on **What changed**, with your answers listed.
