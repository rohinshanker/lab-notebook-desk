"""Browse the Lab Notebook Desk Benchling project as a virtual folder tree.

The tree is derived from ``catalog.index()``; this module never touches the
filesystem. Paths are folder names relative to the project root, each
percent-encoded and joined with ``/``. Documents are addressed by appending
their record ID, so equal titles stay distinct and links stay stable.
"""

import re
from urllib.parse import quote, unquote

from catalog import source_url

PROJECT = "Lab Notebook Desk"
READER_KINDS = frozenset({"Note", "Protocol"})
RECORD_ID = re.compile(r"[a-z]{2,8}_[A-Za-z0-9]+")
CONTROL = re.compile(r"[\x00-\x1f\x7f]")
MAX_PATH = 2048
EXCERPT_SECTIONS = 4
EXCERPT_LINES = 40
EXCERPT_CHARS = 4000
LINE_CHARS = 400


def encode_path(names):
    """Return the canonical path for folder names (and an optional record ID)."""
    return "/".join(quote(name, safe="") for name in names)


def decode_path(path):
    """Split a canonical path into names; raise ValueError for anything else."""
    if not isinstance(path, str) or len(path) > MAX_PATH:
        raise ValueError("Invalid path.")
    if path == "":
        return []
    names = []
    for part in path.split("/"):
        name = unquote(part)
        if (not name or name in (".", "..") or CONTROL.search(name)
                or quote(name, safe="") != part):
            raise ValueError("Invalid path.")
        names.append(name)
    return names


def excerpt(sections):
    """Cap a document's sections to a short, plain-text preview."""
    out, lines, chars, truncated = [], 0, 0, False
    for section in sections:
        if len(out) == EXCERPT_SECTIONS or lines >= EXCERPT_LINES or chars >= EXCERPT_CHARS:
            truncated = True
            break
        kept = []
        for line in section.get("lines") or []:
            text = str(line)
            if lines >= EXCERPT_LINES or chars >= EXCERPT_CHARS:
                truncated = True
                break
            if len(text) > LINE_CHARS:
                text, truncated = text[:LINE_CHARS].rstrip() + "…", True
            kept.append(text)
            lines += 1
            chars += len(text)
        out.append({"title": str(section.get("title") or ""), "lines": kept})
    return out, truncated


class Explorer:
    """Read-only folder view over a catalog's verified project records."""

    def __init__(self, catalog, project=PROJECT):
        self.catalog = catalog
        self.project = project

    def _records(self, refresh=False):
        return self.catalog.index(refresh=refresh)

    def _crumbs(self, names):
        crumbs = [{"name": self.project, "path": ""}]
        for depth in range(1, len(names) + 1):
            crumbs.append({"name": names[depth - 1], "path": encode_path(names[:depth])})
        return crumbs

    def _document(self, record, duplicate=False):
        folders = list(record["folders"])
        name = record["title"]
        return {
            "type": "document",
            "name": name,
            "label": f'{name} ({record["id"]})' if duplicate else name,
            "id": record["id"],
            "kind": record["kind"],
            "updated": record.get("updated") or "",
            "saved": record.get("saved") or "",
            "path": encode_path(folders + [record["id"]]),
            "folder": encode_path(folders),
            "location": " / ".join([self.project] + folders),
            "url": source_url(record.get("url")),
        }

    def listing(self, path="", refresh=False):
        """List the folders and documents directly inside ``path``."""
        names = decode_path(path)
        depth = len(names)
        folders, documents, found = {}, [], depth == 0
        records = self._records(refresh)
        for record in records:
            location = list(record["folders"])
            if location[:depth] != names:
                continue
            found = True
            if len(location) == depth:
                documents.append(record)
            else:
                count, updated = folders.get(location[depth], (0, ""))
                folders[location[depth]] = (count + 1, max(updated, record.get("updated") or ""))
        if not found:
            raise FileNotFoundError("No such folder in the project.")
        titles = {}
        for record in documents:
            titles[record["title"]] = titles.get(record["title"], 0) + 1
        documents.sort(key=lambda r: (r["title"].casefold(), r["id"]))
        entries = [{"type": "folder", "name": name, "path": encode_path(names + [name]),
                    "count": folders[name][0], "updated": folders[name][1]}
                   for name in sorted(folders, key=lambda n: (n.casefold(), n))]
        entries += [self._document(r, titles[r["title"]] > 1) for r in documents]
        return {
            "project": self.project,
            "path": encode_path(names),
            "name": names[-1] if names else self.project,
            "parent": encode_path(names[:-1]) if names else None,
            "crumbs": self._crumbs(names),
            "entries": entries,
            "folders": len(folders),
            "documents": len(documents),
            "total": len(records),
        }

    def preview(self, path):
        """Describe one document (``folder/.../<id>``) or folder."""
        names = decode_path(path)
        if not names:
            raise ValueError("Choose a folder or document.")
        if RECORD_ID.fullmatch(names[-1]):
            for record in self._records():
                if record["id"] == names[-1] and list(record["folders"]) == names[:-1]:
                    return self._document_preview(record)
        listing = self.listing(path)
        return {"type": "folder", "name": listing["name"], "path": listing["path"],
                "location": " / ".join([self.project] + names),
                "folders": listing["folders"], "documents": listing["documents"]}

    def _document_preview(self, record):
        result = self._document(record)
        result["reader"] = ""
        result["excerpt"] = []
        result["truncated"] = False
        if record["kind"] in READER_KINDS:
            result["reader"] = "/#doc/" + record["id"]
            document = self.catalog.document(record["id"])
            result["excerpt"], result["truncated"] = excerpt(document.get("sections") or [])
        return result
