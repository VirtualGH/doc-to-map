"""A stand-in for claude -p, for the quiz's tests: DOC_TO_MAP_CLAUDE='["python", "<this file>"]'.

It answers at once. As many questions as the schema asks, "Question <k>?", with k going on from the
highest number in the prompt, on the items it was told to ask about. An answer with the word
'right' is knew, 'half' partly (with a hint on the first try), anything else review; a question
skipped is skipped. A second try that still isn't right gets the follow-up "Missing part of
question <k>?". FAKE_CLAUDE=fail fails like the real program; login, garbage, slow and hint (a hint
whatever the try and the result) are for the helper's own tests. FAKE_CLAUDE_LOG=<file> writes
down each call, one JSON line.
"""
import json
import os
import re
import sys
import time


def questions(prompt, count):
    told = prompt.rsplit("\nWrite ", 1)[-1].split("\nAlready asked", 1)[0]
    ids = re.findall(r"#([A-Za-z0-9_-]+)", told) or ["?"]
    last = max([int(k) for k in re.findall(r"\bQuestion (\d+)\?", prompt)] or [0])
    return {"questions": [{"node": ids[i % len(ids)], "question": f"Question {last + i + 1}?"} for i in range(count)]}


def verdict(prompt, mode):
    out = dict.fromkeys(("hint", "verdict", "right", "fix", "answer", "remember", "again"), "")
    said = re.search(r"The person's answer:\n(.*)\n\nJudge it", prompt, re.S)
    words = re.findall(r"\w+", said.group(1).lower()) if said else []
    out["result"] = ("skipped" if not said else "knew" if "right" in words
                     else "partly" if "half" in words else "review")
    if out["result"] == "partly" and "\nFirst try." in prompt:
        out["hint"] = "A hint."
    else:
        out.update(verdict="The verdict.", right="What was right.", fix="What to fix.",
                   answer="A model answer.", remember="A sentence to remember.")
        if "write in again a short question" in prompt and out["result"] in ("partly", "review"):
            k = re.search(r"\nThe question, on the item [^\n]*\n\D*(\d+)", prompt)
            out["again"] = f"Missing part of question {k.group(1) if k else '?'}?"
    if mode == "hint":
        out["hint"] = "A hint."
    return out


def main():
    args = sys.argv[1:]
    prompt = sys.stdin.buffer.read().decode("utf-8")
    mode = os.environ.get("FAKE_CLAUDE", "")
    log = os.environ.get("FAKE_CLAUDE_LOG")
    if log:
        line = json.dumps({"args": args, "stdin": prompt, "cwd": os.getcwd(), "env": sorted(os.environ)}) + "\n"
        with open(log, "ab", buffering=0) as f:  # in one write: several can run at once
            f.write(line.encode("utf-8"))
    if mode == "fail":
        print("fake claude: it failed", file=sys.stderr)
        return 1
    if mode == "login":
        print(json.dumps({"type": "result", "is_error": True, "result": "Invalid API key. Please run /login"}))
        return 1
    if mode == "garbage":
        print("not JSON")
        return 0
    if mode == "slow":
        time.sleep(30)

    schema = json.loads(args[args.index("--json-schema") + 1])
    if "questions" in schema["properties"]:
        out = questions(prompt, schema["properties"]["questions"]["minItems"])
    else:
        out = verdict(prompt, mode)
    print(json.dumps({"type": "result", "is_error": False, "structured_output": out}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
