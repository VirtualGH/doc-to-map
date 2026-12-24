"""Tests for quiz.py, the quiz on the map: the page it serves, its requests and what goes to Claude.
Claude is the fake in fixtures/fake_claude.py.

Run from the repo root: python -m unittest discover -s tests
"""
import contextlib
import datetime
import http.client
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(ROOT, "plugins", "doc-to-map", "skills", "doc-to-map", "scripts")
FAKE = os.path.join(ROOT, "tests", "fixtures", "fake_claude.py")
sys.path.insert(0, SCRIPTS)
import dtm  # noqa: E402
import quiz  # noqa: E402

OUTLINE = """title: SecretTitle
source: secret-source.md
---
- SecretRoot {#root} :: SecretRootText.
  - Light {#light p=2} :: Light becomes energy.
    > Second line.
    + In the thylakoids
    = Where: membranes
    ? What is made? :: ATP
    ~ SecretNote on light
    -> #water relates :: splits
    -> #calvin relates :: SecretLinkOut
    - Water {#water kind=term} :: Split for electrons.
      ~ SecretNote on water
  - Calvin {#calvin} :: SecretSibling.
    -> #light supports :: SecretLinkIn
  - Bare {#bare}
    ~ SecretNote on bare
"""
EMPTY = dict.fromkeys(("hint", "verdict", "right", "fix", "answer", "remember"), "")


class QuizHelperTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.map = os.path.join(self.tmp, "plants à.map.html")
        data = dtm.validate_data(dtm.parse_outline(OUTLINE, today=datetime.date(2026, 12, 24)))
        dtm.write_text(self.map, dtm.render_page(data))
        with open(self.map, "rb") as f:
            self.before = f.read()
        self.log = os.path.join(self.tmp, "calls.jsonl")
        env = mock.patch.dict(os.environ, {
            "DOC_TO_MAP_CLAUDE": json.dumps([sys.executable, FAKE]), "FAKE_CLAUDE": "",
            "FAKE_CLAUDE_LOG": self.log, "CLAUDECODE": "1", "CLAUDE_CODE_SESSION_ID": "x",
            "CLAUDE_CODE_OAUTH_TOKEN": "kept"})
        env.start()
        self.addCleanup(env.stop)
        self.out = io.StringIO()
        for redirect in (contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(io.StringIO())):
            redirect.__enter__()
            self.addCleanup(redirect.__exit__, None, None, None)
        self.server = quiz.Server(self.map, quiz.Claude())
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.api = f"/{self.server.token}/api"

    def http(self, method, path, body=None, headers=None):
        c = http.client.HTTPConnection(*self.server.server_address, timeout=60)
        try:
            c.request(method, path, body, headers or {})
            r = c.getresponse()
            return r.status, dict(r.getheaders()), r.read().decode("utf-8")
        finally:
            c.close()

    def post(self, what, body, path=None, headers=None):
        head = {"Origin": f"http://{self.server.host}", "Content-Type": "application/json"}
        head.update(headers or {})
        if not isinstance(body, str):
            body = json.dumps(body)
        status, _, text = self.http("POST", path or f"{self.api}/{what}", body, head)
        return status, json.loads(text)

    def start(self, node="light"):
        status, got = self.post("quiz", {"node": node})
        self.assertEqual(status, 200, got)
        return got

    def calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding="utf-8") as f:
            return [json.loads(line) for line in f]

    def test_the_page_is_the_map_with_the_quiz_mark(self):
        path = self.server.address()[len(f"http://{self.server.host}"):]
        self.assertTrue(path.endswith("/plants%20%C3%A0.map.html"), path)
        status, headers, page = self.http("GET", path)
        self.assertEqual(status, 200)
        self.assertIn(f'<meta name="doc-to-map-quiz" content="{self.api}">\n<meta name="viewport"', page)
        self.assertEqual(dtm.extract_data(page), dtm.extract_data(dtm.read_text(self.map)))
        for name, value in (("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff"),
                            ("Referrer-Policy", "no-referrer"), ("X-Frame-Options", "DENY")):
            self.assertEqual(headers[name], value)
        with open(self.map, "rb") as f:
            self.assertEqual(f.read(), self.before)

    def test_nothing_else_is_served(self):
        token = self.server.token
        for path in ("/", f"/{token}", f"/{token}/", f"/{token}/calls.jsonl", f"/{token}/../calls.jsonl",
                     "/wrong/plants%20%C3%A0.map.html", f"/{token}x/plants%20%C3%A0.map.html"):
            with self.subTest(path=path):
                status, headers, text = self.http("GET", path)
                self.assertEqual((status, json.loads(text)), (404, {"error": "gone"}))
                self.assertEqual(headers["Cache-Control"], "no-store")
        status, _, text = self.http("GET", f"/{token}/plants%20%C3%A0.map.html", headers={"Host": "evil.example"})
        self.assertEqual((status, json.loads(text)), (400, {"error": "bad"}))

    def test_requests_from_elsewhere_are_refused(self):
        ask = {"node": "light"}
        port = self.server.server_address[1]
        for name, headers in (("host", {"Host": f"localhost:{port}"}), ("origin", {"Origin": "http://evil.example"}),
                              ("no origin", {"Origin": ""}), ("type", {"Content-Type": "text/plain"})):
            with self.subTest(name):
                self.assertEqual(self.post("quiz", ask, headers=headers), (400, {"error": "bad"}))
        self.assertEqual(self.post("quiz", ask, path="/wrong/api/quiz"), (404, {"error": "gone"}))
        self.assertEqual(self.post("other", ask), (404, {"error": "gone"}))
        self.assertEqual(self.calls(), [])
        status, _ = self.post("quiz", ask, headers={"Content-Type": "application/json; charset=utf-8"})
        self.assertEqual(status, 200)

    def test_bad_requests(self):
        qid = self.start()["quiz"]
        good = {"quiz": qid, "at": 0, "answer": "right"}
        for what, body in (("quiz", "{"), ("quiz", "[1]"), ("quiz", {}), ("quiz", {"node": 3}),
                           ("quiz", {"node": "light", "more": "x" * quiz.MAX_BODY}),
                           ("answer", dict(good, at=3)), ("answer", dict(good, at=True)),
                           ("answer", dict(good, at="0")), ("answer", dict(good, quiz=None)),
                           ("answer", dict(good, answer="  ")), ("answer", dict(good, answer=None)),
                           ("answer", dict(good, answer="x" * (quiz.MAX_ANSWER + 1)))):
            with self.subTest(body=str(body)[:60]):
                self.assertEqual(self.post(what, body), (400, {"error": "bad"}))
        self.assertEqual(len(self.calls()), 1)
        self.assertEqual(self.post("answer", dict(good, answer="x" * quiz.MAX_ANSWER))[0], 200)

    def test_gone_and_empty(self):
        self.assertEqual(self.post("quiz", {"node": "nothing"}), (404, {"error": "gone"}))
        self.assertEqual(self.post("quiz", {"node": "bare"}), (422, {"error": "empty"}))
        self.assertEqual(self.post("answer", {"quiz": "x", "at": 0, "answer": "a"}), (404, {"error": "gone"}))
        old, new = self.start()["quiz"], self.start()["quiz"]
        self.assertNotEqual(old, new)
        self.assertEqual(self.post("answer", {"quiz": old, "at": 0, "answer": "a"}), (404, {"error": "gone"}))

    def test_only_the_branch_is_sent(self):
        got = self.start()
        self.assertEqual([q["question"] for q in got["questions"]], ["Question 1?", "Question 2?", "Question 3?"])
        self.assertEqual([q["node"] for q in got["questions"]], ["light", "water", "light"])
        self.post("answer", {"quiz": got["quiz"], "at": 0, "answer": "my own words, right"})
        first, second = self.calls()
        sent = first["stdin"]
        for part in ("- Light {#light} :: Light becomes energy.", "> Second line.", "+ In the thylakoids",
                     "= Where: membranes", "? What is made? :: ATP", "-> #water relates :: splits",
                     "  - Water {#water} :: Split for electrons."):
            self.assertIn(part, sent)
        self.assertNotIn("Secret", sent)
        self.assertNotIn("calvin", sent)
        self.assertIn("my own words, right", second["stdin"])
        for call in (first, second):
            args = call["args"]
            for part in ("Light becomes", "my own words", "Secret"):
                self.assertNotIn(part, " ".join(args))
            self.assertEqual(os.path.basename(call["cwd"]), quiz.CHILD_DIR)
            self.assertNotIn("CLAUDECODE", call["env"])
            self.assertNotIn("CLAUDE_CODE_SESSION_ID", call["env"])
            self.assertIn("CLAUDE_CODE_OAUTH_TOKEN", call["env"])
            self.assertIn("--safe-mode", args)
            for flag, value in (("--tools", ""), ("--model", "sonnet"), ("--effort", "low")):
                self.assertEqual(args[args.index(flag) + 1], value)
        self.assertEqual(first["args"][-2], "--session-id")
        self.assertEqual(second["args"][-2:], ["--resume", first["args"][-1]])
        lines = self.out.getvalue().splitlines()
        self.assertRegex(lines[0], r"^3 questions: \d+\.\d s$")
        self.assertRegex(lines[1], r"^verdict: \d+\.\d s$")

    def test_two_tries_and_skip(self):
        qid = self.start()["quiz"]
        status, got = self.post("answer", {"quiz": qid, "at": 0, "answer": "half"})
        self.assertEqual((status, got), (200, dict(EMPTY, result="hint", hint="A hint.")))
        got = self.post("answer", {"quiz": qid, "at": 0, "answer": "half"})[1]
        self.assertEqual((got["result"], got["hint"], got["fix"]), ("partly", "", "What to fix."))
        self.assertIn("second and last try", self.calls()[-1]["stdin"])
        self.assertEqual(self.post("answer", {"quiz": qid, "at": 0, "answer": "right"}), (400, {"error": "bad"}))
        got = self.post("answer", {"quiz": qid, "at": 1, "skip": True})[1]
        self.assertEqual(got, dict(EMPTY, result="skipped", answer="A model answer.",
                                   remember="A sentence to remember."))
        got = self.post("answer", {"quiz": qid, "at": 2, "answer": "wrong"})[1]
        self.assertEqual((got["result"], got["verdict"]), ("review", "The verdict."))

    def test_a_hint_only_on_a_half_right_first_try(self):
        os.environ["FAKE_CLAUDE"] = "hint"
        qid = self.start()["quiz"]
        got = self.post("answer", {"quiz": qid, "at": 0, "answer": "right"})[1]
        self.assertEqual((got["result"], got["hint"]), ("knew", ""))
        self.post("answer", {"quiz": qid, "at": 1, "answer": "half"})
        got = self.post("answer", {"quiz": qid, "at": 1, "answer": "half"})[1]
        self.assertEqual((got["result"], got["hint"]), ("partly", ""))

    def test_claude_errors_and_the_try_after_them(self):
        qid = self.start()["quiz"]
        half = {"quiz": qid, "at": 0, "answer": "half"}
        for mode, status, code in (("fail", 502, "model"), ("garbage", 502, "model"), ("login", 503, "login")):
            os.environ["FAKE_CLAUDE"] = mode
            with self.subTest(mode):
                self.assertEqual(self.post("answer", half), (status, {"error": code}))
                self.assertEqual(self.post("quiz", {"node": "light"}), (status, {"error": code}))
        os.environ["FAKE_CLAUDE"] = "slow"
        with mock.patch.object(quiz, "TIMEOUT", 0.5):
            start = time.monotonic()
            self.assertEqual(self.post("answer", half), (504, {"error": "timeout"}))
            self.assertLess(time.monotonic() - start, 15)
        self.assertIsNone(self.server.quiz.model.child)
        os.environ["FAKE_CLAUDE"] = ""
        for command in ("not json", json.dumps([os.path.join(self.tmp, "no-such-program")])):
            os.environ["DOC_TO_MAP_CLAUDE"] = command
            self.assertEqual(self.post("answer", half), (503, {"error": "noClaude"}))
        os.environ["DOC_TO_MAP_CLAUDE"] = json.dumps([sys.executable, FAKE])
        self.assertEqual(self.post("answer", half)[1]["result"], "hint", "the failed calls weren't tries")

    def test_claude_cmd_is_replaced_by_its_exe(self):
        exe = os.path.join(self.tmp, "node_modules", "bin", "claude.exe")
        os.makedirs(os.path.dirname(exe))
        open(exe, "w").close()
        cmd = os.path.join(self.tmp, "claude.cmd")
        with open(cmd, "w") as f:
            f.write('@ECHO off\n"%dp0%\\node_modules\\bin\\claude.exe"   %*\n')
        del os.environ["DOC_TO_MAP_CLAUDE"]
        with mock.patch.object(shutil, "which", return_value=cmd):
            self.assertEqual(quiz.find_claude(), [exe])
        with mock.patch.object(shutil, "which", return_value=None):
            self.assertIsNone(quiz.find_claude())

    def test_a_relative_command_is_found_from_here(self):
        os.environ["DOC_TO_MAP_CLAUDE"] = json.dumps([sys.executable, os.path.relpath(FAKE)])
        self.assertEqual(quiz.find_claude(), [os.path.abspath(sys.executable), FAKE])

    def test_the_command_line(self):
        p = subprocess.Popen([sys.executable, os.path.join(SCRIPTS, "quiz.py"), self.map, "--no-open"],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8")
        try:
            self.assertRegex(p.stdout.readline(),
                             r"^Quiz: http://127\.0\.0\.1:\d+/[\w-]{20,}/plants%20%C3%A0\.map\.html$")
            self.assertIn("as saved in the file", p.stdout.readline())
        finally:
            p.kill()
            p.communicate()

    def test_starting_on_an_item(self):
        def run(at):
            self.out.seek(0)
            self.out.truncate()
            err = io.StringIO()
            with mock.patch.object(quiz.webbrowser, "open") as opened, contextlib.redirect_stderr(err), \
                    mock.patch.object(quiz.Server, "serve_forever", side_effect=KeyboardInterrupt):
                code = quiz.main([self.map, "--at", at])
            return code, opened, err.getvalue()

        for at in ("water", "#water"):
            code, opened, _ = run(at)
            self.assertEqual(code, 0)
            address = opened.call_args.args[0]
            self.assertTrue(address.endswith(".map.html?quiz#water"), address)
            self.assertIn(f"Quiz: {address}\n", self.out.getvalue())
        code, opened, err = run("nothere")
        self.assertEqual(code, 1)
        opened.assert_not_called()
        self.assertIn("no item #nothere", err)
        # The address of a quiz to start gives the same page.
        path = f"/{self.server.token}/plants%20%C3%A0.map.html"
        self.assertEqual(self.http("GET", path + "?quiz")[::2], self.http("GET", path)[::2])

    def test_it_stops_when_nobody_uses_it(self):
        server = quiz.Server(self.map, quiz.Claude())
        self.addCleanup(server.server_close)
        server.used -= quiz.IDLE + 1
        with self.assertRaises(quiz.Idle):
            server.serve_forever(0.01)
        self.server.used -= quiz.IDLE - 60
        self.http("GET", f"/{self.server.token}/x")
        self.assertLess(time.monotonic() - self.server.used, 60)  # a request counts as use


if __name__ == "__main__":
    unittest.main()
