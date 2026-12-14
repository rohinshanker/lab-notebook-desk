"""Deterministic, private plain-text copies of active catalog records."""

import json
import os
from pathlib import Path
import tempfile

from catalog import RECORD_ID, iso_time, kind_name

MARKER = ".desk-mirror"
MARKER_TEXT = b"Managed by desk.py mirror (schema 1).\n"


def _plain(value):
    """Keep headings and metadata as grep-able plain text on one line."""
    return str(value).replace("\r\n", " ").replace("\r", " ").replace("\n", " ")


def _cell(value):
    """Escape only the table delimiter, leaving metadata searchable."""
    return _plain(value).replace("|", "\\|")


def _regular(path):
    """Reject links, special files and shared inodes before reading or chmod."""
    if path.is_symlink() or (path.exists() and
                             (not path.is_file() or path.stat().st_nlink != 1)):
        raise ValueError("Mirror refused: output files must be regular, unlinked files.")


def _write(path, data):
    _regular(path)
    if path.exists() and path.read_bytes() == data:
        if path.stat().st_mode & 0o777 != 0o600:
            path.chmod(0o600)
        return 0
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".mirror-", delete=False) as stream:
            temporary = Path(stream.name)
            os.fchmod(stream.fileno(), 0o600)
            stream.write(data)
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return 1


def build_mirror(catalog, output_root, reader_port):
    """Write active records; return records/written/removed counts and root.

    Written counts include indexes and the marker. Unchanged files retain their
    inode and modification time. An interrupted run can be safely repeated.
    """
    root = Path(output_root).absolute()
    for path in (root, *root.parents):
        if path.is_symlink():
            raise ValueError(f"Mirror refused: output path must not contain symlinks: {path}")
    if root.exists():
        if not root.is_dir():
            raise ValueError("Mirror refused: output root must be a directory.")
        marker = root / MARKER
        _regular(marker)
        if any(root.iterdir()) and (not marker.exists() or marker.read_bytes() != MARKER_TEXT):
            raise ValueError("Mirror refused: nonempty directory lacks the managed marker.")
    # Create missing ancestors privately without changing existing parent modes.
    missing = []
    parent = root
    while not parent.exists():
        missing.append(parent)
        parent = parent.parent
    for directory in reversed(missing):
        directory.mkdir(mode=0o700)
    root.chmod(0o700)
    records = root / "records"
    if records.is_symlink() or (records.exists() and not records.is_dir()):
        raise ValueError("Mirror refused: records must be a directory, not a link.")
    existing = list(records.iterdir()) if records.exists() else []
    for path in (root / "INDEX.md", root / "index.json", *existing):
        _regular(path)
    removed = 0
    for directory in (root, records):
        for path in directory.glob(".mirror-*"):
            if path.is_file() and not path.is_symlink():
                _regular(path)
                path.unlink()
                removed += 1
    rows, files = [], {}
    for header in sorted(catalog.index(), key=lambda item: (item["kind"], item["title"].casefold(), item["id"])):
        key = header["id"]
        if not RECORD_ID.fullmatch(key):
            raise ValueError("Mirror refused: invalid record ID.")
        doc = catalog.document(key)
        row = {"id": key, "title": doc["title"], "kind": kind_name(doc["kind"]),
               "folder": "/".join(doc["folders"]), "saved": iso_time(doc["updated"]),
               "file": f"records/{key}.md", "sections": [s["title"] for s in doc["sections"]]}
        rows.append(row)
        lines = ["# " + _plain(doc["title"]), "", "- ID: " + key,
                 "- Kind: " + row["kind"], "- Folder: " + _plain(row["folder"]),
                 "- Benchling URL: " + _plain(doc["url"]),
                 f"- Reader: http://127.0.0.1:{reader_port}/#doc/{key}",
                 "- Saved in Benchling: " + row["saved"], ""]
        for section in doc["sections"]:
            lines.extend(["## " + _plain(section["title"]), *section["lines"], ""])
        files[records / (key + ".md")] = ("\n".join(lines) + "\n").encode("utf-8")
    index = ["# Local records", "", "| Title | Kind | Folder | Saved in Benchling | File | Sections |",
             "| --- | --- | --- | --- | --- | --- |"]
    for row in rows:
        index.append("| " + " | ".join(_cell(row[key]) for key in ("title", "kind", "folder", "saved"))
                     + f' | [{row["file"]}]({row["file"]}) | '
                     + "; ".join(_cell(title) for title in row["sections"]) + " |")
    files[root / "INDEX.md"] = ("\n".join(index) + "\n").encode("utf-8")
    files[root / "index.json"] = (json.dumps(rows, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    # Establish ownership before any other file, allowing retry after a failure.
    written = _write(root / MARKER, MARKER_TEXT)
    records.mkdir(mode=0o700, exist_ok=True)
    records.chmod(0o700)
    written += sum(_write(path, data) for path, data in files.items())
    for path in records.glob("*.md"):
        if RECORD_ID.fullmatch(path.stem) and path not in files:
            path.unlink()
            removed += 1
    return {"records": len(rows), "written": written, "removed": removed, "root": str(root)}
