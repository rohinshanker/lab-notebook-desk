"""Standalone workspace creation and the explicitly configured local files shelf."""

import contextlib
import csv
import io
import json
import os
import re
import shutil
import stat
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode

from explorer import decode_path, encode_path

# The raw exclamation mark cannot collide with a canonical encoded Benchling path.
SHELF = "!files"
SHELF_NAME = "Workspace files"

# Workspace file previews. A larger file keeps the download-only pane.
MB = 1024 * 1024
PREVIEW_TEXT_BYTES = 2 * MB  # the most read from a CSV, TSV or notebook
PREVIEW_IMAGE_BYTES = 10 * MB  # the largest image /api/image serves
TABLE_ROWS = 50
TABLE_COLUMNS = 20
CELL_CHARS = 200  # one table cell
NOTEBOOK_CELLS = 40
NOTEBOOK_TEXT_CHARS = 4000  # one notebook cell's source or one output
NOTEBOOK_CHARS = 20000  # every notebook text together
TABLE_DELIMITERS = {".csv": ",", ".tsv": "\t"}
IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}
SURROGATE = re.compile("[\ud800-\udfff]")  # escaped in JSON, a lone one cannot be sent as UTF-8
IMAGE_SIGNATURES = {"image/png": (b"\x89PNG\r\n\x1a\n",), "image/jpeg": (b"\xff\xd8\xff",),
                    "image/gif": (b"GIF87a", b"GIF89a"), "image/webp": (b"RIFF",)}


def setup_workspace(config_path, project, project_id=None):
    """Set up a clone once, keeping identities and snapshots outside Git."""
    if not project.strip() or (project_id is not None and not re.fullmatch(r"lib_[A-Za-z0-9]+", project_id)):
        raise ValueError("Enter a workspace name and a Benchling lib_ project ID, if supplied.")
    if config_path.exists() or config_path.is_symlink():
        raise FileExistsError("Workspace already configured. Use the existing desk.json.")
    config_path.parent.mkdir(parents=True, exist_ok=True)
    for name in ("snapshots", "files"):
        folder = config_path.parent / name
        if folder.is_symlink():
            raise ValueError("Choose a workspace with ordinary local data directories.")
        folder.mkdir(mode=0o700, exist_ok=True)
    identity = uuid.uuid4().hex
    config = {"workspace_id": identity, "project": project.strip(), "project_id": project_id or "local_" + identity,
              "snapshots": "snapshots", "mirror": "benchling-text", "local_files": "files", "featured": [], "calculator_protocols": []}
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=config_path.parent, mode="w", encoding="utf-8", delete=False) as stream:
            tmp = Path(stream.name)
            json.dump(config, stream, indent=2, ensure_ascii=False)
            stream.write("\n")
        os.link(tmp, config_path)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)
    return config


def image_type(name, head=None):
    """The image Content-Type for a file name, or None; with `head`, its leading bytes must agree."""
    kind = IMAGE_TYPES.get(Path(name).suffix.lower())
    if kind is None or head is None:
        return kind
    if not head.startswith(IMAGE_SIGNATURES[kind]) or (kind == "image/webp" and head[8:12] != b"WEBP"):
        return None
    return kind


def listable(name):
    """Whether a shelf entry is listed: not hidden, no backslash, control character or undecodable byte."""
    return not (name.startswith(".") or "\\" in name or SURROGATE.search(name)
                or any(ord(c) < 32 or ord(c) == 127 for c in name))


def clip(text, limit):
    """`text` cut to `limit` characters, and whether it was cut."""
    return (text, False) if len(text) <= limit else (text[:limit].rstrip() + "…", True)


def table_preview(data, delimiter):
    """The first rows of CSV or TSV bytes, padded to one width; raises csv.Error for unreadable text."""
    text = data.decode("utf-8-sig", errors="replace")
    rows, more_rows, more_columns, clipped = [], False, False, False
    for row in csv.reader(io.StringIO(text, newline=""), delimiter=delimiter):
        if not row:
            continue
        if len(rows) == TABLE_ROWS:
            more_rows = True
            break
        more_columns = more_columns or len(row) > TABLE_COLUMNS
        cells = []
        for value in row[:TABLE_COLUMNS]:
            value, cut = clip(value, CELL_CHARS)
            clipped = clipped or cut
            cells.append(value)
        rows.append(cells)
    width = max((len(row) for row in rows), default=0)
    return {"kind": "table", "rows": [row + [""] * (width - len(row)) for row in rows],
            "more_rows": more_rows, "more_columns": more_columns, "clipped": clipped}


def notebook_text(value):
    """A notebook string field, stored as one string or a list of lines; anything else is empty.

    A lone surrogate, which JSON can hold escaped, becomes U+FFFD so the preview can be sent.
    """
    if isinstance(value, list):
        value = "".join(line for line in value if isinstance(line, str))
    return SURROGATE.sub("\ufffd", value) if isinstance(value, str) else ""


def notebook_output(output):
    """An output's plain text and whether something richer was left out; (None, True) when it has no text."""
    if not isinstance(output, dict):
        return None, True
    kind = output.get("output_type")
    if kind == "stream":
        return notebook_text(output.get("text")), False
    if kind == "error":
        return ": ".join(notebook_text(output.get(key)) for key in ("ename", "evalue") if notebook_text(output.get(key))), False
    data = output.get("data")
    if kind in ("execute_result", "display_data") and isinstance(data, dict):
        rich = any(key != "text/plain" for key in data)
        return (notebook_text(data["text/plain"]) if "text/plain" in data else None), rich
    return None, True


def notebook_preview(data):
    """Cells of a Jupyter notebook as plain text; raises ValueError when it is not one."""
    # Numbers are never shown; reading integers as floats avoids slow parsing of a huge one.
    notebook = json.loads(data.decode("utf-8-sig"), parse_int=float)
    if not isinstance(notebook, dict) or not isinstance(notebook.get("cells"), list):
        raise ValueError("Not a notebook.")
    cells, omitted, budget, clipped, more_cells = [], 0, NOTEBOOK_CHARS, False, False

    def take(text):
        nonlocal budget, clipped
        text, cut = clip(text, max(0, min(NOTEBOOK_TEXT_CHARS, budget)))
        budget -= len(text)
        clipped = clipped or cut
        return text

    for cell in notebook["cells"]:
        if len(cells) == NOTEBOOK_CELLS or budget <= 0:
            more_cells = True
            break
        kind = cell.get("cell_type") if isinstance(cell, dict) else None
        if kind not in ("markdown", "code", "raw"):
            omitted += 1
            continue
        shown = {"type": kind, "text": take(notebook_text(cell.get("source"))), "outputs": []}
        raw_outputs = cell.get("outputs") if kind == "code" else None
        for output in raw_outputs if isinstance(raw_outputs, list) else []:
            text, rich = notebook_output(output)
            if rich:
                omitted += 1
            if text and budget > 0:
                shown["outputs"].append(take(text))
            elif text:
                clipped = True
        cells.append(shown)
    return {"kind": "notebook", "cells": cells, "more_cells": more_cells, "clipped": clipped, "omitted": omitted}


def create_workspace(source, destination, project, project_id=None):
    """Create a clean workspace as a sibling-stage + atomic rename."""
    destination = Path(destination).absolute()
    if not project.strip() or (project_id is not None and not project_id.strip()):
        raise ValueError("Enter a workspace name and a nonempty project ID.")
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("Choose a new workspace directory.")
    for shared in ("public", "tools", "docs", ".agents", ".claude", "snapshots", "files", ".git"):
        if (source / shared).resolve() in destination.resolve().parents:
            raise ValueError("Choose a workspace outside the application's bundled assets.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as stage:
        build = Path(stage) / "workspace"
        build.mkdir()
        for name in ("desk.py", "mirror.py", "records.py", "catalog.py", "explorer.py", "workspace.py", "package.json", "WORKSPACE.md", "README.md", "AGENTS.md", "CLAUDE.md", "LICENSE", ".gitignore"):
            shutil.copy2(source / name, build / name)

        def skip_private(path, names):
            return [name for name in names if name.startswith(".") or (Path(path) / name).is_symlink()]

        shutil.copytree(source / "public", build / "public", ignore=skip_private)
        for directory in (".agents/skills", ".claude/skills"):
            for skill in ("benchling-sign-in", "notebook-import", "notebook-curate"):
                rel = Path(directory) / skill / "SKILL.md"
                (build / rel).parent.mkdir(parents=True)
                shutil.copy2(source / rel, build / rel)
        for rel in ("tools/icons.mjs", "tools/icon-inventory.mjs", "tools/icon-sources.json", "tools/benchling_session.py", "docs/file-icons.md", "docs/figure-creators.md"):
            item = source / rel
            if item.is_file() and not item.is_symlink():
                (build / rel).parent.mkdir(exist_ok=True)
                shutil.copy2(item, build / rel)
        (build / "public" / "cycler-templates.js").write_text("export const TEMPLATES = [];\n", encoding="utf-8")
        setup_workspace(build / "desk.json", project, project_id)
        build.rename(destination)
    return destination


class WorkspaceFiles:
    """Walk one directory at a time using symlink-resistant directory handles."""

    def __init__(self, root, project):
        self.root = Path(root).absolute()
        self.project = project

    @staticmethod
    def handles(path):
        return path == SHELF or path.startswith(SHELF + "/")

    @staticmethod
    def parts(path):
        if path == SHELF:
            return []
        if not path.startswith(SHELF + "/") or path == SHELF + "/":
            raise ValueError("Invalid workspace path.")
        parts = decode_path(path[len(SHELF) + 1:])
        if any(p.startswith(".") or "/" in p or "\\" in p for p in parts):
            raise ValueError("Invalid workspace filename.")
        return parts

    @staticmethod
    def is_link(info):
        return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & 0x400)

    def checked_path(self, parts):
        path = self.root
        if self.is_link(path.lstat()):
            raise FileNotFoundError("Linked directories are not available.")
        for name in parts:
            path = path / name
            if self.is_link(path.lstat()):
                raise FileNotFoundError("Linked files are not available.")
        return path

    @contextlib.contextmanager
    def directory(self, parts):
        if os.open not in os.supports_dir_fd or os.scandir not in os.supports_fd:
            path = self.checked_path(parts)
            if not path.is_dir():
                raise FileNotFoundError("Choose a folder.")
            yield path
            return
        with contextlib.ExitStack() as stack:
            flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
            fd = os.open(self.root, flags)
            stack.callback(os.close, fd)
            for name in parts:
                fd = os.open(name, flags, dir_fd=fd)
                stack.callback(os.close, fd)
            yield fd

    def folder_row(self, path=SHELF, name=SHELF_NAME, updated=""):
        return {"type": "folder", "name": name, "count": None, "updated": updated, "path": path}

    def crumbs(self, parts):
        return ([{"name": self.project, "path": ""}, {"name": SHELF_NAME, "path": SHELF}]
                + [{"name": name, "path": SHELF + "/" + encode_path(parts[:i])} for i, name in enumerate(parts, 1)])

    def row(self, parts, metadata):
        name = parts[-1]
        path = SHELF + "/" + encode_path(parts)
        updated = datetime.fromtimestamp(metadata.st_mtime, timezone.utc).isoformat()
        if self.is_link(metadata):
            raise FileNotFoundError("Linked files are not available.")
        if stat.S_ISDIR(metadata.st_mode):
            return self.folder_row(path, name, updated)
        if not stat.S_ISREG(metadata.st_mode):
            raise FileNotFoundError("Choose a regular file.")
        parent = self.crumbs(parts[:-1])[-1]["path"]
        return {"type": "document", "kind": "File", "name": name, "label": name, "id": name, "path": path,
                "folder": parent, "location": " / ".join([self.project, SHELF_NAME] + parts[:-1]),
                "updated": updated, "saved": "", "size": metadata.st_size, "url": ""}

    def listing(self, path):
        parts = self.parts(path)
        rows = []
        with self.directory(parts) as fd, os.scandir(fd) as entries:
            for entry in entries:
                if not listable(entry.name):
                    continue
                try:
                    rows.append(self.row(parts + [entry.name], entry.stat(follow_symlinks=False)))
                except FileNotFoundError:
                    continue
        rows.sort(key=lambda item: (item["type"] != "folder", item["name"].casefold(), item["name"]))
        folders = sum(item["type"] == "folder" for item in rows)
        crumbs = self.crumbs(parts)
        # No "total": that counts the project's saved records, which these files are not.
        return {"project": self.project, "name": crumbs[-1]["name"], "crumbs": crumbs, "path": path,
                "parent": crumbs[-2]["path"], "entries": rows, "folders": folders,
                "documents": len(rows) - folders}

    def preview(self, path):
        parts = self.parts(path)
        if parts:
            with self.directory(parts[:-1]) as fd:
                info = ((fd / parts[-1]).lstat() if isinstance(fd, Path)
                        else os.stat(parts[-1], dir_fd=fd, follow_symlinks=False))
                row = self.row(parts, info)
            if row["type"] == "document":
                preview = self.file_preview(path, parts[-1], row["size"])
                return dict(row, reader="", excerpt=[], truncated=False, download="/api/download?" + urlencode({"path": path}),
                            **({"preview": preview} if preview else {}))
        listing = self.listing(path)
        return dict(self.folder_row(path, listing["name"]), location=" / ".join(c["name"] for c in listing["crumbs"]),
                    folders=listing["folders"], documents=listing["documents"])

    def file_preview(self, path, name, size):
        """Preview data for a CSV, TSV, notebook or image file, or None for any other type."""
        suffix = Path(name).suffix.lower()
        image = image_type(name)
        if not image and suffix not in TABLE_DELIMITERS and suffix != ".ipynb":
            return None
        limit = PREVIEW_IMAGE_BYTES if image else PREVIEW_TEXT_BYTES
        too_large = {"kind": "none", "reason": f"Too large to preview here (over {limit // MB} MB)."}
        if size > limit:
            return too_large
        try:
            with self.download(path) as (_, _, handle):
                data = handle.read(12 if image else limit + 1)
        except OSError:
            return {"kind": "none", "reason": "This file could not be read for a preview."}
        if image:
            if image_type(name, data) is None:
                return {"kind": "none", "reason": "This file is not a valid " + suffix[1:].upper() + " image."}
            return {"kind": "image", "src": "/api/image?" + urlencode({"path": path})}
        if len(data) > limit:
            return too_large
        try:
            if suffix == ".ipynb":
                return notebook_preview(data)
            return table_preview(data, TABLE_DELIMITERS[suffix])
        except (ValueError, RecursionError, csv.Error):
            return {"kind": "none", "reason": "This file could not be read as a " + ("notebook." if suffix == ".ipynb" else "table.")}

    @contextlib.contextmanager
    def download(self, path):
        parts = self.parts(path)
        if not parts:
            raise FileNotFoundError("Choose a file.")
        with self.directory(parts[:-1]) as parent:
            if isinstance(parent, Path):
                path = self.checked_path(parts)
                info = path.lstat()
                if not stat.S_ISREG(info.st_mode):
                    raise FileNotFoundError("Choose a regular file.")
                with path.open("rb") as handle:
                    actual = os.fstat(handle.fileno())
                    if not os.path.samestat(actual, info) or not os.path.samestat(actual, self.checked_path(parts).lstat()):
                        raise FileNotFoundError("The file changed before it could be opened.")
                    yield parts[-1], actual.st_size, handle
                return
            fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            try:
                metadata = os.fstat(fd)
                if not stat.S_ISREG(metadata.st_mode):
                    raise FileNotFoundError("Choose a regular file.")
                with os.fdopen(fd, "rb", closefd=False) as handle:
                    yield parts[-1], metadata.st_size, handle
            finally:
                os.close(fd)

    @contextlib.contextmanager
    def image(self, path):
        """Open a file like `download`, refusing all but previewable images whose leading bytes match."""
        with self.download(path) as (name, size, handle):
            if size > PREVIEW_IMAGE_BYTES or image_type(name, handle.read(12)) is None:
                raise ValueError("Not a previewable image.")
            handle.seek(0)
            yield name, size, handle
