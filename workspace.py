"""Standalone workspace creation and the explicitly configured local files shelf."""

import contextlib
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
              "snapshots": "snapshots", "local_files": "files", "featured": [], "calculator_protocols": []}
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
        for name in ("desk.py", "records.py", "catalog.py", "explorer.py", "workspace.py", "package.json", "WORKSPACE.md", "README.md", "AGENTS.md", "CLAUDE.md", "LICENSE", ".gitignore"):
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
                if entry.name.startswith(".") or "\\" in entry.name or any(ord(c) < 32 or ord(c) == 127 for c in entry.name):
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
                return dict(row, reader="", excerpt=[], truncated=False, download="/api/download?" + urlencode({"path": path}))
        listing = self.listing(path)
        return dict(self.folder_row(path, listing["name"]), location=" / ".join(c["name"] for c in listing["crumbs"]),
                    folders=listing["folders"], documents=listing["documents"])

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
