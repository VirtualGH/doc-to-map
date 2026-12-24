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
import socket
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
STAMP = r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def make_map(path, outline=OUTLINE):
    data = dtm.validate_data(dtm.parse_outline(outline, today=datetime.date(2026, 12, 24)))
    dtm.write_text(path, dtm.render_page(data))
    return data


def big_outline(n, text="Text"):
    """A root with n items in the order i0, i1, ... : each even one under the root, each odd one
    below the one before."""
    lines = ["title: Big", "---", "- Top {#top} :: Top text."]
    for i in range(n):
        lines.append("  " * (1 + i % 2) + f"- Item {i} {{#i{i}}} :: {text} {i}.")
    return "\n".join(lines) + "\n"


def saved(k, node, result, day, of=""):
    return {"id": f"q{k}", "node": node, "of": of, "question": f"Saved {k}?", "result": result,
            "date": f"2026-12-{day:02}T10:00:00Z", "times": 1}


class Stub:
    """A model in this process: write and judge can be replaced, and each call waits for its gate."""

    def __init__(self):
        self.calls, self.gate, self.fail = [], threading.Event(), 0
        self.gate.set()
        self.running = self.most = self.k = 0
        self.lock = threading.Lock()

    def ask(self, system, prompt, schema):
        writing = "questions" in schema["properties"]
        with self.lock:
            self.calls.append((schema["properties"]["questions"]["minItems"] if writing else "verdict", prompt))
            self.running += 1
            self.most = max(self.most, self.running)
        try:
            return self.write(prompt, schema["properties"]["questions"]["minItems"]) if writing else self.judge(prompt)
        finally:
            with self.lock:
                self.running -= 1

    def write(self, prompt, n):
        self.gate.wait(20)
        if self.fail:
            self.fail -= 1
            raise quiz.QuizError("model")
        ids = quiz.re.findall(r"#([\w-]+)", prompt.rsplit("\nWrite ", 1)[1].split("\nAlready asked")[0])
        out = []
        for i in range(n):
            self.k += 1
            out.append({"node": ids[i % len(ids)], "question": f"New {self.k}?"})
        return {"questions": out}

    def judge(self, prompt):
        return dict(EMPTY, result="knew", verdict="Yes.", again="")

    def groups(self):
        with self.lock:
            return [n for n, _ in self.calls if n != "verdict"]

    def stop(self):
        pass


class QuizCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.map = os.path.join(self.tmp, "plants à.map.html")
        self.data = make_map(self.map)
        self.results = os.path.join(self.tmp, "plants à.quiz.json")
        with open(self.map, "rb") as f:
            self.before = f.read()
        self.log = os.path.join(self.tmp, "calls.jsonl")
        env = mock.patch.dict(os.environ, {
            "DOC_TO_MAP_CLAUDE": json.dumps([sys.executable, FAKE]), "FAKE_CLAUDE": "",
            "FAKE_CLAUDE_LOG": self.log, "CLAUDECODE": "1", "CLAUDE_CODE_SESSION_ID": "x",
            "CLAUDE_CODE_OAUTH_TOKEN": "kept"})
        env.start()
        self.addCleanup(env.stop)
        self.out, self.err = io.StringIO(), io.StringIO()
        for redirect in (contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.err)):
            redirect.__enter__()
            self.addCleanup(redirect.__exit__, None, None, None)
        self.serve(self.map)

    def serve(self, path, model=None, tab=None):
        self.server = quiz.Server(path, model or quiz.Claude(), tab=tab)
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.addCleanup(self.server.quiz.model.stop)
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

    def start(self, node="light", count=3, level="medium", **more):
        status, got = self.post("quiz", dict({"node": node, "level": level, "count": count}, **more))
        self.assertEqual(status, 200, got)
        return got

    def answer(self, qid, at, answer=None):
        ask = {"quiz": qid, "at": at}
        ask.update({"skip": True} if answer is None else {"answer": answer})
        status, got = self.post("answer", ask)
        self.assertEqual(status, 200, got)
        return got

    def question(self, qid, at):
        status, got = self.post("next", {"quiz": qid, "at": at})
        self.assertEqual(status, 200, got)
        return got["question"]

    def go_through(self, got, answers="right"):
        """Answers the whole quiz -> its questions."""
        out, at = [got["question"]], 0
        while True:
            total = self.answer(got["quiz"], at, answers)["total"]
            at += 1
            if at >= total:
                return out
            out.append(self.question(got["quiz"], at))

    def until(self, what):
        end = time.monotonic() + 20
        while not what():
            self.assertLess(time.monotonic(), end, "it never happened")
            time.sleep(0.01)

    def marks(self, node):
        return quiz.Branch(quiz.load_map(self.server.path), node).marks

    def put(self, questions, path=None, **more):
        """Writes a results file."""
        data = dict({"format": "doc-to-map-quiz", "version": 1, "map": self.server.quiz.results.map,
                     "questions": questions}, **more)
        with open(path or self.server.quiz.results.home, "w", encoding="utf-8") as f:
            json.dump(data, f)

    def got(self, path=None):
        """The questions in a results file."""
        with open(path or self.server.quiz.results.home, encoding="utf-8") as f:
            return json.load(f)["questions"]

    def calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding="utf-8") as f:
            return [json.loads(line) for line in f]


class QuizHelperTest(QuizCase):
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
        ask = {"node": "light", "level": "low", "count": 3}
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
        ask = {"node": "light", "level": "low", "count": 3}
        for what, body in (("quiz", "{"), ("quiz", "[1]"), ("quiz", {}), ("quiz", dict(ask, node=3)),
                           ("quiz", dict(ask, more="x" * quiz.MAX_BODY)), ("quiz", dict(ask, level="most")),
                           ("quiz", dict(ask, level=None)), ("quiz", dict(ask, count=0)),
                           ("quiz", dict(ask, count=41)), ("quiz", dict(ask, count=True)),
                           ("quiz", dict(ask, count="3")), ("quiz", dict(ask, deeper=1)),
                           ("about", {}), ("place", {}), ("place", {"folder": 1}),
                           ("next", {"quiz": qid}), ("next", {"quiz": qid, "at": -1}), ("next", {"quiz": qid, "at": 1}),
                           ("answer", dict(good, at=3)), ("answer", dict(good, at=1)), ("answer", dict(good, at=-1)),
                           ("answer", dict(good, at=True)),
                           ("answer", dict(good, at="0")), ("answer", dict(good, quiz=None)),
                           ("answer", dict(good, answer="  ")), ("answer", dict(good, answer=None)),
                           ("answer", dict(good, answer="x" * (quiz.MAX_ANSWER + 1)))):
            with self.subTest(body=str(body)[:60]):
                self.assertEqual(self.post(what, body), (400, {"error": "bad"}))
        self.assertEqual(len(self.calls()), 1)
        self.assertEqual(self.post("answer", dict(good, answer="x" * quiz.MAX_ANSWER))[0], 200)

    def test_gone_and_empty(self):
        ask = {"level": "low", "count": 3}
        self.assertEqual(self.post("quiz", dict(ask, node="nothing")), (404, {"error": "gone"}))
        self.assertEqual(self.post("quiz", dict(ask, node="bare")), (422, {"error": "empty"}))
        self.assertEqual(self.post("about", {"node": "nothing"}), (404, {"error": "gone"}))
        self.assertEqual(self.post("next", {"quiz": "x", "at": 0}), (404, {"error": "gone"}))
        self.assertEqual(self.post("answer", {"quiz": "x", "at": 0, "answer": "a"}), (404, {"error": "gone"}))
        old, new = self.start()["quiz"], self.start()["quiz"]
        self.assertNotEqual(old, new)
        self.assertEqual(self.post("answer", {"quiz": old, "at": 0, "answer": "a"}), (404, {"error": "gone"}))

    def test_only_the_branch_is_sent(self):
        got = self.start()
        self.assertEqual(got, {"quiz": got["quiz"], "total": 3, "items": 2, "covered": 0, "level": "medium",
                               "question": {"node": "light", "question": "Question 1?", "kind": "new"}})
        self.answer(got["quiz"], 0, "my own words, right")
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
            self.assertIn("--no-session-persistence", args)
        self.assertIn("The question, on the item #light:\nQuestion 1?\n", second["stdin"])
        self.assertIn("Light becomes energy", second["stdin"])
        self.assertNotIn("Secret", second["stdin"])
        lines = self.out.getvalue().splitlines()
        self.assertRegex(lines[0], r"^3 questions: \d+\.\d s$")
        self.assertRegex(lines[1], r"^verdict: \d+\.\d s$")

    def test_two_tries_and_skip(self):
        qid = self.start()["quiz"]
        more = {"total": 3, "covered": 0, "items": 2, "again": False, "learned": False, "saved": True}
        self.assertEqual(self.answer(qid, 0, "half"), dict(EMPTY, result="hint", hint="A hint.", **more))
        got = self.answer(qid, 0, "half more")
        self.assertEqual((got["result"], got["hint"], got["fix"]), ("partly", "", "What to fix."))
        self.assertEqual((got["again"], got["total"], got["covered"]), (True, 4, 1))
        sent = self.calls()[-1]["stdin"]
        for part in ("Second and last try. The first answer:\nhalf\n", "The hint it got:\nA hint.\n",
                     "The person's answer:\nhalf more\n"):
            self.assertIn(part, sent)
        self.assertEqual(self.post("answer", {"quiz": qid, "at": 0, "answer": "right"}), (400, {"error": "bad"}))
        got = self.answer(qid, 1)
        self.assertEqual(got, dict(EMPTY, result="skipped", answer="A model answer.",
                                   remember="A sentence to remember.", total=4, covered=2,
                                   items=2, again=False, learned=False, saved=True))
        got = self.answer(qid, 2, "wrong")
        self.assertEqual((got["result"], got["verdict"], got["again"]), ("review", "The verdict.", False))

    def test_the_same_answer_gets_the_same_reply(self):
        qid = self.start()["quiz"]
        first = self.answer(qid, 0, "right")
        calls = len(self.calls())
        self.assertEqual(self.answer(qid, 0, " right "), first)
        second = self.answer(qid, 1)
        self.assertEqual(self.answer(qid, 1), second)
        self.assertEqual(len(self.calls()), calls + 1)
        self.assertEqual([q["times"] for q in self.got()], [1, 1])
        self.assertEqual(self.post("answer", {"quiz": qid, "at": 1, "answer": "right"}), (400, {"error": "bad"}))

    def test_a_hint_only_on_a_half_right_first_try(self):
        os.environ["FAKE_CLAUDE"] = "hint"
        qid = self.start()["quiz"]
        got = self.answer(qid, 0, "right")
        self.assertEqual((got["result"], got["hint"]), ("knew", ""))
        self.answer(qid, 1, "half")
        got = self.answer(qid, 1, "half")
        self.assertEqual((got["result"], got["hint"]), ("partly", ""))

    def test_a_follow_up_answered_right_is_learned(self):
        got = self.start(count=3)
        qid = got["quiz"]
        self.answer(qid, 0, "half")
        self.answer(qid, 0, "wrong")
        self.assertEqual(self.got()[0]["result"], "review")
        self.answer(qid, 1, "right")
        self.answer(qid, 2, "right")
        status, got = self.post("next", {"quiz": qid, "at": 3})
        self.assertEqual(got, {"question": {"node": "light", "question": "Missing part of question 1?",
                                            "kind": "again", "of": 0}, "total": 4})
        got = self.answer(qid, 3, "right")
        self.assertEqual((got["result"], got["learned"], got["again"], got["total"]), ("knew", True, False, 4))
        self.assertIn("this earlier question:\nQuestion 1?\n", self.calls()[-1]["stdin"])
        self.assertEqual([(q["question"], q["result"], q["times"]) for q in self.got()],
                         [("Question 1?", "learned", 1), ("Question 2?", "knew", 1), ("Question 3?", "knew", 1)])
        self.assertEqual(self.post("next", {"quiz": qid, "at": 4})[1], {"question": None, "total": 4})

    def test_a_follow_up_missed_gets_no_other_and_changes_nothing(self):
        qid = self.start(count=1)["quiz"]
        self.answer(qid, 0, "half")
        self.assertEqual(self.answer(qid, 0, "half")["total"], 2)
        before = self.got()
        self.assertEqual(self.answer(qid, 1, "half")["result"], "hint")
        got = self.answer(qid, 1, "half")
        self.assertEqual((got["result"], got["learned"], got["again"], got["total"]), ("partly", False, False, 2))
        self.assertIn(quiz.NO_AGAIN.strip(), self.calls()[-1]["stdin"])
        self.assertEqual(self.got(), before)

    def test_claude_errors_and_the_try_after_them(self):
        qid = self.start()["quiz"]
        half = {"quiz": qid, "at": 0, "answer": "half"}
        for mode, status, code in (("fail", 502, "model"), ("garbage", 502, "model"), ("login", 503, "login")):
            os.environ["FAKE_CLAUDE"] = mode
            with self.subTest(mode):
                self.assertEqual(self.post("answer", half), (status, {"error": code}))
                calls = len(self.calls())
                self.assertEqual(self.post("quiz", {"node": "light", "level": "low", "count": 3}),
                                 (status, {"error": code}))
                self.assertEqual(len(self.calls()), calls + 1, "the user waits for one failed call, not for two")
        os.environ["FAKE_CLAUDE"] = "slow"
        with mock.patch.object(quiz, "TIMEOUT", 0.5):
            start = time.monotonic()
            self.assertEqual(self.post("answer", half), (504, {"error": "timeout"}))
            self.assertLess(time.monotonic() - start, 15)
        self.assertEqual(self.server.quiz.model.children, set())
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
        def run(at, *more):
            self.out.seek(0)
            self.out.truncate()
            err = io.StringIO()
            with mock.patch.object(quiz.webbrowser, "open") as opened, contextlib.redirect_stderr(err), \
                    mock.patch.object(quiz.Server, "serve_forever", side_effect=KeyboardInterrupt):
                code = quiz.main([self.map, "--at", at, *more])
            return code, opened, err.getvalue()

        for at in ("water", "#water"):
            code, opened, _ = run(at)
            self.assertEqual(code, 0)
            address = opened.call_args.args[0]
            self.assertTrue(address.endswith(".map.html?quiz=medium#water"), address)
            self.assertIn(f"Quiz: {address}\n", self.out.getvalue())
        self.assertTrue(run("water", "--level", "high")[1].call_args.args[0].endswith("?quiz=high#water"))
        code, opened, err = run("water", "--level", "all")
        self.assertEqual((code, opened.called, err), (1, False, "--level must be low, medium or high, not all.\n"))
        code, opened, err = run("nothere")
        self.assertEqual(code, 1)
        opened.assert_not_called()
        self.assertIn("no item #nothere", err)
        # The address of a quiz to start gives the same page.
        path = f"/{self.server.token}/plants%20%C3%A0.map.html"
        self.assertEqual(self.http("GET", path + "?quiz=low")[::2], self.http("GET", path)[::2])

    def test_the_tab_text(self):
        key = "a" * 26
        self.assertEqual(quiz.tab_of("20001-" + key), (20001, key))
        for text in (None, "", key, "20001", "20001-short", f"80-{key}", f"70000-{key}", f"20001-{key}\n",
                     f"20001-{key}/", f" 20001-{key}"):
            with self.subTest(text):
                self.assertIsNone(quiz.tab_of(text))

    def with_tab(self):
        """A server that waits for the page open as a file -> the headers that page sends."""
        self.serve(self.map, tab=(free_port(), "k" * 26))
        self.assertEqual(self.api, "/" + "k" * 26 + "/api")
        return {"Origin": "null"}

    def test_the_open_tab_can_ask(self):
        head = self.with_tab()
        ask = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"}
        status, headers, _ = self.http("OPTIONS", f"{self.api}/hello", headers=dict(head, **ask))
        self.assertEqual((status, headers["Access-Control-Allow-Origin"], headers["Access-Control-Allow-Methods"],
                          headers["Access-Control-Allow-Headers"]), (204, "null", "POST", "Content-Type"))
        self.assertFalse(self.server.arrived.is_set(), "asking whether it may isn't being there")
        self.assertEqual(self.post("hello", {"version": 1}, headers=head), (200, {"here": True}))
        self.assertTrue(self.server.wait_for_tab())
        status, got = self.post("quiz", {"node": "light", "level": "low", "count": 3}, headers=head)
        self.assertEqual((status, got["total"]), (200, 3))
        # It can read the errors too.
        status, headers, text = self.http("POST", f"{self.api}/about", '{"node": "nothing"}',
                                          dict(head, **{"Content-Type": "application/json"}))
        self.assertEqual((status, text, headers["Access-Control-Allow-Origin"]), (404, '{"error": "gone"}', "null"))
        # The page served here still works.
        self.assertEqual(self.post("about", {"node": "light"})[0], 200)

    def test_only_the_open_tab_can_ask(self):
        ask, good = {"version": 1}, "k" * 26
        self.assertEqual(self.post("hello", ask, headers={"Origin": "null"}), (400, {"error": "bad"}), "without --tab")
        self.assertEqual(self.post("hello", ask), (400, {"error": "bad"}))
        self.assertEqual(self.http("OPTIONS", f"{self.api}/hello", headers={"Origin": "null"})[0], 400)
        self.with_tab()
        for name, origin, path, host in (
                ("a wrong key", "null", f"/{'x' * 26}/api/hello", None),
                ("another site", "http://evil.example", f"/{good}/api/hello", None),
                ("another host", "null", f"/{good}/api/hello", "evil.example")):
            for method in ("OPTIONS", "POST"):
                with self.subTest(name, method=method):
                    head = {"Origin": origin, "Content-Type": "application/json"}
                    if host:
                        head["Host"] = host
                    status, headers, _ = self.http(method, path, json.dumps(ask) if method == "POST" else None, head)
                    self.assertEqual(status, 400)
                    self.assertNotIn("Access-Control-Allow-Origin", headers)
        for body in ({}, {"version": 2}):  # a page from another version of the skill
            self.assertEqual(self.post("hello", body, headers={"Origin": "null"}), (400, {"error": "bad"}))
        self.assertFalse(self.server.arrived.is_set())

    def test_a_tab_that_comes_too_late(self):
        head = self.with_tab()
        with mock.patch.object(quiz, "TAB_WAIT", 0.01):
            self.assertFalse(self.server.wait_for_tab())
        self.assertEqual(self.post("hello", {"version": 1}, headers=head), (200, {"here": False}))
        self.assertFalse(self.server.arrived.is_set())

    def test_the_command_line_with_a_tab(self):
        def run(tab, arrives):
            """-> what it printed, and the address it opened (None: none)."""
            self.out.seek(0)
            self.out.truncate()

            def serving(server):
                if arrives:
                    server.hello()
                self.until(lambda: self.out.getvalue().count("\n") == 2)
                self.until(lambda: arrives or opened.called)

            with mock.patch.object(quiz.webbrowser, "open") as opened, mock.patch.object(quiz, "TAB_WAIT", 0.1), \
                    mock.patch.object(quiz.Server, "serve_forever", serving):
                self.assertEqual(quiz.main([self.map, "--at", "light", "--level", "low", "--tab", tab]), 0)
            return self.out.getvalue(), opened.call_args and opened.call_args.args[0]

        port, key = free_port(), "k" * 26
        out, opened = run(f"{port}-{key}", True)
        self.assertTrue(out.startswith("Quiz: in the tab where the map is open\n"), out)
        self.assertIsNone(opened)
        out, opened = run(f"{port}-{key}", False)
        self.assertEqual(opened, f"http://127.0.0.1:{port}/{key}/plants%20%C3%A0.map.html?quiz=low#light")
        self.assertIn(f"Quiz: {opened}\n", out)
        # Not a port and a key, or a port in use: a new tab, on another address.
        with socket.socket() as taken:
            taken.bind(("127.0.0.1", 0))
            taken.listen()
            for tab in ("nonsense", f"{taken.getsockname()[1]}-{key}"):
                with self.subTest(tab):
                    out, opened = run(tab, False)
                    self.assertNotIn(key, opened)
                    self.assertTrue(opened.endswith("?quiz=low#light"), opened)

    def test_it_stops_when_nobody_uses_it(self):
        server = quiz.Server(self.map, quiz.Claude())
        self.addCleanup(server.server_close)
        server.used -= quiz.IDLE + 1
        with self.assertRaises(quiz.Idle):
            server.serve_forever(0.01)
        self.server.used -= quiz.IDLE - 60
        self.http("GET", f"/{self.server.token}/x")
        self.assertLess(time.monotonic() - self.server.used, 60)  # a request counts as use

    def test_stop_ends_all_the_calls(self):
        os.environ["FAKE_CLAUDE"] = "slow"
        model, errors = quiz.Claude(), []

        def ask():
            try:
                model.ask("s", "p", quiz.questions_schema(1))
            except quiz.QuizError as e:
                errors.append(e.code)

        threads = [threading.Thread(target=ask) for _ in range(3)]
        for t in threads:
            t.start()
        self.until(lambda: len(model.children) == 3)
        model.stop()
        for t in threads:
            t.join(15)
        self.assertEqual((errors, model.children), (["model"] * 3, set()))
        ask()
        self.assertEqual(len(errors), 4, "none starts after it")

    def test_the_command_line_moves_the_results(self):
        other = os.path.join(self.tmp, "other")
        os.mkdir(other)
        self.put([saved(1, "light", "knew", 1)])

        def run(folder):
            err = io.StringIO()
            with contextlib.redirect_stderr(err), \
                    mock.patch.object(quiz.Server, "serve_forever", side_effect=KeyboardInterrupt):
                return quiz.main([self.map, "--no-open", "--results", folder]), err.getvalue()

        self.assertEqual(run(other), (0, ""))
        self.assertEqual(self.got(os.path.join(other, "plants à.quiz.json")), [saved(1, "light", "knew", 1)])
        code, err = run(os.path.join(self.tmp, "nowhere"))
        self.assertEqual(code, 1)
        self.assertIn("nowhere: it must be a folder that is there", err)
        self.assertEqual(run(""), (0, ""))
        self.assertEqual(self.got(), [saved(1, "light", "knew", 1)])


class ResultsTest(unittest.TestCase):
    """The results file alone."""

    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.home, self.other = os.path.join(self.tmp, "maps"), os.path.join(self.tmp, "other è")
        os.mkdir(self.home)
        os.mkdir(self.other)
        self.file, self.moved = (os.path.join(x, "a.quiz.json") for x in (self.home, self.other))
        self.err = io.StringIO()
        redirect = contextlib.redirect_stderr(self.err)
        redirect.__enter__()
        self.addCleanup(redirect.__exit__, None, None, None)
        self.results = self.new()

    def new(self, map_id="m1"):
        return quiz.Results(os.path.join(self.home, "a.map.html"), map_id)

    def q(self, k, result="knew", day=1):
        return saved(k, "x", result, day, "hash")

    def put(self, path, data):
        with open(path, "w", encoding="utf-8") as f:
            f.write(data if isinstance(data, str) else json.dumps(data))

    def file_of(self, *questions, map_id="m1", **more):
        more = more or {"questions": list(questions)}
        return dict({"format": "doc-to-map-quiz", "version": 1, "map": map_id}, **more)

    def load(self, path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)

    def files(self, folder=None):
        return sorted(os.listdir(folder or self.home))

    def test_the_name(self):
        for name, want in (("a.map.html", "a"), ("a.html", "a"), ("a.b.MAP.HTML", "a.b"), ("a", "a")):
            self.assertEqual(quiz.Results(os.path.join(self.home, name), "m").home,
                             os.path.join(self.home, want + ".quiz.json"))

    def test_saving_changes_only_one_question(self):
        self.assertEqual((self.results.questions(), self.files()), ([], []))
        self.assertTrue(self.results.save(self.q(1)))
        self.assertEqual(self.load(self.file), self.file_of(self.q(1)))
        # Another program adds one, and something that isn't a question.
        self.put(self.file, self.file_of(self.q(1), {"mine": 1}, self.q(2)))
        self.assertTrue(self.results.save(self.q(1, "review", 2)))
        self.assertEqual(self.load(self.file), self.file_of(self.q(1, "review", 2), {"mine": 1}, self.q(2)))
        self.assertEqual(self.results.questions(), [self.q(1, "review", 2), self.q(2)])
        self.assertEqual(self.files(), ["a.quiz.json"], "no temporary file is left")

    def test_a_file_that_is_not_ours_is_kept(self):
        for k, there in enumerate(("not json", "[]", self.file_of(self.q(9), map_id="m2"),
                                   dict(self.file_of(), version=2), self.file_of(movedTo="C:/x/y.txt"))):
            with self.subTest(there=str(there)[:40]):
                self.put(self.file, there)
                with open(self.file, "rb") as f:
                    before = f.read()
                self.assertEqual(self.results.questions(), [])
                self.assertTrue(self.results.save(self.q(1)))
                kept = os.path.join(self.home, f"a.quiz.old{k + 1 if k else ''}.json")
                with open(kept, "rb") as f:
                    self.assertEqual(f.read(), before)
                self.assertIn(kept, self.err.getvalue())
                self.assertEqual(self.load(self.file), self.file_of(self.q(1)))

    def test_a_failed_save_is_tried_again_with_the_next(self):
        with mock.patch.object(quiz.os, "replace", side_effect=PermissionError("no")):
            self.assertFalse(self.results.save(self.q(1)))
        self.assertEqual(self.files(), [])
        self.assertEqual(self.results.questions(), [self.q(1)], "this quiz still knows it")
        self.assertIn("Can't save the results", self.err.getvalue())
        self.assertTrue(self.results.save(self.q(2)))
        self.assertEqual(self.load(self.file), self.file_of(self.q(1), self.q(2)))

    def test_moving_there_and_back(self):
        self.results.save(self.q(1), self.q(2))
        self.assertEqual(self.results.place(f' "{self.other}" '), self.moved)
        self.assertEqual(self.load(self.file), self.file_of(movedTo=self.moved))
        self.assertEqual(self.load(self.moved), self.file_of(self.q(1), self.q(2)))
        later = self.new()  # the next time
        self.assertEqual((later.where(), later.questions()), (self.moved, [self.q(1), self.q(2)]))
        self.assertTrue(later.save(self.q(3)))
        self.assertEqual(self.load(self.moved)["questions"][2], self.q(3))
        third = os.path.join(self.tmp, "third")
        os.mkdir(third)
        self.assertEqual(later.place(third), os.path.join(third, "a.quiz.json"))
        self.assertEqual(self.files(self.other), [], "the old copy is gone")
        self.assertEqual(later.place(""), self.file)
        self.assertEqual(self.load(self.file), self.file_of(self.q(1), self.q(2), self.q(3)))
        self.assertEqual((self.files(), self.files(third)), (["a.quiz.json"], []))
        self.assertEqual(later.place(self.home), self.file, "the map's own folder is where it is already")

    def test_moving_without_results(self):
        self.assertEqual(self.results.place(self.other), self.moved)
        self.assertEqual(self.results.place(""), self.file)
        self.assertEqual((self.files(), self.files(self.other)), ([], []))

    def test_two_files_of_the_same_map_are_joined(self):
        self.put(self.moved, self.file_of(self.q(1, "review", 5), self.q(2, "review", 1), self.q(4)))
        self.results.save(self.q(1, "knew", 2), self.q(2, "knew", 2), self.q(3))
        self.results.place(self.other)
        self.assertEqual(self.load(self.moved)["questions"],
                         [self.q(1, "review", 5), self.q(2, "knew", 2), self.q(4), self.q(3)])

    def test_a_folder_that_cannot_be_used(self):
        self.results.save(self.q(1))
        before = self.load(self.file)
        for folder in ("other", "./x", os.path.join(self.tmp, "nowhere"), self.file, "\0"):
            with self.subTest(folder=folder), self.assertRaises(quiz.QuizError) as e:
                self.results.place(folder)
            self.assertEqual(e.exception.code, "folder")
        with mock.patch("builtins.open", side_effect=PermissionError("no")), self.assertRaises(quiz.QuizError):
            self.results.place(self.other)
        elsewhere = os.path.join(self.tmp, "b.quiz.json")
        for there in (self.file_of(self.q(9), map_id="m2"), self.file_of(movedTo=elsewhere)):
            self.put(self.moved, there)
            with self.assertRaises(quiz.QuizError):
                self.results.place(self.other)
            self.assertEqual(self.load(self.moved), there)
        self.assertEqual(self.load(self.file), before)
        self.assertEqual(self.results.where(), self.file)

    def test_the_folder_is_not_there_any_more(self):
        self.results.save(self.q(1))
        self.results.place(self.other)
        away = self.other + " away"
        os.rename(self.other, away)
        later = self.new()
        self.assertEqual((later.questions(), later.where()), ([], self.moved))
        self.assertFalse(later.save(self.q(2)))
        self.assertEqual((self.files(), self.load(self.file)), (["a.quiz.json"], self.file_of(movedTo=self.moved)))
        self.assertFalse(os.path.exists(self.other))
        with self.assertRaises(quiz.QuizError):
            self.new().forget()
        # It's back: what's in it and what couldn't be saved are both there.
        os.rename(away, self.other)
        self.assertTrue(later.save())
        self.assertEqual(self.load(self.moved)["questions"], [self.q(1), self.q(2)])

    def test_the_map_folder_cannot_be_written(self):
        write = quiz.Results.write

        def only_elsewhere(results, path, **what):
            if path == self.file:
                raise PermissionError("no")
            write(results, path, **what)

        with mock.patch.object(quiz.Results, "write", only_elsewhere):
            self.assertFalse(self.results.save(self.q(1)))
            self.assertEqual(self.results.place(self.other), self.moved)
            self.assertTrue(self.results.save(self.q(2)))
        self.assertEqual(self.load(self.moved)["questions"], [self.q(1), self.q(2)])
        self.assertIn("start it with --results", self.err.getvalue())

    def test_forgetting(self):
        self.results.forget()
        self.results.save(self.q(1))
        self.results.forget()
        self.assertEqual((self.files(), self.results.questions()), ([], []))
        self.results.save(self.q(1))
        self.results.place(self.other)
        self.results.forget()
        self.assertEqual((self.files(self.other), self.results.questions()), ([], []))
        self.assertEqual(self.results.where(), self.moved, "the place stays")
        self.put(self.moved, self.file_of(self.q(9), map_id="m2"))
        self.results.forget()
        self.assertEqual(self.files(self.other), ["a.quiz.json"], "another map's file stays")


class SavedQuizTest(QuizCase):
    """What the saved questions change in the next quiz, through the requests."""

    def test_nothing_of_the_answers_is_saved(self):
        qid = self.start()["quiz"]
        self.answer(qid, 0, "half of my secret words")
        self.answer(qid, 0, "wrong secret words")
        self.assertRegex(self.got()[0]["id"], r"^\w{8,}$")
        self.assertRegex(self.got()[0]["date"], STAMP)
        self.assertEqual(self.got(), [dict(self.got()[0], node="light", of=self.marks("light")["light"],
                                           question="Question 1?", result="review", times=1)])
        self.assertEqual(len(self.got()[0]), 7)
        with open(self.results, encoding="utf-8") as f:
            text = f.read()
        for part in ("secret words", "A hint", "Missing part", "A model answer"):
            self.assertNotIn(part, text)
        with open(self.map, "rb") as f:
            self.assertEqual(f.read(), self.before, "the map is never written")

    def test_about(self):
        self.assertEqual(self.post("about", {"node": "light"}),
                         (200, {"missed": 0, "known": 0, "all": 0, "file": self.results}))
        of = self.marks("root")
        self.put([saved(1, "light", "review", 1, of["light"]), saved(2, "water", "learned", 1, of["water"]),
                  saved(3, "water", "skipped", 1, "changed"), saved(4, "calvin", "partly", 1, of["calvin"]),
                  saved(5, "deleted", "knew", 1, "x")])
        self.assertEqual(self.post("about", {"node": "light"})[1],
                         {"missed": 1, "known": 1, "all": 5, "file": self.results})
        self.assertEqual(self.post("about", {"node": "root"})[1]["missed"], 2)

    def test_forget_and_place(self):
        other = os.path.join(self.tmp, "other")
        os.mkdir(other)
        qid = self.start()["quiz"]
        self.answer(qid, 0, "right")
        there = os.path.join(other, "plants à.quiz.json")
        self.assertEqual(self.post("place", {"folder": other}), (200, {"file": there}))
        self.assertEqual(self.post("place", {"folder": "other"}), (422, {"error": "folder"}))
        self.answer(qid, 1, "right")
        self.assertEqual(len(self.got(there)), 2, "the quiz goes on in the new place")
        self.assertEqual(self.post("about", {"node": "light"})[1]["file"], there)
        self.assertEqual(self.post("forget", {}), (200, {"all": 0}))
        self.assertFalse(os.path.exists(there))
        self.assertEqual(self.post("place", {"folder": ""}), (200, {"file": self.results}))

    def test_results_that_cannot_be_saved(self):
        qid = self.start()["quiz"]
        with mock.patch.object(quiz.Results, "write", side_effect=OSError("no")):
            got = self.answer(qid, 0, "right")
        self.assertEqual((got["result"], got["saved"]), ("knew", False))
        self.assertTrue(self.answer(qid, 1, "right")["saved"])
        self.assertEqual(len(self.got()), 2)

    def test_the_next_quiz_starts_from_the_missed_ones(self):
        qid = self.start(count=2)["quiz"]
        self.answer(qid, 0, "wrong")
        self.answer(qid, 1, "right")
        got = self.start(count=2)
        self.assertEqual(got["question"], {"node": "light", "question": "Question 1?", "kind": "missed"})
        self.assertEqual(got["covered"], 2)
        self.go_through(got)
        first = self.got()[0]
        self.assertEqual((first["question"], first["result"], first["times"]), ("Question 1?", "knew", 2))
        self.assertEqual(self.post("about", {"node": "light"})[1]["missed"], 0)


class ManyItemsTest(QuizCase):
    """Bigger branches, with a model in this process."""

    def big(self, n, text="Text"):
        path = os.path.join(self.tmp, "big.map.html")
        make_map(path, big_outline(n, text))
        self.stub = Stub()
        self.addCleanup(self.stub.gate.set)
        self.serve(path, self.stub)

    def test_groups_are_written_ahead(self):
        self.big(29)
        got = self.start("top", 20)
        qid = got["quiz"]
        self.assertEqual((got["total"], got["items"], self.stub.groups()), (20, 30, [5]))
        self.stub.gate.clear()
        self.answer(qid, 0, "a")
        self.until(lambda: self.stub.groups() == [5, 10])
        # The four that are written can be answered while the others are on their way.
        for at in range(1, 5):
            self.assertEqual(self.question(qid, at)["question"], f"New {at + 1}?")
            self.answer(qid, at, "a")
        self.assertGreater(self.stub.most, 1)
        self.assertEqual(self.stub.groups(), [5, 10], "one group at a time")
        waiting = []
        t = threading.Thread(target=lambda: waiting.append(self.question(qid, 5)))
        t.start()
        time.sleep(0.2)
        self.assertEqual(waiting, [])
        self.stub.gate.set()
        t.join(20)
        self.assertEqual(waiting[0]["question"], "New 6?")
        for at in range(5, 20):
            self.assertEqual(self.question(qid, at)["question"], f"New {at + 1}?")
            last = self.answer(qid, at, "a")
        self.assertEqual((last["total"], last["covered"], self.stub.groups()), (20, 20, [5, 10, 5]))

    def test_stopping_early_writes_no_more(self):
        self.big(29)
        self.start("top", 27, "high")
        time.sleep(0.2)
        self.assertEqual(self.stub.groups(), [5])

    def test_a_failed_group_is_tried_again_when_needed(self):
        self.big(29)
        qid = self.start("top", 15)["quiz"]
        self.stub.fail = 1
        self.answer(qid, 0, "a")
        self.until(lambda: self.stub.fail == 0)
        for at in range(1, 5):
            self.answer(qid, at, "a")
        self.assertEqual(self.stub.groups(), [5, 10], "not before it's needed")
        self.assertEqual(self.question(qid, 5)["question"], "New 6?")
        self.assertEqual(self.stub.groups(), [5, 10, 10])

    def test_a_group_that_fails_twice_is_an_error(self):
        self.big(29)
        qid = self.start("top", 15)["quiz"]
        self.stub.fail = 2
        for at in range(5):
            self.answer(qid, at, "a")
        self.assertEqual(self.post("next", {"quiz": qid, "at": 5}), (502, {"error": "model"}))
        self.assertEqual(self.stub.groups(), [5, 10, 10])
        self.assertEqual(self.question(qid, 5)["question"], "New 6?", "Try again works")

    def test_which_items_are_asked_about(self):
        def told(prompt):
            return quiz.re.findall(r"#(\w+)", prompt.split("\nWrite ")[1].split("\nAlready")[0])

        self.big(29)
        even = ["top"] + [f"i{i}" for i in range(0, 29, 2)]
        for level, count, want in (("low", 7, 21), ("medium", 15, 30)):
            self.stub.calls.clear()
            self.start("top", count, level)
            prompt = self.stub.calls[0][1]
            self.assertIn("- 5, each on a different item: choose the most important", prompt)
            self.assertEqual(len(told(prompt)), want)
            self.assertEqual(told(prompt)[:16], even, "the shallow ones first")
        self.stub.calls.clear()
        got = self.start("top", 27, "high")
        prompt = self.stub.calls[0][1]
        self.assertIn("- one on each of these items, in this order: #top, #i0, #i1, #i2, #i3\n", prompt)
        nodes = [q["node"] for q in self.go_through(got, "a")]
        self.assertEqual(nodes, ["top"] + [f"i{i}" for i in range(26)], "in the map's order")
        last = [p for n, p in self.stub.calls if n != "verdict"][-1]
        self.assertIn("Already asked, don't ask the same thing again:\n- New", last)

    def test_deeper_asks_only_what_was_not_asked(self):
        self.big(9)
        first = {q["node"] for q in self.go_through(self.start("top", 4, "low"), "a")}
        got = self.start("top", 9, "high", deeper=True)
        self.assertEqual((got["total"], got["covered"], got["items"]), (6, 4, 10))
        asked = self.go_through(got, "a")
        self.assertEqual({q["kind"] for q in asked}, {"new"})
        self.assertEqual(len(first | {q["node"] for q in asked}), 10)
        self.assertEqual(self.post("quiz", {"node": "top", "level": "high", "count": 3, "deeper": True}),
                         (422, {"error": "empty"}))

    def test_the_mix_of_saved_and_new(self):
        self.big(29)
        of = self.marks("top")
        self.put([saved(k, f"i{k}", result, day, of[f"i{k}"]) for k, (result, day) in enumerate((
            ("partly", 1), ("skipped", 9), ("review", 3), ("knew", 1), ("knew", 2), ("learned", 8), ("partly", 2)))]
            + [saved(20, "i20", "review", 1, "changed"), saved(21, "deleted", "review", 1, "x")])
        self.stub.gate.clear()
        got = self.start("top", 10)  # it starts before anything new is written
        self.assertEqual((got["question"]["question"], got["covered"]), ("Saved 2?", 7))
        self.stub.gate.set()
        asked = self.go_through(got, "a")
        self.assertEqual([q["question"] for q in asked if q["kind"] == "missed"],
                         ["Saved 2?", "Saved 1?", "Saved 0?", "Saved 6?"])
        self.assertEqual([q["question"] for q in asked if q["kind"] == "known"], ["Saved 5?", "Saved 3?"])
        self.assertEqual([q["kind"] == "new" for q in asked],
                         [False, False, True, False, True, False, False, True, False, True])
        new = [q["node"] for q in asked if q["kind"] == "new"]
        self.assertFalse(set(new) & {f"i{k}" for k in range(7)})

    def test_more_saved_ones_when_little_is_new(self):
        self.big(3)
        of = self.marks("top")
        ids = ["top", "i0", "i1"]
        self.put([saved(k, ids[k % 3], "review" if k < 5 else "knew", 1 + k, of[ids[k % 3]]) for k in range(8)])
        kinds = [q["kind"] for q in self.go_through(self.start("top", 6), "a")]
        self.assertEqual([kinds.count(k) for k in ("missed", "known", "new")], [4, 1, 1])
        self.put([saved(0, "top", "review", 1, of["top"]), saved(1, "i0", "knew", 1, of["i0"])])
        self.stub.calls.clear()
        got = self.start("top", 10)
        asked = self.go_through(got, "a")
        self.assertEqual([[q["kind"] for q in asked].count(k) for k in ("missed", "known", "new")], [1, 1, 8])
        prompt = next(p for n, p in self.stub.calls if n != "verdict")
        self.assertIn("- one on each of these items, in this order: #i2, #i1\n- 3 on points", prompt)
        self.assertIn("- Saved 0?", prompt)
        self.assertEqual({q["node"] for q in asked}, {"top", "i0", "i1", "i2"})

    def test_repeats_and_wrong_items(self):
        self.big(9)
        replies = [[("i0", "One?"), ("nothing", "Two?"), ("#i2", "one ?"), ("i3", " "), ("i4", "Three?")],
                   [("i5", "TWO?"), ("i6", "Four?")]]
        self.stub.write = lambda prompt, n: {"questions": [
            {"node": a, "question": b} for a, b in (replies.pop(0) if replies else [("i7", "Four?")])]}
        got = self.start("top", 5)
        asked = self.go_through(got, "a")
        self.assertEqual([q["question"] for q in asked], ["One?", "Two?", "Three?", "Four?"])
        self.assertEqual(asked[1]["node"], "top", "one of those it was given")
        # Only repeats came, twice: the quiz ended with what was there.
        self.assertEqual(self.stub.groups()[2:], [1, 1])

    def test_a_follow_up_comes_four_places_later(self):
        self.big(29)
        self.stub.judge = lambda prompt: dict(
            EMPTY, result="partly", hint="Hint." if "First try" in prompt else "",
            again="The rest?" if quiz.AGAIN in prompt else "")
        qid = self.start("top", 12)["quiz"]
        for at in (0, 1):
            self.answer(qid, at, "a")
            self.assertEqual(self.answer(qid, at, "b")["total"], 13 + at)
        for at in (2, 3):
            self.assertEqual(self.question(qid, at)["kind"], "new")
            self.answer(qid, at)
        for at in (4, 5):
            self.assertEqual(self.question(qid, at), {"node": self.question(qid, at - 4)["node"],
                                                      "question": "The rest?", "kind": "again", "of": at - 4})
            self.answer(qid, at)
        self.assertEqual(self.question(qid, 6)["kind"], "new")

    def test_the_same_answer_twice_at_once_is_one_call(self):
        self.big(5)
        judging, go = threading.Event(), threading.Event()

        def judge(prompt):
            judging.set()
            go.wait(20)
            return dict(EMPTY, result="partly", hint="Hint.", again="")

        self.stub.judge = judge
        qid = self.start("top", 3)["quiz"]
        got = []
        threads = [threading.Thread(target=lambda: got.append(self.answer(qid, 0, "a"))) for _ in range(2)]
        threads[0].start()
        judging.wait(20)
        threads[1].start()
        time.sleep(0.2)
        go.set()
        for t in threads:
            t.join(20)
        self.assertEqual([g["result"] for g in got], ["hint", "hint"], "the second isn't a second try")
        self.assertEqual([n for n, _ in self.stub.calls].count("verdict"), 1)

    def test_a_big_branch_is_sent_in_part(self):
        self.big(60, "Words " * 220)
        got = self.start("i10", 3)
        self.assertEqual(got["items"], 2)
        self.assertIn("The branch:", self.stub.calls[-1][1])
        self.stub.calls.clear()
        got = self.start("top", 30, "high")
        prompt = self.stub.calls[0][1]
        self.assertIn(quiz.PART.split("\n")[0], prompt)
        for i in range(4):
            self.assertIn(f"{{#i{i}}} :: Words", prompt)
        self.assertNotIn("{#i4}", prompt)
        qid = got["quiz"]
        self.answer(qid, 0, "a")
        self.answer(qid, 1, "a")
        self.answer(qid, 2, "a")  # on i1, below i0
        prompt = [p for n, p in self.stub.calls if n == "verdict"][2]
        self.assertIn("The question, on the item #i1:", prompt)
        self.assertIn("- Top {#top}\n", prompt, "only the name")
        self.assertIn("{#i0} :: Words", prompt)
        self.assertIn("{#i1} :: Words", prompt)
        self.assertNotIn("{#i2}", prompt)

    def test_linked_items_go_to_the_judge(self):
        with mock.patch.object(quiz, "WHOLE", 10):
            self.serve(self.map)
            branch = quiz.Branch(self.data, "light")
            self.assertIn("-> #water relates :: splits", branch.around("light"))
            self.assertNotIn("Secret", branch.around("light"))
            branch = quiz.Branch(self.data, "root")
            text = branch.around("calvin")
            self.assertIn("Light becomes energy", text)
            self.assertNotIn("Split for electrons", text)
            self.assertNotIn("SecretNote", text)

    def test_a_new_quiz_ends_the_writing_of_the_old_one(self):
        self.big(29)
        old = self.server.quiz
        qid = self.start("top", 20)["quiz"]
        run = old.now
        self.start("top", 3)
        self.assertTrue(run.over)
        self.assertEqual(self.post("next", {"quiz": qid, "at": 0}), (404, {"error": "gone"}))


if __name__ == "__main__":
    unittest.main()
