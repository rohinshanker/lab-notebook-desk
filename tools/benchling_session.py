#!/usr/bin/env python3
"""Named, per-workspace Benchling browser session driven through playwright-cli.

Commands (run from anywhere; Playwright always runs inside the workspace):

    benchling_session.py info  [--workspace DIR]
    benchling_session.py open  URL [--headed] [--workspace DIR]
    benchling_session.py check URL [--workspace DIR]
    benchling_session.py close [--settle SECONDS] [--workspace DIR]

URL must be https://benchling.com/... or https://<name>.benchling.com/...
The helper never types credentials, reads cookies or tokens, or saves auth
state. The browser profile lives outside the repository (see profile_root).

`check` confirms access only for a record link (etr_ entry, prt_ protocol,
seq_ sequence): the page must load on the requested site and a same-origin
read-only JSON request must return that exact record ID. Other pages are
reported as navigation-only (unverified). Output never echoes URLs.

Exit codes: 0 confirmed/ok, 2 bad input or unsafe profile, 3 no access
(sign-in, redirect, HTTP error, wrong record), 4 playwright-cli failed,
5 unverified (page loaded, access not proven), 127 playwright-cli missing.
Requires Python 3.9+ on macOS or Linux.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import time
from pathlib import Path
from typing import List, Optional
from urllib.parse import urlsplit

CLI_NAME = "playwright-cli"
INSTALL_HINT = "npm install -g @playwright/cli@latest"
PROFILE_ROOT_ENV = "BENCHLING_PROFILE_ROOT"
DEFAULT_PROFILE_ROOT = "~/.playwright-profiles"
MAX_URL_LENGTH = 2048
MAX_SETTLE_SECONDS = 120
CLI_TIMEOUT_SECONDS = 60

EXIT_BAD_INPUT = 2
EXIT_DENIED = 3
EXIT_CLI_FAILED = 4
EXIT_UNVERIFIED = 5
EXIT_NO_CLI = 127

_HOST = re.compile(
    r"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*benchling\.com$")
_SIGN_IN_PATH = re.compile(
    r"^/(?:sign-?in|log-?in|sso|saml|oauth2?|authorize|auth)(?:/|$)", re.I)

_RECORD_SEGMENT = re.compile(r"^(etr|prt|seq)_([A-Za-z0-9]+)(?:-|$)")
# Read-only same-origin JSON routes per record prefix.
RECORD_ENDPOINTS = {"etr": "/1/api/entries/%s", "prt": "/1/api/protocols/%s",
                    "seq": "/1/api/sequences/%s"}

# Runs inside the page via `run-code`; arguments are JSON literals.
# Only the record's id is returned, never its content.
_CHECK_CODE = """async page => {
  const [target, origin, api] = %s;
  const resp = await page.goto(target, {waitUntil: 'domcontentloaded', timeout: 12000});
  await page.waitForLoadState('networkidle', {timeout: 5000}).catch(() => {});
  const out = {url: page.url(), status: resp ? resp.status() : 0,
    password: await page.locator('input[type=password]').count(), record: null};
  if (api && new URL(out.url).origin === origin) {
    out.record = await page.evaluate(async path => {
      try {
        const r = await fetch(path, {method: 'GET', credentials: 'same-origin',
          redirect: 'manual', headers: {accept: 'application/json'}});
        if (r.type === 'opaqueredirect') return {status: r.status, kind: 'redirect', id: null};
        const json = r.status === 200 && (r.headers.get('content-type') || '').includes('json');
        const body = json ? await r.json() : null;
        return {status: r.status, kind: json ? 'json' : 'other',
          id: body && typeof body.id === 'string' ? body.id : null};
      } catch (e) { return {status: 0, kind: 'other', id: null}; }
    }, api);
  }
  return out;
}"""


class SessionError(Exception):
    """A failure with the exit code the command should return."""

    def __init__(self, message: str, code: int = EXIT_BAD_INPUT):
        super().__init__(message)
        self.code = code


def validate_url(raw: str) -> str:
    """Return raw if it is a plain HTTPS Benchling URL, else raise."""
    if not isinstance(raw, str) or not 0 < len(raw) <= MAX_URL_LENGTH:
        raise SessionError("URL is empty or too long")
    if any(not 33 <= ord(c) <= 126 for c in raw) or "\\" in raw:
        raise SessionError("URL has spaces, control, non-ASCII or backslash characters")
    if not raw.lower().startswith("https://"):
        raise SessionError("URL must start with https://")
    try:
        netloc = urlsplit(raw).netloc
    except ValueError:
        raise SessionError("URL is malformed") from None
    if "@" in netloc:
        raise SessionError("URL must not contain credentials")
    host, colon, port = netloc.lower().partition(":")
    if not _HOST.match(host):
        raise SessionError("host must be benchling.com or *.benchling.com")
    if colon and port != "443":
        raise SessionError("only the default HTTPS port (443) is allowed")
    return raw


def origin_of(url: str) -> str:
    parts = urlsplit(url)
    return "https://" + parts.netloc.lower().partition(":")[0]


def record_id(url: str) -> Optional[str]:
    """The single etr_/prt_/seq_ ID in the URL path, or None."""
    found = {m.group(1) + "_" + m.group(2) for m in
             (_RECORD_SEGMENT.match(seg) for seg in urlsplit(url).path.split("/")) if m}
    if len(found) > 1:
        raise SessionError("URL names more than one record")
    return found.pop() if found else None


def judge(url: str, data: dict) -> "tuple[int, str]":
    """Turn the page report for requested url into (exit code, message)."""
    final, status, rec = data["url"], data["status"], data["record"]
    try:
        validate_url(final)
    except SessionError:
        return EXIT_DENIED, "redirected away from Benchling"
    if origin_of(final) != origin_of(url):
        return EXIT_DENIED, "redirected to a different Benchling site"
    if not 200 <= status < 300:
        return EXIT_DENIED, "navigation failed (HTTP %s)" % status
    if data["password"] or _SIGN_IN_PATH.match(urlsplit(final).path):
        return EXIT_DENIED, "sign-in required"
    wanted = record_id(url)
    if wanted is None:
        return EXIT_UNVERIFIED, ("navigation only, access unproven; "
                                 "check a record link (etr_, prt_ or seq_)")
    if record_id(final) != wanted:
        return EXIT_DENIED, "landed on a different record"
    if rec is None:
        return EXIT_UNVERIFIED, "record data not checked"
    if rec["status"] in (401, 403) or rec["kind"] == "redirect" or (
            rec["status"] == 200 and rec["kind"] != "json"):
        return EXIT_DENIED, "record request was refused or redirected to sign-in"
    if rec["kind"] == "json":
        if rec["id"] == wanted:
            return 0, "access confirmed for record " + wanted
        return EXIT_DENIED, "record id mismatch"
    return EXIT_UNVERIFIED, "record data unavailable (HTTP %s)" % rec["status"]


def workspace_path(value: Optional[str]) -> Path:
    path = Path(value) if value else Path.cwd()
    if not path.is_dir():
        raise SessionError("workspace is not a directory: %s" % path)
    return Path(os.path.realpath(path))


def session_name(workspace: Path) -> str:
    """Stable Playwright session name keyed to the workspace's real path."""
    real = os.path.realpath(workspace)
    return "benchling-" + hashlib.sha256(real.encode()).hexdigest()[:12]


def profile_root() -> Path:
    return Path(os.environ.get(PROFILE_ROOT_ENV) or DEFAULT_PROFILE_ROOT).expanduser()


def profile_dir(workspace: Path) -> Path:
    """Private profile path for the workspace; pure, creates nothing."""
    return Path(os.path.abspath(profile_root())) / session_name(workspace)


def _repo_root(start: Path) -> Optional[Path]:
    for parent in [start, *start.parents]:
        if (parent / ".git").exists():
            return parent
    return None


def prepare_profile(workspace: Path) -> Path:
    """Create the profile dir (mode 0700), refusing unsafe or in-repo paths."""
    profile = profile_dir(workspace)
    real = Path(os.path.realpath(profile.parent)) / profile.name
    for protected in (workspace, _repo_root(workspace)):
        if protected is not None and (real == protected or protected in real.parents):
            raise SessionError("profile path %s is inside %s; set %s elsewhere"
                               % (profile, protected, PROFILE_ROOT_ENV))
    profile.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        profile.mkdir(mode=0o700)
    except FileExistsError:
        pass
    info = profile.lstat()
    if not stat.S_ISDIR(info.st_mode):
        raise SessionError("profile path is a symlink or not a directory: %s" % profile)
    if info.st_uid != os.getuid():
        raise SessionError("profile is not owned by the current user: %s" % profile)
    if stat.S_IMODE(info.st_mode) != 0o700:
        profile.chmod(0o700)
    return profile


def find_cli() -> str:
    path = shutil.which(CLI_NAME)
    if path is None:
        raise SessionError("%s not found on PATH; install with: %s"
                           % (CLI_NAME, INSTALL_HINT), EXIT_NO_CLI)
    return path


def run_cli(workspace: Path, *args: str) -> subprocess.CompletedProcess:
    """Run playwright-cli inside the workspace on this workspace's session."""
    command = [find_cli(), "-s=" + session_name(workspace), *args]
    try:
        return subprocess.run(command, cwd=str(workspace), capture_output=True,
                              text=True, timeout=CLI_TIMEOUT_SECONDS, check=False)
    except subprocess.TimeoutExpired:
        raise SessionError("%s timed out after %ss" % (CLI_NAME, CLI_TIMEOUT_SECONDS),
                           EXIT_CLI_FAILED) from None


def _fail_cli(action: str, result: subprocess.CompletedProcess) -> SessionError:
    hint = "; is the session open? run `open` first" if action == "check" else ""
    return SessionError("%s failed (exit %s)%s" % (action, result.returncode, hint),
                        EXIT_CLI_FAILED)


def cmd_info(workspace: Path) -> int:
    print(json.dumps({"workspace": str(workspace),
                      "session": session_name(workspace),
                      "profile": str(profile_dir(workspace))}))
    return 0


def cmd_open(workspace: Path, url: str, headed: bool) -> int:
    url = validate_url(url)
    profile = prepare_profile(workspace)
    args = ["open", url, "--profile=" + str(profile)]
    args += ["--headed", "--idle-timeout=0"] if headed else []
    result = run_cli(workspace, *args)
    if result.returncode != 0:
        raise _fail_cli("open", result)
    print("opened %s (%s)" % (session_name(workspace), "headed" if headed else "headless"))
    return 0


def parse_report(stdout: str) -> dict:
    """Validate the JSON printed by the in-page check; raise on any other shape."""
    try:
        data = json.loads(stdout)
        rec = data["record"]
        valid = (isinstance(data["url"], str) and isinstance(data["status"], int)
                 and isinstance(data["password"], int)
                 and (rec is None or (isinstance(rec["status"], int)
                                      and isinstance(rec["kind"], str)
                                      and isinstance(rec["id"], (str, type(None))))))
    except (ValueError, KeyError, TypeError):
        valid = False
    if not valid:
        raise SessionError("check returned unexpected output", EXIT_CLI_FAILED)
    return data


def cmd_check(workspace: Path, url: str) -> int:
    url = validate_url(url)
    wanted = record_id(url)
    api = RECORD_ENDPOINTS[wanted.partition("_")[0]] % wanted if wanted else None
    args = json.dumps([url, origin_of(url), api])
    result = run_cli(workspace, "--raw", "run-code", _CHECK_CODE % args)
    if result.returncode != 0:
        raise _fail_cli("check", result)
    code, message = judge(url, parse_report(result.stdout))
    print(message, file=sys.stdout if code == 0 else sys.stderr)
    return code


def cmd_close(workspace: Path, settle: float, sleep=time.sleep) -> int:
    if not 0 <= settle <= MAX_SETTLE_SECONDS:
        raise SessionError("--settle must be between 0 and %d" % MAX_SETTLE_SECONDS)
    sleep(settle)  # lets the browser flush cookies to disk before it is killed
    result = run_cli(workspace, "close")
    if result.returncode != 0:
        raise _fail_cli("close", result)
    print("closed %s (or it was not open)" % session_name(workspace))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="benchling_session.py", description=(__doc__ or "").split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)

    def command(name: str, help_text: str) -> argparse.ArgumentParser:
        p = sub.add_parser(name, help=help_text)
        p.add_argument("--workspace", help="workspace directory (default: current directory)")
        return p

    command("info", "print session name and profile path as JSON")
    p = command("open", "open the session (headless unless --headed)")
    p.add_argument("url")
    p.add_argument("--headed", action="store_true", help="visible window for the human's own sign-in/MFA")
    p = command("check", "confirm the session can reach a protected URL")
    p.add_argument("url")
    p = command("close", "close the session")
    p.add_argument("--settle", type=float, default=0,
                   help="seconds to wait first so cookies reach disk (use 45 after a sign-in)")
    return parser


def main(argv: Optional[List[str]] = None, sleep=time.sleep) -> int:
    args = build_parser().parse_args(argv)
    try:
        if sys.platform.startswith("win"):
            raise SessionError("unsupported platform: use macOS or Linux (needs POSIX permissions)")
        workspace = workspace_path(args.workspace)
        if args.command == "info":
            return cmd_info(workspace)
        if args.command == "open":
            return cmd_open(workspace, args.url, args.headed)
        if args.command == "check":
            return cmd_check(workspace, args.url)
        return cmd_close(workspace, args.settle, sleep)
    except SessionError as error:
        print("error: %s" % error, file=sys.stderr)
        return error.code


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
