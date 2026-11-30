"""Import an owner-selected Benchling record into the configured local catalog."""

import json
import os
import re
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

from catalog import RECORD_ID, project_folders, sections_for, source_url

ENDPOINTS = {"etr": "entries", "prt": "protocols", "seq": "sequences"}
RECORD_PART = re.compile(r"((?:etr|prt|seq)_[A-Za-z0-9]+)(?:-.*)?")
PROJECT_ID = re.compile(r"lib_[A-Za-z0-9]+")


def target(url):
    """A record must appear once in an HTTPS Benchling document path."""
    if not source_url(url) or not url.startswith("https://"):
        raise ValueError("Supply an HTTPS Benchling record URL.")
    parsed = urlsplit(url)
    ids = [m[1] for item in parsed.path.split("/") if (m := RECORD_PART.fullmatch(item))]
    if len(ids) != 1:
        raise ValueError("Open the record and copy its URL with the etr_, prt_ or seq_ ID.")
    return f"https://{parsed.hostname}", ids[0]


def checked_record(record, project_id, expected_id=None):
    if not PROJECT_ID.fullmatch(project_id):
        raise ValueError("Configure your Benchling project ID before importing.")
    if not isinstance(record, dict):
        raise ValueError("Expected a Benchling record JSON object.")
    key = record.get("id")
    if not isinstance(key, str) or not RECORD_ID.fullmatch(key) or (expected_id and key != expected_id):
        raise ValueError("The record ID is missing, unsupported or different from the selected record.")
    if record.get("archiveRecord") or project_folders(record.get("folder"), project_id) is None:
        raise ValueError("Record is archived or its folder ancestry does not match this project.")
    if not isinstance(record.get("name"), str) or not record["name"].strip():
        raise ValueError("The record has no title.")
    prefix = key.split("_", 1)[0]
    body = {"etr": "entryDays", "prt": "steps"}.get(prefix)
    if body and not isinstance(record.get(body), list):
        raise ValueError("Expected a full document with " + body + ".")
    try:
        sections_for(record, calculator=(prefix == "prt"))
    except (AttributeError, KeyError, TypeError, ValueError, IndexError) as error:
        raise ValueError("The document layout is incompatible with this reader.") from error
    return key


@contextmanager
def write_lock(root, key):
    # mkdir is atomic across processes. No stale lock is removed automatically.
    lock = root / ("." + key + ".lock")
    try:
        lock.mkdir(mode=0o700)
    except FileExistsError as error:
        raise ValueError("Import already in progress. If it was interrupted, inspect " + lock.name) from error
    try:
        yield
    finally:
        lock.rmdir()


def store_record(root, project_id, record, *, expected_id=None, replace=False):
    key = checked_record(record, project_id, expected_id)
    path = root / (key + ".json")
    with write_lock(root, key):
        if path.is_symlink():
            raise ValueError("A linked snapshot cannot be replaced.")
        if path.exists():
            if json.loads(path.read_text(encoding="utf-8")) == record:
                return key, "unchanged"
            if not replace:
                raise ValueError("A different local copy exists. Use --replace to refresh this record.")
        tmp = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=root, delete=False) as handle:
                tmp = Path(handle.name)
                json.dump(record, handle, ensure_ascii=False, allow_nan=False)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
            tmp.replace(path)
        finally:
            if tmp is not None:
                tmp.unlink(missing_ok=True)
    return key, "saved"


def fetch_record(workspace, url):
    """Read one known record through the user's existing named browser context."""
    from tools.benchling_session import session_name
    origin, key = target(url)
    endpoint = "/1/api/" + ENDPOINTS[key.split("_", 1)[0]] + "/" + key
    # Never follow authentication redirects or print the response body to a terminal.
    script = """async page => {
      const origin = ORIGIN;
      if (new URL(page.url()).origin !== origin) throw Error("Wrong browser tenant");
      return await page.evaluate(async endpoint => {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 15000);
        try {
          const res = await fetch(endpoint, {credentials: "same-origin", redirect: "error", cache: "no-store", signal: abort.signal});
          if (!res.ok || !(res.headers.get("content-type") || "").includes("json"))
            throw Error("No readable record in this session");
          return await res.json();
        } finally {
          clearTimeout(timer);
        }
      }, ENDPOINT);
    }""".replace("ORIGIN", json.dumps(origin)).replace("ENDPOINT", json.dumps(endpoint))
    try:
        result = subprocess.run(
            ["playwright-cli", "-s=" + session_name(workspace), "--raw", "run-code", script],
            cwd=workspace, capture_output=True, timeout=30, check=False,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired) as error:
        raise ValueError("The browser session is unavailable. Check Playwright CLI and the sign-in skill.") from error
    try:
        if result.returncode:
            raise ValueError
        data = json.loads(result.stdout)
        if not isinstance(data, dict) or data.get("id") != key:
            raise ValueError
    except (ValueError, UnicodeError):
        raise ValueError("Could not read the selected record. Check the signed-in tenant, record access and URL, or import a saved JSON.") from None
    if isinstance(data.get("editURL"), str) and data["editURL"].startswith("/") and not data["editURL"].startswith("//"):
        data["editURL"] = origin + data["editURL"]
    return key, data
