"""Read the saved Benchling project and cache only records with verified ancestry."""

import json
import logging
import re
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

KINDS = {"prt": "Protocol", "etr": "Note", "seq": "Sequence"}
RECORD_ID = re.compile(r"(prt|etr|seq)_[A-Za-z0-9]+")
LIST_MARKERS = {"bullet": "• ", "checkbox-checked": "☑ ", "checkbox-unchecked": "☐ "}
LINKED_ID = re.compile(r"(?:prt|etr|seq)_[A-Za-z0-9]+(?=-|$)")
HEADER_LEVELS = {"header_1": 1, "header_2": 2, "subheader_1": 3}
MAX_DEPTH = 6


def project_folders(folder, project_id):
    """Return the path below the project, or None for other/archived folders."""
    names = []
    while isinstance(folder, dict) and not folder.get("archiveRecord"):
        if folder.get("api_identifier") == project_id:
            return list(reversed(names))
        name = folder.get("name")
        if not isinstance(name, str) or not name:
            break
        names.append(name)
        folder = folder.get("parent")
    return None


def source_url(value, origin="https://benchling.com"):
    if not isinstance(value, str):
        return ""
    if value.startswith("/") and not value.startswith("//"):
        value = origin + value
    if "\\" in value or any(ord(c) <= 32 or ord(c) == 127 for c in value):
        return ""
    try:
        parsed = urlsplit(value)
    except ValueError:
        return ""
    if parsed.scheme == "https" and re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*benchling\.com(?::443)?", parsed.netloc, re.I):
        return value
    return ""


def utf16_length(text):
    """Benchling and the browser measure text in UTF-16 code units."""
    return len(text.encode("utf-16-le")) // 2


def linked_record(url):
    """Return the Benchling record id named in a URL path, else in a share link's item_id, if any."""
    parts = urlsplit(url)
    ids = [m[0] for m in map(LINKED_ID.match, parts.path.split("/")) if m]
    if ids:
        return ids[-1]
    item = parse_qs(parts.query).get("item_id", [""])[0]
    return item if LINKED_ID.fullmatch(item) else None


def link_ranges(formats, low, high, shift=0, *, origin="https://benchling.com"):
    """Return Benchling link ranges inside [low, high), moved to start at `shift`.

    Only https://benchling.com targets are kept; other schemes and hosts stay plain text.
    """
    ranges = (formats or {}).get("link") if isinstance(formats, dict) else None
    links = []
    for item in ranges if isinstance(ranges, list) else []:
        if not isinstance(item, dict):
            continue
        start, end = item.get("start"), item.get("end")
        url = source_url((item.get("data") or {}).get("url") if isinstance(item.get("data"), dict) else None, origin)
        if type(start) is not int or type(end) is not int or not url:
            continue
        start, end = max(start, low), min(end, high)
        if start >= end:
            continue
        link = {"start": start - low + shift, "end": end - low + shift, "url": url}
        record = linked_record(url)
        if record:
            link["record"] = record
        links.append(link)
    links.sort(key=lambda link: link["start"])
    kept = []
    for link in links:
        if not kept or link["start"] >= kept[-1]["end"]:
            kept.append(link)
    return kept


def cell_value(cell):
    value = cell.get("text")
    cached = cell.get("cachedValue")
    if isinstance(value, str) and value.startswith("="):
        if cached is not None and cached != "":
            return str(cached)
        return f"{value} (formula, see original)"
    if value is None or value == "":
        value = cached
    return "" if value is None else str(value)


def label_text(value):
    return "" if value is None else str(value)


def span(cell, key):
    value = cell.get(key)
    return value if isinstance(value, int) and value > 1 else 1


def table_parts(table, depth=0, calculator=False):
    """Return (flat lines, table block). The block is None when no rows were saved.

    Flat lines keep the original pipe-joined form; the block holds the same rows
    as cells, with merged-away cells as None so the reader can rebuild spans.
    """
    labels = table.get("columnLabels") or []
    row_labels = table.get("rowLabels") or []
    grid = [row for row in table.get("table") or [] if isinstance(row, list)]
    columns = [label_text(label) for label in labels] if any(labels) else None
    covered = set()
    for r, row in enumerate(grid):
        for c, cell in enumerate(row):
            if isinstance(cell, dict) and (r, c) not in covered:
                covered.update((r + dr, c + dc) for dr in range(min(span(cell, "mergeRowSpan"), len(grid) - r))
                               for dc in range(min(span(cell, "mergeColSpan"), len(row) - c)) if dr or dc)
    lines, rows, raw = [], [], []
    if columns is not None:
        lines.append("  |  ".join(([""] if row_labels else []) + columns))
    for r, row in enumerate(grid):
        cells = [cell if isinstance(cell, dict) else {} for cell in row]
        label = label_text(row_labels[r]) if r < len(row_labels) else ""
        if calculator:
            raw.append([label_text(c.get("text") if c.get("text") not in (None, "") else c.get("cachedValue")) for c in cells])
        values = [cell_value(cell) for cell in cells]
        lines.append("  |  ".join(([label] if row_labels else []) + values))
        out = []
        for c, (cell, value) in enumerate(zip(cells, values)):
            if (r, c) in covered:
                out.append(None)
                continue
            item = {"text": value}
            if calculator and raw[-1][c].startswith("=") and cell.get("cachedValue") in (None, ""):
                item["uncachedFormula"] = True
            if cell.get("bold"):
                item["bold"] = True
            row_span = min(span(cell, "mergeRowSpan"), len(grid) - r)
            col_span = min(span(cell, "mergeColSpan"), len(row) - c)
            if row_span > 1:
                item["rowSpan"] = row_span
            if col_span > 1:
                item["colSpan"] = col_span
            out.append(item)
        rows.append({"label": label if row_labels else None, "cells": out})
    if not lines:
        return ["Table available in the Benchling original."], None
    block = {"type": "table", "depth": depth, "caption": label_text(table.get("name")),
             "columns": columns, "headerRow": bool(table.get("headerRow")),
             "headerColumn": bool(table.get("headerCol")), "rows": rows}
    if any(value.startswith("=") for row in raw for value in row):
        width = max(map(len, raw))
        block["rawGrid"] = [row + [""] * (width - len(row)) for row in raw]
    return lines, block


def table_lines(table):
    """Render saved rows in order as flat text."""
    return table_parts(table)[0]


def depth_of(value):
    """Clamp a saved indentation level to the reader's supported range."""
    return min(max(value, 0), MAX_DEPTH) if type(value) is int else 0


class SectionBuilder:
    """Collect flat lines and the parallel blocks that describe their layout.

    Every block covers the next run of lines: a text block covers one line, a
    table block covers its optional column line plus one line per row.
    """

    def __init__(self, title):
        self.title = title
        self.lines = []
        self.blocks = []

    def text(self, line, role="text", depth=0, level=None, links=None):
        self.lines.append(line)
        block = {"type": "text", "role": role, "depth": depth}
        if level:
            block["level"] = level
        if links:
            block["links"] = links
        self.blocks.append(block)

    def table(self, table, depth=0, calculator=False):
        lines, block = table_parts(table, depth, calculator)
        if block is None:
            self.text(lines[0], "meta", depth)
        else:
            self.lines.extend(lines)
            self.blocks.append(block)

    def section(self):
        return {"title": self.title, "lines": self.lines, "blocks": self.blocks}


def record_origin(record):
    host = urlsplit(source_url(record.get("editURL"))).netloc
    return "https://" + (host or "benchling.com")


def note_sections(record):
    origin = record_origin(record)
    sections = []
    for day in record.get("entryDays", []):
        title = " · ".join(str(value) for value in (day.get("date"), day.get("title")) if value)
        out = SectionBuilder(title or "Entry")
        for part in day["note"]["noteParts"]:
            depth = depth_of(part.get("indentation"))
            if part.get("text"):
                level = HEADER_LEVELS.get(part.get("headerType"))
                role = "heading" if level else "list" if part.get("listType") in LIST_MARKERS else "text"
                marker = LIST_MARKERS.get(part.get("listType"), "")
                links = link_ranges(part.get("formats"), 0, utf16_length(part["text"]), utf16_length(marker), origin=origin)
                out.text(marker + part["text"], role, depth, level, links)
            if part.get("type") == "table":
                out.table(part.get("table") or {}, depth)
            elif part.get("type") == "note_linked_object":
                name = (part.get("item") or {}).get("name") or "See Benchling original"
                out.text("Linked object · " + name, "meta", depth)
            elif part.get("type") != "text":
                out.text("Embedded content available in the Benchling original.", "meta", depth)
        sections.append(out.section())
    return sections


def protocol_sections(record, calculator=False):
    origin = record_origin(record)
    sections = []
    if record.get("description"):
        out = SectionBuilder("Description")
        offset = 0
        for chunk in record["description"].splitlines(keepends=True):
            line = (chunk.splitlines() or [""])[0]
            out.text(line, links=link_ranges(record.get("descriptionFormats"), offset, offset + utf16_length(line), origin=origin))
            offset += utf16_length(chunk)
        sections.append(out.section())
    materials = SectionBuilder("Materials")
    for item in record.get("materials", []):
        if item.get("name"):
            materials.text(item["name"])
        for component in item.get("components", []):
            if component.get("raw_text"):
                materials.text(component["raw_text"], "text", 1 if item.get("name") else 0)
    if materials.lines:
        sections.append(materials.section())
    current = SectionBuilder("Steps")
    for step in record.get("steps", []):
        text = step.get("text")
        level = step.get("level")
        depth = 1 if level == "DESC" else 0
        if level == "HEADER" and text:
            if current.lines or current.title != "Steps":
                sections.append(current.section())
            current = SectionBuilder(text)
        elif text:
            links = link_ranges(step.get("formats"), 0, utf16_length(text), origin=origin)
            current.text(text, "description" if level == "DESC" else "step", depth, links=links)
            depth += 1
        if step.get("table"):
            current.table(step["table"], depth, calculator)
        if step.get("image"):
            current.text("Image available in the Benchling original.", "meta", depth)
        if step.get("time_seconds") is not None:
            current.text(f'Timer · {step["time_seconds"]} s', "meta", depth)
    if current.lines or current.title != "Steps":
        sections.append(current.section())
    return sections


def sections_for(record, calculator=False):
    kind = record["id"].split("_", 1)[0]
    if kind == "prt":
        return protocol_sections(record, calculator)
    if kind == "etr":
        return note_sections(record)
    out = SectionBuilder("Sequence record")
    out.text("Open the original in Benchling for the sequence and annotations.", "meta")
    return [out.section()]


def outgoing_records(raw, name):
    """Return the ids of other records that a record's displayed Benchling links name.

    An unreadable layout keeps its record in the index without links; the
    warning names only the snapshot file `name` and the exception type.
    """
    try:
        sections = sections_for(raw)
    except (ValueError, AttributeError, KeyError, TypeError) as exc:
        logging.warning("Leaving out links of unreadable local snapshot %s (%s)", name, type(exc).__name__)
        return frozenset()
    return frozenset(link["record"] for section in sections for block in section["blocks"]
                     for link in block.get("links", ()) if "record" in link) - {raw["id"]}


class Catalog:
    """A process-local, incremental index. Never read paths supplied by the browser.

    Each active record's outgoing record links are cached with its snapshot, and
    every scan inverts them into `linkedFrom` for document responses.
    """

    def __init__(self, root, project_id, recheck_seconds=2, *, calculator_protocols=()):
        self.root = Path(root)
        self.calculator_protocols = frozenset(calculator_protocols)
        self.project_id = project_id
        self.recheck_seconds = recheck_seconds
        self._records = {}
        self._incoming = {}
        self._next_check = 0
        self._lock = threading.RLock()

    def _scan(self, refresh):
        if not refresh and time.monotonic() < self._next_check:
            return
        records = {}
        for path in self.root.iterdir():
            match = RECORD_ID.fullmatch(path.stem)
            if path.suffix != ".json" or not match or path.is_symlink() or not path.is_file():
                continue
            try:
                stat = path.stat()
                stamp = (stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
                old = self._records.get(path.stem)
                if old and old[0] == stamp and not refresh:
                    records[path.stem] = old
                    continue
                raw = json.loads(path.read_text(encoding="utf-8"))
                folders = project_folders(raw.get("folder"), self.project_id)
                if raw.get("id") != path.stem or folders is None or raw.get("archiveRecord"):
                    records[path.stem] = (stamp, None, None, frozenset())
                    continue
                header = {"id": path.stem, "title": raw["name"], "kind": KINDS[match[1]],
                          "folders": folders, "updated": raw.get("modified_at") or "",
                          "saved": datetime.fromtimestamp(stat.st_mtime, timezone.utc).date().isoformat(),
                          "url": source_url(raw.get("editURL"))}
                records[path.stem] = (stamp, header, raw, outgoing_records(raw, path.name))
            except (OSError, ValueError, AttributeError, KeyError, TypeError) as exc:
                logging.warning("Skipping unreadable local snapshot %s (%s)", path.name, type(exc).__name__)
        self._records = records
        incoming = {}
        for _, header, _, targets in records.values():
            for target in targets if header else ():
                incoming.setdefault(target, []).append({key: header[key] for key in ("id", "title", "kind")})
        self._incoming = {target: sorted(sources, key=lambda d: (d["title"].casefold(), d["id"]))
                          for target, sources in incoming.items()}
        self._next_check = time.monotonic() + self.recheck_seconds

    def index(self, refresh=False):
        with self._lock:
            self._scan(refresh)
            return sorted((v[1] for v in self._records.values() if v[1]),
                          key=lambda d: (d["title"].casefold(), d["id"]))

    def document(self, record_id):
        with self._lock:
            self._scan(False)
            record = self._records.get(record_id)
            if not record or not record[1]:
                raise FileNotFoundError("No active local copy of that project record.")
            _, header, raw, _ = record
            return dict(header, sections=sections_for(raw, record_id in self.calculator_protocols),
                        linkedFrom=self._incoming.get(record_id, []))
