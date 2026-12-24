"""A stand-in for claude -p, for the quiz's tests: DOC_TO_MAP_CLAUDE='["python", "<this file>"]'.

It answers at once: questions "Question 1?" to "Question 3?"; an answer with the word 'right' is
knew, 'half' partly (with a hint on the first try), anything else review; a question skipped is
skipped. FAKE_CLAUDE=fail fails like the real program; login, garbage, slow and hint (a hint
whatever the try and the result) are for the helper's own tests. FAKE_CLAUDE_LOG=<file> writes
down each call, one JSON line.
"""
import json
import os
import re
import sys
import time


def main():
    args = sys.argv[1:]
    prompt = sys.stdin.buffer.read().decode("utf-8")
    mode = os.environ.get("FAKE_CLAUDE", "")
    log = os.environ.get("FAKE_CLAUDE_LOG")
    if log:
        with open(log, "a", encoding="utf-8") as f:
            f.write(json.dumps({"args": args, "stdin": prompt, "cwd": os.getcwd(), "env": sorted(os.environ)}) + "\n")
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
        ids = re.findall(r"\{#([A-Za-z0-9_-]+)", prompt) or ["?"]
        out = {"questions": [{"node": ids[k % len(ids)], "question": f"Question {k + 1}?"} for k in range(3)]}
    else:
        out = dict.fromkeys(("hint", "verdict", "right", "fix", "answer", "remember"), "")
        said = re.search(r"The person's answer:\n(.*)\n\nJudge it\.", prompt, re.S)
        words = re.findall(r"\w+", said.group(1).lower()) if said else []
        out["result"] = ("skipped" if not said else "knew" if "right" in words
                         else "partly" if "half" in words else "review")
        if out["result"] == "partly" and ", first try." in prompt:
            out["hint"] = "A hint."
        else:
            out.update(verdict="The verdict.", right="What was right.", fix="What to fix.",
                       answer="A model answer.", remember="A sentence to remember.")
        if mode == "hint":
            out["hint"] = "A hint."
    print(json.dumps({"type": "result", "is_error": False, "session_id": args[-1], "structured_output": out}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
