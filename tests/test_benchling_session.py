"""Synthetic tests for tools/benchling_session.py; no browser, network or login."""
import contextlib
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import benchling_session as bs  # noqa: E402

GOOD = "https://demo-lab.benchling.com/demo-lab/f/lib_x-notebook/"

# Fake playwright-cli: logs argv and cwd, replies from FAKE_REPLY (JSON).
FAKE_CLI = """#!/usr/bin/env python3
import json, os, sys
log = os.environ["FAKE_LOG"]
with open(log, "a") as f:
    f.write(json.dumps({"argv": sys.argv[1:], "cwd": os.getcwd()}) + "\\n")
reply = json.loads(os.environ.get("FAKE_REPLY", "{}"))
sys.stdout.write(reply.get("stdout", ""))
sys.stderr.write(reply.get("stderr", ""))
if reply.get("hang"):
    import time; time.sleep(30)
sys.exit(reply.get("rc", 0))
"""


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(os.path.realpath(tmp.name))
        self.repo = self.tmp / "repo"
        (self.repo / ".git").mkdir(parents=True)
        self.workspace = self.repo / "workspaces" / "alice"
        self.workspace.mkdir(parents=True)
        self.profiles = self.tmp / "profiles"
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.log = self.tmp / "calls.jsonl"
        env = {"PATH": str(self.bin) + os.pathsep + os.environ["PATH"],
               bs.PROFILE_ROOT_ENV: str(self.profiles), "FAKE_LOG": str(self.log)}
        patcher = mock.patch.dict(os.environ, env)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.install_cli()

    def install_cli(self):
        cli = self.bin / bs.CLI_NAME
        cli.write_text(FAKE_CLI)
        cli.chmod(0o755)

    def reply(self, **kwargs):
        os.environ["FAKE_REPLY"] = json.dumps(kwargs)

    def calls(self):
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def run_main(self, *argv, sleep=lambda _seconds: None):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = bs.main(list(argv), sleep)
            except SystemExit as exit_:
                code = exit_.code
        return code, out.getvalue(), err.getvalue()

    def ws(self, *argv):
        return list(argv) + ["--workspace", str(self.workspace)]


class ValidateUrlTest(unittest.TestCase):
    def test_accepts_benchling_hosts(self):
        for url in (GOOD, "https://benchling.com/", "HTTPS://A.B.Benchling.com:443/x?y=1#z",
                    "https://benchling.com"):
            self.assertEqual(bs.validate_url(url), url)

    def test_rejects_bad_urls(self):
        bad = [
            "", None, "x" * 3000,
            "--headed", "-s=other", "--profile=/tmp/x",  # leading options
            "http://demo-lab.benchling.com/", "ftp://x.benchling.com/", "demo-lab.benchling.com",
            "https://evilbenchling.com/", "https://benchling.com.evil.com/",
            "https://benchling.com./", "https://a..benchling.com/", "https://.benchling.com/",
            "https://-a.benchling.com/", "https://x.benchling.com@evil.com/",
            "https://evil.com@x.benchling.com/", "https://evil.com\\@x.benchling.com/",
            "https://x.benchling.com:8443/", "https://x.benchling.com:/",
            "https://x.benchling.com:abc/", "https://x.benchling.com:99999999/",
            "https://[::1]/", "https://[x.benchling.com/", "https://x.benchling.com/a b",
            "https://x.benchling.com/\n", "https://x.benchling.com/é",
            "https://", "https:///x.benchling.com", "https://localhost/",
        ]
        for url in bad:
            with self.subTest(url=url), self.assertRaises(bs.SessionError) as ctx:
                bs.validate_url(url)
            self.assertEqual(ctx.exception.code, bs.EXIT_BAD_INPUT)


class RecordIdTest(unittest.TestCase):
    def test_record_id(self):
        base = "https://x.benchling.com/x/f/lib_a-b/"
        self.assertEqual(bs.record_id(base + "etr_AbC123xY-my-entry/edit"), "etr_AbC123xY")
        self.assertEqual(bs.record_id(base + "prt_Zz9/edit"), "prt_Zz9")
        self.assertEqual(bs.record_id(base + "seq_Q1-plasmid"), "seq_Q1")
        self.assertEqual(bs.record_id(base + "etr_A/etr_A"), "etr_A")
        for path in ("", "authors", "etr_", "xetr_A", "prtc_A", "lib_etr_A"):
            self.assertIsNone(bs.record_id(base + path), path)
        with self.assertRaises(bs.SessionError):
            bs.record_id(base + "etr_A/seq_B")

    def test_origin_of(self):
        self.assertEqual(bs.origin_of("https://X.Benchling.com:443/a"), "https://x.benchling.com")


class NamingTest(Base):
    def test_session_name_stable_unique_and_symlink_safe(self):
        other = self.repo / "workspaces" / "bob"
        other.mkdir()
        link = self.tmp / "link"
        link.symlink_to(self.workspace)
        name = bs.session_name(self.workspace)
        self.assertRegex(name, r"^benchling-[0-9a-f]{12}$")
        self.assertEqual(name, bs.session_name(self.workspace))
        self.assertEqual(name, bs.session_name(link))
        self.assertNotEqual(name, bs.session_name(other))
        self.assertEqual(bs.profile_dir(self.workspace), self.profiles / name)

    def test_default_profile_root_is_home_based(self):
        with mock.patch.dict(os.environ, {"HOME": "/home/x"}):
            os.environ.pop(bs.PROFILE_ROOT_ENV)
            self.assertEqual(bs.profile_root(), Path("/home/x/.playwright-profiles"))

    def test_workspace_path(self):
        self.assertEqual(bs.workspace_path(str(self.workspace)), self.workspace)
        with self.assertRaises(bs.SessionError):
            bs.workspace_path(str(self.tmp / "missing"))
        cwd = os.getcwd()
        self.addCleanup(os.chdir, cwd)
        os.chdir(self.workspace)
        self.assertEqual(bs.workspace_path(None), self.workspace)


class ProfileTest(Base):
    def mode(self, path):
        return stat.S_IMODE(path.lstat().st_mode)

    def test_creates_private_dirs(self):
        old = os.umask(0o000)
        self.addCleanup(os.umask, old)
        profile = bs.prepare_profile(self.workspace)
        self.assertEqual(self.mode(profile), 0o700)
        self.assertEqual(self.mode(self.profiles), 0o700)

    def test_tightens_loose_permissions_and_is_idempotent(self):
        profile = bs.prepare_profile(self.workspace)
        profile.chmod(0o755)
        self.assertEqual(bs.prepare_profile(self.workspace), profile)
        self.assertEqual(self.mode(profile), 0o700)

    def test_rejects_symlink_and_file(self):
        profile = bs.profile_dir(self.workspace)
        self.profiles.mkdir()
        target = self.tmp / "elsewhere"
        target.mkdir()
        profile.symlink_to(target)
        with self.assertRaises(bs.SessionError):
            bs.prepare_profile(self.workspace)
        profile.unlink()
        profile.write_text("x")
        with self.assertRaises(bs.SessionError):
            bs.prepare_profile(self.workspace)

    def test_rejects_other_owner(self):
        with mock.patch.object(bs.os, "getuid", return_value=os.getuid() + 1):
            with self.assertRaises(bs.SessionError):
                bs.prepare_profile(self.workspace)

    def test_rejects_profile_root_inside_workspace_or_repo(self):
        for root in (self.workspace / "p", self.repo / "p", self.repo):
            with mock.patch.dict(os.environ, {bs.PROFILE_ROOT_ENV: str(root)}):
                with self.assertRaises(bs.SessionError, msg=str(root)):
                    bs.prepare_profile(self.workspace)
        self.assertFalse((self.workspace / "p").exists())

    def test_workspace_outside_any_repo_is_allowed(self):
        plain = self.tmp / "plain"
        plain.mkdir()
        self.assertTrue(bs.prepare_profile(plain).is_dir())


class CommandTest(Base):
    def test_info_creates_nothing(self):
        code, out, _ = self.run_main("info", "--workspace", str(self.workspace))
        self.assertEqual(code, 0)
        data = json.loads(out)
        self.assertEqual(data["session"], bs.session_name(self.workspace))
        self.assertEqual(data["profile"], str(self.profiles / data["session"]))
        self.assertFalse(self.profiles.exists())
        self.assertEqual(self.calls(), [])

    def test_open_headless_runs_in_workspace_with_profile(self):
        code, out, _ = self.run_main("open", *self.ws(GOOD))
        self.assertEqual(code, 0)
        self.assertIn("headless", out)
        name = bs.session_name(self.workspace)
        (call,) = self.calls()
        self.assertEqual(call["cwd"], str(self.workspace))
        self.assertEqual(call["argv"], ["-s=" + name, "open", GOOD,
                                        "--profile=" + str(self.profiles / name)])

    def test_open_headed_for_human_sign_in(self):
        code, out, _ = self.run_main("open", GOOD, "--headed", "--workspace", str(self.workspace))
        self.assertEqual(code, 0)
        self.assertIn("headed", out)
        self.assertEqual(self.calls()[0]["argv"][-2:], ["--headed", "--idle-timeout=0"])

    def test_open_rejects_bad_url_before_touching_anything(self):
        for url in ("-s=x", "http://x.benchling.com/", "https://evil.com/"):
            code, _, err = self.run_main("open", *self.ws(url))
            self.assertEqual(code, bs.EXIT_BAD_INPUT, url)
            self.assertIn("error:", err)
        self.assertEqual(self.calls(), [])
        self.assertFalse(self.profiles.exists())

    def test_open_failure_reports_cli_error(self):
        self.reply(rc=1, stderr="SECRET profile in use\n")
        code, _, err = self.run_main("open", *self.ws(GOOD))
        self.assertEqual(code, bs.EXIT_CLI_FAILED)
        self.assertIn("open failed (exit 1)", err)
        self.assertNotIn("SECRET", err)

    def test_open_with_unsafe_profile_root_fails(self):
        with mock.patch.dict(os.environ, {bs.PROFILE_ROOT_ENV: str(self.repo / "p")}):
            code, _, err = self.run_main("open", *self.ws(GOOD))
        self.assertEqual(code, bs.EXIT_BAD_INPUT)
        self.assertIn("inside", err)
        self.assertEqual(self.calls(), [])

    def test_missing_workspace(self):
        code, _, err = self.run_main("info", "--workspace", str(self.tmp / "nope"))
        self.assertEqual(code, bs.EXIT_BAD_INPUT)
        self.assertIn("not a directory", err)

    def test_missing_cli(self):
        (self.bin / bs.CLI_NAME).unlink()
        with mock.patch.dict(os.environ, {"PATH": str(self.bin)}):
            code, _, err = self.run_main("close", *self.ws())
        self.assertEqual(code, bs.EXIT_NO_CLI)
        self.assertIn(bs.INSTALL_HINT, err)

    def test_cli_timeout(self):
        self.reply(hang=True)
        with mock.patch.object(bs, "CLI_TIMEOUT_SECONDS", 0.5):
            code, _, err = self.run_main("close", *self.ws())
        self.assertEqual(code, bs.EXIT_CLI_FAILED)
        self.assertIn("timed out", err)

    def test_close_settles_then_closes(self):
        waits = []
        code, out, _ = self.run_main("close", "--settle", "45", *self.ws(), sleep=waits.append)
        self.assertEqual(code, 0)
        self.assertEqual(waits, [45.0])
        self.assertIn(bs.session_name(self.workspace), out)
        self.assertEqual(self.calls()[0]["argv"], ["-s=" + bs.session_name(self.workspace), "close"])

    def test_close_rejects_bad_settle_and_reports_failure(self):
        for value in ("-1", "121", "nan"):
            code, _, _ = self.run_main("close", "--settle=" + value, *self.ws())
            self.assertEqual(code, bs.EXIT_BAD_INPUT, value)
        self.assertEqual(self.calls(), [])
        self.reply(rc=1)
        code, _, err = self.run_main("close", *self.ws())
        self.assertEqual(code, bs.EXIT_CLI_FAILED)
        self.assertIn("close failed (exit 1)", err)

    def test_usage_errors(self):
        for argv in ([], ["bogus"], ["open"]):
            code, _, _ = self.run_main(*argv)
            self.assertEqual(code, 2, argv)


ENTRY = "https://demo-lab.benchling.com/demo-lab/f/lib_x-nb/etr_AbC123xY-title/edit"
PROJECT = "https://demo-lab.benchling.com/demo-lab/f/lib_x-notebook/"
JSON_OK = {"status": 200, "kind": "json", "id": "etr_AbC123xY"}


def report(url=ENTRY, status=200, password=0, record=JSON_OK):
    return {"url": url, "status": status, "password": password, "record": record}


class JudgeTest(unittest.TestCase):
    def judge(self, requested=ENTRY, **kwargs):
        return bs.judge(requested, report(**kwargs))

    def test_confirmed_only_with_exact_record_id(self):
        code, message = self.judge()
        self.assertEqual((code, message), (0, "access confirmed for record etr_AbC123xY"))
        self.assertEqual(self.judge(url=ENTRY + "?q=1#h")[0], 0)

    def test_denied(self):
        cases = {
            "off Benchling": dict(url="https://idp.example.org/sso"),
            "other tenant": dict(url=ENTRY.replace("demo-lab", "other")),
            "public landing": dict(url="https://benchling.com/"),
            "404": dict(status=404),
            "403": dict(status=403),
            "no status": dict(status=0),
            "sign-in path": dict(url="https://demo-lab.benchling.com/signin"),
            "password field": dict(password=1),
            "different record": dict(url=ENTRY.replace("etr_AbC123xY", "etr_Other")),
            "record 401": dict(record={"status": 401, "kind": "other", "id": None}),
            "record 403": dict(record={"status": 403, "kind": "other", "id": None}),
            "record redirect": dict(record={"status": 0, "kind": "redirect", "id": None}),
            "record html 200": dict(record={"status": 200, "kind": "other", "id": None}),
            "id mismatch": dict(record={"status": 200, "kind": "json", "id": "etr_Other"}),
            "id missing": dict(record={"status": 200, "kind": "json", "id": None}),
        }
        for name, kwargs in cases.items():
            self.assertEqual(self.judge(**kwargs)[0], bs.EXIT_DENIED, name)

    def test_unverified(self):
        code, message = self.judge(PROJECT, url=PROJECT, record=None)
        self.assertEqual(code, bs.EXIT_UNVERIFIED)
        self.assertIn("navigation only", message)
        self.assertEqual(self.judge(record=None)[0], bs.EXIT_UNVERIFIED)
        for record in ({"status": 404, "kind": "other", "id": None},
                       {"status": 500, "kind": "other", "id": None},
                       {"status": 0, "kind": "other", "id": None}):
            self.assertEqual(self.judge(record=record)[0], bs.EXIT_UNVERIFIED, record)

    def test_messages_never_contain_urls(self):
        for kwargs in (dict(url="https://idp.example.org/sso?SAMLRequest=SECRET"),
                       dict(url=ENTRY + "?token=SECRET", status=404)):
            self.assertNotIn("SECRET", self.judge(**kwargs)[1])
            self.assertNotIn("http", self.judge(**kwargs)[1])


class ParseReportTest(unittest.TestCase):
    def test_valid_and_invalid(self):
        good = report()
        self.assertEqual(bs.parse_report(json.dumps(good)), good)
        self.assertEqual(bs.parse_report(json.dumps(report(record=None)))["record"], None)
        bad = ["", "not json", "[]", "{}", "null", json.dumps(report(url=1)),
               json.dumps(report(status="200")), json.dumps(report(password="0")),
               json.dumps(report(record={"status": 200})),
               json.dumps(report(record={"status": "x", "kind": "json", "id": None})),
               json.dumps(report(record={"status": 200, "kind": "json", "id": 5}))]
        for stdout in bad:
            with self.subTest(stdout=stdout), self.assertRaises(bs.SessionError) as ctx:
                bs.parse_report(stdout)
            self.assertEqual(ctx.exception.code, bs.EXIT_CLI_FAILED)


class CheckTest(Base):
    def check(self, url=ENTRY, **reply):
        self.reply(**reply)
        return self.run_main("check", *self.ws(url))

    def page(self, **kwargs):
        return {"stdout": json.dumps(report(**kwargs)) + "\n"}

    def test_confirmed_calls_exact_route_and_hides_url(self):
        code, out, err = self.check(**self.page())
        self.assertEqual((code, err), (0, ""))
        self.assertIn("etr_AbC123xY", out)
        self.assertNotIn("http", out)
        argv = self.calls()[0]["argv"]
        self.assertEqual(argv[:3], ["-s=" + bs.session_name(self.workspace), "--raw", "run-code"])
        self.assertIn(json.dumps([ENTRY, "https://demo-lab.benchling.com", "/1/api/entries/etr_AbC123xY"]),
                      argv[3])
        self.assertEqual(self.calls()[0]["cwd"], str(self.workspace))

    def test_routes_per_record_type(self):
        for rid, route in (("prt_P1", "/1/api/protocols/prt_P1"), ("seq_S1", "/1/api/sequences/seq_S1")):
            url = "https://demo-lab.benchling.com/demo-lab/f/lib_x/%s-name/edit" % rid
            self.check(url, **self.page(url=url))
            self.assertIn(json.dumps(route), self.calls()[-1]["argv"][3])

    def test_project_url_skips_record_route(self):
        code, _, err = self.check(PROJECT, **self.page(url=PROJECT, record=None))
        self.assertEqual(code, bs.EXIT_UNVERIFIED)
        self.assertIn("navigation only", err)
        self.assertIn("null]", self.calls()[0]["argv"][3])

    def test_denied_output_goes_to_stderr_without_private_data(self):
        code, out, err = self.check(**self.page(url="https://idp.example.org/sso?SAMLRequest=SECRET"))
        self.assertEqual(code, bs.EXIT_DENIED)
        self.assertEqual(out, "")
        self.assertNotIn("SECRET", err)

    def test_cli_failure_does_not_echo_cli_output(self):
        code, _, err = self.check(rc=1, stderr="SECRET not open", stdout="SECRET")
        self.assertEqual(code, bs.EXIT_CLI_FAILED)
        self.assertNotIn("SECRET", err)
        self.assertIn("run `open` first", err)

    def test_malformed_output_fails_without_echo(self):
        code, _, err = self.check(stdout="SECRET not json")
        self.assertEqual(code, bs.EXIT_CLI_FAILED)
        self.assertIn("unexpected output", err)
        self.assertNotIn("SECRET", err)

    def test_bad_inputs_rejected_before_cli(self):
        for url in ("https://evil.com/", "https://x.benchling.com/etr_A/seq_B"):
            code, _, _ = self.run_main("check", *self.ws(url))
            self.assertEqual(code, bs.EXIT_BAD_INPUT, url)
        self.assertEqual(self.calls(), [])


class PlatformTest(Base):
    def test_windows_gets_message_not_traceback(self):
        with mock.patch.object(bs.sys, "platform", "win32"):
            code, _, err = self.run_main("info", *self.ws())
        self.assertEqual(code, bs.EXIT_BAD_INPUT)
        self.assertIn("unsupported platform", err)


class ScriptTest(Base):
    def test_runs_as_script_from_other_directory(self):
        result = subprocess.run(
            [sys.executable, str(ROOT / "tools" / "benchling_session.py"), "info",
             "--workspace", str(self.workspace)],
            cwd=str(self.tmp), capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["session"], bs.session_name(self.workspace))


if __name__ == "__main__":
    unittest.main()
