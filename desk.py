#!/usr/bin/env python3
"""Browse a local notebook workspace, import records and find documents by title."""

import argparse
import html
import hashlib
import json
import mimetypes
import sys
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

from catalog import AGENT_KINDS, Catalog, SEARCH_HITS, folding, iso_time, kind_name, shown
from explorer import Explorer
from mirror import build_mirror
from records import PROJECT_ID, fetch_record, store_record
from workspace import WorkspaceFiles, create_workspace, image_type, setup_workspace

HERE = Path(__file__).resolve().parent
DEFAULT_PORT = 8874


class Desk:
    def __init__(self, catalog, featured, public, project="Lab Notebook Desk", local_files=None, workspace_id=""):
        self.catalog = catalog
        self.featured = featured
        self.public = Path(public).resolve()
        self.explorer = Explorer(catalog, project=project)
        self.workspace_meta = ('<meta name="desk-workspace" content="' + html.escape(workspace_id, quote=True) + '">').encode() if workspace_id else b""
        self.workspace_tag = hashlib.sha256(self.workspace_meta).hexdigest()[:12]
        self.files = WorkspaceFiles(local_files, project) if local_files is not None else None

    def api(self, path, query):
        if path == "/api/library":
            index = self.catalog.index()
            active = {item["id"] for item in index}
            return {"index": index, "documents": [self.catalog.document(key) for key in self.featured if key in active]}
        if path == "/api/document":
            return self.catalog.document(query.get("id", [""])[0])
        if path == "/api/search":
            return self.catalog.search(query.get("q", [""])[0])
        folder = query.get("path", [""])[0]
        if path == "/api/files":
            if self.files and self.files.handles(folder):
                return self.files.listing(folder)
            listing = self.explorer.listing(folder, refresh=query.get("refresh") == ["1"])
            if self.files and not folder:
                listing["entries"].insert(0, self.files.folder_row())
                listing["folders"] += 1
            return listing
        if path == "/api/preview":
            if self.files and self.files.handles(folder):
                return self.files.preview(folder)
            return self.explorer.preview(folder)
        raise FileNotFoundError

    def asset(self, path):
        parts = path.lstrip("/").split("/")
        if any(p.startswith(".") or "\\" in p for p in parts):
            raise FileNotFoundError
        target = (self.public / (path[1:] or "index.html")).resolve()
        if self.public not in target.parents or not target.is_file():
            raise FileNotFoundError
        return target


def copy_bytes(source, target, size, chunk=64 * 1024):
    """Copy at most `size` bytes, the length a response declared, even if the file has grown since."""
    while size > 0:
        data = source.read(min(size, chunk))
        if not data:
            return
        target.write(data)
        size -= len(data)


def make_handler(app, allowed_hosts):
    class Handler(BaseHTTPRequestHandler):
        def serve(self, send_body):
            etag = None
            try:
                host = self.headers.get("Host", "")
                if host.split(":", 1)[0].lower() not in allowed_hosts:
                    self.send_error(HTTPStatus.FORBIDDEN)
                    return
                target = urlsplit(self.path)
                path = unquote(target.path)
                if path in ("/api/download", "/api/image"):
                    if not app.files:
                        raise FileNotFoundError
                    name = parse_qs(target.query).get("path", [""])[0]
                    image = path == "/api/image"
                    with (app.files.image if image else app.files.download)(name) as (filename, size, handle):
                        self.send_response(HTTPStatus.OK)
                        self.send_header("Content-Type", image_type(filename) if image else "application/octet-stream")
                        self.send_header("Content-Length", str(size))
                        self.send_header("Cache-Control", "no-store")
                        self.send_header("Content-Disposition", ("inline" if image else "attachment") + "; filename*=UTF-8''" + quote(filename, safe=""))
                        self.send_header("X-Content-Type-Options", "nosniff")
                        self.send_header("Content-Security-Policy", "default-src 'none'; sandbox")
                        self.end_headers()
                        if send_body:
                            try:
                                copy_bytes(handle, self.wfile, size)
                            except (BrokenPipeError, ConnectionResetError):
                                pass
                    return
                if path.startswith("/api/"):
                    data = app.api(path, parse_qs(target.query))
                    body = json.dumps(data, ensure_ascii=False).encode("utf-8")
                    content_type = "application/json; charset=utf-8"
                else:
                    asset = app.asset(path)
                    stat = asset.stat()
                    etag = f'W/"{app.workspace_tag}-{stat.st_ino:x}-{stat.st_mtime_ns:x}-{stat.st_size:x}"'
                    if self.headers.get("If-None-Match") == etag:
                        self.send_response(HTTPStatus.NOT_MODIFIED)
                        self.send_header("ETag", etag)
                        self.send_header("Cache-Control", "private, no-cache")
                        self.end_headers()
                        return
                    body = asset.read_bytes()
                    if asset.suffix == ".html" and app.workspace_meta:
                        body = body.replace(b"<head>", b"<head>" + app.workspace_meta, 1)
                    content_type = mimetypes.guess_type(asset.name)[0] or "application/octet-stream"
                code = HTTPStatus.OK
            except (ValueError, FileNotFoundError, PermissionError) as exc:
                code = (HTTPStatus.BAD_REQUEST if isinstance(exc, ValueError) else
                        HTTPStatus.FORBIDDEN if isinstance(exc, PermissionError) else HTTPStatus.NOT_FOUND)
                body = json.dumps({"error": code.phrase}).encode()
                content_type = "application/json"
            except OSError:
                code = HTTPStatus.SERVICE_UNAVAILABLE
                body = b'{"error":"Local snapshot store unavailable"}'
                content_type = "application/json"
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "private, no-cache" if etag else "no-store")
            if etag:
                self.send_header("ETag", etag)
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'none'")
            self.end_headers()
            if send_body:
                self.wfile.write(body)

        def do_GET(self):
            self.serve(True)

        def do_HEAD(self):
            self.serve(False)

    return Handler


def freshness(config, config_path, *, local=False):
    """Return status lines without confusing a failed check with a current copy."""
    if "refresh_status" not in config:
        return []
    try:
        status = json.loads((config_path.parent / config["refresh_status"]).read_text(encoding="utf-8"))
        if not isinstance(status, dict) or status.get("schema") != 1 or status.get("result") not in (
                "current", "refreshed", "login_expired", "error"):
            raise ValueError("Invalid refresh status")
        current = status.get("current_as_of")
        checked = iso_time(status.get("checked_at"), local=local)
        if checked == "unknown" or (current is not None and iso_time(current) == "unknown"):
            raise ValueError("Invalid refresh time")
    except FileNotFoundError:
        return ["Checked against Benchling: never"]
    except (OSError, ValueError, TypeError):
        return ["Checked against Benchling: never", "Last check failed (error) at unknown"]
    lines = ["Checked against Benchling: " + (iso_time(current, local=local) if current else "never")]
    note = status.get("scope_note")
    if isinstance(note, str) and note:
        note = note.replace("\r", " ").replace("\n", " ").replace("\t", " ")[:120]
        lines[0] += f" ({note})"
    if status["result"] not in ("current", "refreshed"):
        lines.append(f'Last check failed ({status["result"]}) at {checked}')
    return lines


def result_row(item, port):
    """Stable CLI metadata: saved is Benchling's modification time."""
    return {"id": item["id"], "title": item["title"],
            "kind": kind_name(item["kind"]),
            "saved": iso_time(item["updated"]),
            "link": f'http://127.0.0.1:{port}/#doc/{item["id"]}'}


def find_records(catalog, args):
    query = folding(shown(" ".join(args.query)))[0]
    terms = query.split()
    rows = [result_row(item, args.port) for item in catalog.index()
            if (not args.kind or kind_name(item["kind"]) == args.kind)
            and (query == folding(item["id"])[0]
                 or all(term in folding(shown(item["title"]))[0] for term in terms))]
    if args.json:
        print(json.dumps(rows, ensure_ascii=False))
    else:
        for row in rows:
            print(shown(row["title"]), row["link"], sep="\t")
    return 0 if rows else 1


def read_record(catalog, args, config):
    try:
        document = catalog.document(args.record_id)
    except FileNotFoundError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(document["title"], document["url"], sep="\n")
    print("Saved in Benchling: " + iso_time(document["updated"], local=True))
    for line in freshness(config, args.config, local=True):
        print(line)
    sections = [section for section in document["sections"]
                if args.section is None or folding(shown(args.section))[0] in folding(shown(section["title"]))[0]]
    if args.section is not None and not sections:
        titles = "; ".join(shown(section["title"]) for section in document["sections"])
        print(f"No section title contains '{shown(args.section)}'. Sections: {titles}", file=sys.stderr)
        return 1
    for section in sections:
        print("\n" + section["title"], *section["lines"], sep="\n")
    return 0


def search_records(catalog, args, config):
    try:
        result = catalog.search(" ".join(args.words), kind=args.kind,
                                limit=args.limit, details=True)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    rows = [dict(result_row(hit, args.port), lines=hit["lines"][:args.lines],
                 more_lines=max(0, len(hit["lines"]) - args.lines)) for hit in result["hits"]]
    if result["truncated"]:
        print(f'Showing {len(rows)} of {result["total"]} records; raise --limit', file=sys.stderr)
    for line in freshness(config, args.config, local=not args.json):
        print(line, file=sys.stderr if args.json else sys.stdout)
    if args.json:
        print(json.dumps(rows, ensure_ascii=False))
    else:
        for row in rows:
            print(shown(row["title"]), row["link"], sep="\t")
            for line in row["lines"]:
                print(f'  {shown(line["section"])}: {line["text"]}')
            if row["more_lines"]:
                print(f'  ({row["more_lines"]} more lines; read {row["id"]})')
    return 0 if rows else 1


def positive_limit(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("value must be positive")
    return number


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=HERE / "desk.json")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--proxy-host", help="Additional exact hostname for an authenticated private reverse proxy")
    tasks = parser.add_subparsers(dest="command")
    tasks.add_parser("serve", help="Start the local desk")
    create = tasks.add_parser("init", help="Create a separate workspace with a clean local file shelf")
    create.add_argument("directory", type=Path)
    create.add_argument("--project", required=True, help="Display name for this workspace")
    create.add_argument("--project-id", help="Benchling project folder ID, if using Benchling snapshots")
    setup = tasks.add_parser("setup", help="Configure this clone for your own workspace")
    setup.add_argument("--project", required=True, help="Workspace display name")
    setup.add_argument("--project-id", help="Benchling lib_ project ID")
    for command, label in (("import", "Import a saved record JSON file"), ("pull", "Read a record from your signed-in Playwright session")):
        load = tasks.add_parser(command, help=label)
        load.add_argument("source", help="JSON file path" if command == "import" else "Full Benchling record URL")
        load.add_argument("--replace", action="store_true", help="Refresh a changed local copy of this record")
    find = tasks.add_parser("find", help="Find local project documents by title or ID")
    find.add_argument("query", nargs="*", help="Title words in any order, or a record ID")
    find.add_argument("--kind", choices=AGENT_KINDS)
    find.add_argument("--json", action="store_true")
    read = tasks.add_parser("read", help="Print the saved document for a Paseo terminal or chat")
    read.add_argument("record_id")
    read.add_argument("--section", help="Print sections whose title contains this text")
    read.epilog = ("Saved in Benchling is the record's saved modification time. Checked against Benchling "
                   "is the last successful comparison of all local copies. Text times use the local zone to the minute; "
                   "JSON times keep the stored offset to the second. Times are ISO 8601 with offset; "
                   "legacy times without an offset are treated as UTC.")
    find.epilog = ("Prints one title and reader link per record. JSON saved is Benchling's modification "
                   "time in ISO 8601 with its stored offset, to the second, or unknown when absent.")
    search = tasks.add_parser("search", help="Search every saved record's title and text", epilog=read.epilog)
    search.add_argument("words", nargs="+")
    search.add_argument("--kind", choices=AGENT_KINDS)
    search.add_argument("--limit", type=positive_limit, default=SEARCH_HITS)
    search.add_argument("--json", action="store_true")
    search.add_argument("--lines", type=positive_limit, default=10, help="Maximum matching lines per record (default: 10)")
    mirror = tasks.add_parser("mirror", help="Write a private plain-text copy of active records")
    mirror.add_argument("--out", type=Path, help="Override the configured mirror directory")
    args = parser.parse_args(arguments)
    if args.command == "find" and not args.kind and not " ".join(args.query).strip():
        parser.error("find requires a query or --kind")
    if args.command == "init":
        try:
            directory = create_workspace(HERE, args.directory, args.project, args.project_id)
        except (ValueError, OSError) as exc:
            print(exc, file=sys.stderr)
            return 1
        print(f"Created {directory}. Run python3 desk.py serve from that directory.")
        return 0
    if args.command == "setup":
        try:
            setup_workspace(args.config, args.project, args.project_id)
        except (ValueError, OSError) as exc:
            print(exc, file=sys.stderr)
            return 1
        print("Workspace configured. Run python3 desk.py serve.")
        return 0
    if not args.config.is_file():
        parser.error("Configure this checkout first with python3 desk.py setup --project 'My notebook'.")
    config = json.loads(args.config.read_text(encoding="utf-8"))
    if args.command in ("import", "pull"):
        try:
            if args.command == "pull":
                if not PROJECT_ID.fullmatch(config["project_id"]):
                    raise ValueError("Configure your Benchling project ID before pulling a record.")
                key, record = fetch_record(args.config.resolve().parent, args.source)
            else:
                key, record = None, json.loads(Path(args.source).read_text(encoding="utf-8"))
            key, status = store_record(args.config.parent / config["snapshots"], config["project_id"],
                                       record, expected_id=key, replace=args.replace)
        except (ValueError, OSError) as exc:
            print(exc, file=sys.stderr)
            return 1
        print(f"{status} {key}  http://127.0.0.1:{args.port}/#doc/{key}")
        return 0
    catalog = Catalog(args.config.parent / config["snapshots"], config["project_id"],
                      calculator_protocols=config.get("calculator_protocols", ()))
    if args.command == "mirror":
        if args.out is None and "mirror" not in config:
            print("Mirror failed: set --out or the mirror config key.", file=sys.stderr)
            return 2
        configured = config["mirror"] if args.out is None else args.out
        try:
            target = args.out if args.out is not None else args.config.parent / configured
            summary = build_mirror(catalog, target, args.port)
        except (KeyError, TypeError, ValueError, OSError) as exc:
            print("Mirror failed: " + str(exc), file=sys.stderr)
            return 2
        print("{records} records, {written} written, {removed} removed, root {root}".format(**summary))
        return 0
    if args.command == "read":
        return read_record(catalog, args, config)
    if args.command == "find":
        return find_records(catalog, args)
    if args.command == "search":
        return search_records(catalog, args, config)
    hosts = {"127.0.0.1", "localhost"}
    if args.proxy_host:
        hosts.add(args.proxy_host.lower())
    local_files = None
    if config.get("local_files"):
        name = config["local_files"]
        if not isinstance(name, str) or not name or name.startswith(".") or Path(name).name != name or "\\" in name:
            parser.error("local_files must name one visible child directory beside the config")
        local_files = args.config.parent / name
    app = Desk(catalog, config.get("featured", []), HERE / "public", project=config["project"],
               local_files=local_files, workspace_id=config.get("workspace_id", ""))
    with ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(app, hosts)) as server:
        print(f'{config["project"]} · {len(catalog.index())} active local records · '
              f'http://127.0.0.1:{server.server_port}/', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
