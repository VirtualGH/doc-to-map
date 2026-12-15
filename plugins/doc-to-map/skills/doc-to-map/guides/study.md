# Grade the answers typed in a map (`study <map.html>`)

In the page's Study mode, the user typed answers to the map's cards. The page compared each with the map's answer by its key terms and the user gave it a result (knew it, partly, not yet). You grade each answer properly, against the source: your grade counts, and replaces the user's result in their study progress.

1. If the map may be open with unsaved changes, ask the user to save it first, unless they said it's saved.
2. Run `python3 "<skill>/scripts/read.py" "<map.html>" --answers`. It lists each answer waiting for a grade (`@t1`) with the item's place in the map and its outline line (with its anchor, such as `p=12`), the card's question, what the map says, what the user typed and the result they gave. None → tell the user and stop.
3. Read what grading needs: the parts of the source the anchors point to (as in **Read the source** in SKILL.md; for a PDF, `extract.py --pages`). Grade against the source, not only against the map's short answer: an answer the map's words don't cover can still be right. For a topic map, grade from your own knowledge.
4. Use Write (UTF-8) to create `<map name>.grades.txt` next to the map, one line per answer:

   ```
   @t1 knew :: Right: the light reactions split water and release oxygen.
   @t2 partly :: Sugar, yes, but it also needs ATP and NADPH from the light reactions (p. 4).
   @t3 not :: That's the stroma; the thylakoids are the stacked membranes that hold chlorophyll.
   ```

   - `knew`: the answer is right and covers what the question asks, in any words.
   - `partly`: right as far as it goes, but misses something the question asks for, or has a small mistake.
   - `not`: wrong, or misses the point.
   - The note, in the map's language, one or two short sentences (at most 400 characters): what was right, then what was missing or wrong, from the source. Speak to the user ("you"), kindly and plainly. Add a page or heading when it helps them look it up.
   - An answer you can't grade (the item changed, the source is missing): leave it out and tell the user why. It keeps waiting.
5. Run `python3 "<skill>/scripts/grade.py" "<map.html>" "<map name>.grades.txt"`. It:
   - adds your grades and notes to the answers;
   - where your grade differs from the user's result, fixes their study progress (and, in the study preset, the item's status);
   - keeps only the last graded answer of each card, and every answer still waiting;
   - keeps the old page as `<map.html>.bak`;
   - deletes the grades file;
   - prints a report.

   Exit 1: fix the problems it lists and run it again.
6. Reply with the report's lines, and in a sentence or two what to go over again, if anything. Ask the user to reload the page: it says what you graded, offers to study the ones not known, and each item's panel shows your notes.
