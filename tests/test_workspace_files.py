"""Workspace files: listing counts and previews."""

import contextlib
import http.client
import io
import json
import os
import socket
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import quote, urlencode

import workspace
from catalog import Catalog
from desk import HERE, Desk, copy_bytes, make_handler
from workspace import SHELF, WorkspaceFiles, listable


class WorkspaceFilesListing(unittest.TestCase):
    def test_counts_folders_and_files_without_a_record_total(self):
        with tempfile.TemporaryDirectory() as scratch:
            files = Path(scratch)
            (files / "Reads").mkdir()
            (files / "Reads" / "A1.fastq.gz").write_bytes(b"abc")
            (files / "Map.gb").write_bytes(b"map")
            tree = WorkspaceFiles(files, "Lab space")
            top = tree.listing(SHELF)
            self.assertEqual((top["folders"], top["documents"]), (1, 1))
            self.assertNotIn("total", top)
            reads = tree.listing(SHELF + "/Reads")
            self.assertEqual((reads["folders"], reads["documents"]), (0, 1))
            self.assertNotIn("total", reads)


class WorkspacePreviewTest(unittest.TestCase):
    """Previews of workspace files: parsing, limits, the image route and its refusals."""

    PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 24

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.files = self.root / "files"
        self.files.mkdir()
        self.tree = WorkspaceFiles(self.files, "Lab space")

    def put(self, name, data):
        (self.files / name).write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))
        return SHELF + "/" + quote(name, safe="")

    def preview(self, name, data):
        return self.tree.preview(self.put(name, data)).get("preview")

    def test_image_type_needs_a_listed_extension_and_matching_leading_bytes(self):
        self.assertEqual(workspace.image_type("a.PNG"), "image/png")
        self.assertEqual(workspace.image_type("a.jpeg"), "image/jpeg")
        for name in ("a.svg", "a.txt", "png", "a.png.txt"):
            self.assertIsNone(workspace.image_type(name), name)
        for name, head in (("a.png", self.PNG), ("a.jpg", b"\xff\xd8\xff\xe0"), ("a.gif", b"GIF87a"),
                           ("a.gif", b"GIF89a"), ("a.webp", b"RIFF\0\0\0\0WEBP")):
            self.assertIsNotNone(workspace.image_type(name, head), name)
        for name, head in (("a.png", b"\xff\xd8\xff"), ("a.jpg", self.PNG), ("a.gif", b"GIF90a"),
                           ("a.webp", b"RIFF\0\0\0\0WAVE"), ("a.png", b""), ("a.svg", b"<svg")):
            self.assertIsNone(workspace.image_type(name, head), name)

    def test_tables_read_quotes_newlines_crlf_bom_and_ragged_rows(self):
        text = '﻿well,"note, with comma",od\r\nA1,"two\r\nlines",0.5\r\n\r\nB1\r\n"say ""hi""",x,y,z\r\n'
        self.assertEqual(self.preview("plate.csv", text), {
            "kind": "table", "more_rows": False, "more_columns": False, "clipped": False,
            "rows": [["well", "note, with comma", "od", ""], ["A1", "two\r\nlines", "0.5", ""],
                     ["B1", "", "", ""], ['say "hi"', "x", "y", "z"]]})
        self.assertEqual(self.preview("plate.TSV", "a\tb,c\n1\t2\n")["rows"], [["a", "b,c"], ["1", "2"]])
        self.assertEqual(self.preview("empty.csv", b"")["rows"], [])
        self.assertEqual(self.preview("latin.csv", b"caf\xe9,ok\n")["rows"], [["caf�", "ok"]], "undecodable bytes are replaced")

    def test_tables_say_where_they_were_cut(self):
        rows = "\n".join(",".join(str(c) for c in range(workspace.TABLE_COLUMNS + 3)) for _ in range(workspace.TABLE_ROWS + 5))
        cut = self.preview("big.csv", rows + "\n" + "x" * 500)
        self.assertEqual((len(cut["rows"]), len(cut["rows"][0])), (workspace.TABLE_ROWS, workspace.TABLE_COLUMNS))
        self.assertEqual((cut["more_rows"], cut["more_columns"], cut["clipped"]), (True, True, False))
        long = self.preview("long.csv", "x" * (workspace.CELL_CHARS + 50) + ",short\n")
        self.assertTrue(long["clipped"])
        self.assertEqual(long["rows"][0][0], "x" * workspace.CELL_CHARS + "…")
        broken = self.preview("broken.csv", "a," + "x" * 200000 + "\n")
        self.assertEqual(broken, {"kind": "none", "reason": "This file could not be read as a table."})

    def test_notebooks_show_cells_in_order_as_text_and_count_what_was_left_out(self):
        notebook = {"cells": [
            {"cell_type": "markdown", "source": ["# Title\n", "<b>bold</b>", 7]},
            {"cell_type": "code", "source": "print(1)", "execution_count": 123456789012345678901234567890, "outputs": [
                {"output_type": "stream", "name": "stdout", "text": ["1\n"]},
                {"output_type": "execute_result", "data": {"text/plain": "2", "text/html": "<i>2</i>"}},
                {"output_type": "display_data", "data": {"image/png": "iVBOR", "application/javascript": "alert(1)"}},
                {"output_type": "display_data", "data": "not a dict"},
                {"output_type": "error", "ename": "ValueError", "evalue": "bad", "traceback": ["\x1b[0m"]},
                {"output_type": "error", "ename": "KeyError"},
                {"output_type": "unknown"}, "not an output",
                {"output_type": "stream", "text": 5}]},
            {"cell_type": "raw", "source": None},
            {"cell_type": "widget"}, ["not a cell"],
            {"cell_type": "code", "source": "", "outputs": "not a list"},
        ]}
        self.assertEqual(self.preview("run.ipynb", json.dumps(notebook)), {
            "kind": "notebook", "more_cells": False, "clipped": False, "omitted": 7, "cells": [
                {"type": "markdown", "text": "# Title\n<b>bold</b>", "outputs": []},
                {"type": "code", "text": "print(1)", "outputs": ["1\n", "2", "ValueError: bad", "KeyError"]},
                {"type": "raw", "text": "", "outputs": []},
                {"type": "code", "text": "", "outputs": []}]})

    def test_notebooks_are_capped_by_cells_and_by_length(self):
        many = {"cells": [{"cell_type": "code", "source": str(i)} for i in range(workspace.NOTEBOOK_CELLS + 1)]}
        shown = self.preview("many.ipynb", json.dumps(many))
        self.assertEqual((len(shown["cells"]), shown["more_cells"]), (workspace.NOTEBOOK_CELLS, True))
        exact = {"cells": [{"cell_type": "code", "source": "x"}] * workspace.NOTEBOOK_CELLS}
        self.assertFalse(self.preview("exact.ipynb", json.dumps(exact))["more_cells"])
        long = {"cells": [{"cell_type": "markdown", "source": "y" * (workspace.NOTEBOOK_TEXT_CHARS + 1)}] * 8}
        shown = self.preview("long.ipynb", json.dumps(long))
        self.assertTrue(shown["clipped"] and shown["more_cells"])
        self.assertEqual(shown["cells"][0]["text"], "y" * workspace.NOTEBOOK_TEXT_CHARS + "…")
        self.assertLessEqual(sum(len(cell["text"]) for cell in shown["cells"]), workspace.NOTEBOOK_CHARS + len(shown["cells"]))
        output = {"cell_type": "code", "source": "", "outputs": [{"output_type": "stream", "text": "z" * workspace.NOTEBOOK_TEXT_CHARS}] * 9}
        noisy = self.preview("noisy.ipynb", json.dumps({"cells": [output, output]}))
        self.assertEqual(len(noisy["cells"][0]["outputs"]), workspace.NOTEBOOK_CHARS // workspace.NOTEBOOK_TEXT_CHARS)
        self.assertTrue(noisy["more_cells"], "nothing is left for the second cell")
        # Outputs dropped for the budget inside the last cell are reported too.
        six = {"cell_type": "code", "source": "", "outputs": [{"output_type": "stream", "text": "z" * workspace.NOTEBOOK_TEXT_CHARS}] * 6}
        last = self.preview("last.ipynb", json.dumps({"cells": [six]}))
        self.assertEqual(len(last["cells"][0]["outputs"]), 5)
        self.assertEqual((last["clipped"], last["more_cells"], last["omitted"]), (True, False, 0))
        five = dict(six, outputs=six["outputs"][:5])
        self.assertFalse(self.preview("five.ipynb", json.dumps({"cells": [five]}))["clipped"], "everything fit")


    def test_malformed_notebooks_say_so_and_never_raise(self):
        failed = {"kind": "none", "reason": "This file could not be read as a notebook."}
        for why, data in (("invalid JSON", b"{"), ("not an object", b"[1, 2]"), ("no cells", b'{"nbformat": 3}'),
                          ("cells not a list", b'{"cells": {}}'), ("undecodable", b'{"cells": ["\xff"]}'),
                          ("deeply nested", b'{"cells": [' + b"[" * 100000 + b"]" * 100000 + b"]}")):
            self.assertEqual(self.preview("bad.ipynb", data), failed, why)
        huge = b'{"cells": [], "n": ' + b"9" * 1000000 + b"}"
        self.assertEqual(self.preview("huge.ipynb", huge)["cells"], [], "a huge number is read as text, quickly")

    def test_images_previews_and_other_types(self):
        self.assertEqual(self.preview("photo.png", self.PNG), {"kind": "image", "src": "/api/image?path=%21files%2Fphoto.png"})
        self.assertEqual(self.preview("fake.jpg", self.PNG), {"kind": "none", "reason": "This file is not a valid JPG image."})
        for name in ("map.gb", "drawing.svg", "notes.txt"):
            self.assertNotIn("preview", self.tree.preview(self.put(name, "<svg/>")), name)
        self.assertNotIn("preview", self.tree.preview(SHELF), "a folder")

    def test_size_limits_and_unreadable_files_keep_the_download_only_pane(self):
        text_limit = "Too large to preview here (over 2 MB)."
        self.assertEqual(self.preview("wide.csv", "a," * workspace.MB + "\n"), {"kind": "none", "reason": text_limit})
        self.assertEqual(self.preview("big.png", self.PNG + b"\0" * workspace.PREVIEW_IMAGE_BYTES),
                         {"kind": "none", "reason": "Too large to preview here (over 10 MB)."})
        with self.assertRaises(ValueError), self.tree.image(SHELF + "/big.png"):
            pass
        wide = SHELF + "/wide.csv"
        self.assertEqual(self.tree.file_preview(wide, "wide.csv", 1)["reason"], text_limit, "it grew after the listing")
        self.assertEqual(self.tree.preview(wide)["download"], "/api/download?path=%21files%2Fwide.csv")
        gone = self.tree.file_preview(SHELF + "/gone.csv", "gone.csv", 1)
        self.assertEqual(gone, {"kind": "none", "reason": "This file could not be read for a preview."})

    def exercise_image(self):
        path = self.put("photo.png", self.PNG + b"tail")
        with self.tree.image(path) as (name, size, handle):
            self.assertEqual((name, size, handle.read()), ("photo.png", len(self.PNG) + 4, self.PNG + b"tail"))
        refused = {self.put("notes.txt", "text"): ValueError, self.put("fake.png", b"GIF89a"): ValueError,
                   self.put("drawing.svg", "<svg/>"): ValueError, SHELF + "/..": ValueError, SHELF + "/%2Fetc": ValueError,
                   SHELF + "/.hidden.png": ValueError, "photo.png": ValueError, SHELF + "/alias.png": OSError,
                   SHELF + "/Pictures": OSError, SHELF + "/linked/photo.png": OSError, SHELF + "/missing.png": OSError, SHELF: OSError}
        for bad, error in refused.items():
            with self.assertRaises(error, msg=bad), self.tree.image(bad):
                pass

    def test_image_route_opens_only_confined_images(self):
        (self.files / "Pictures").mkdir(exist_ok=True)
        (self.files / "alias.png").symlink_to(self.root / "outside.png")
        (self.root / "outside.png").write_bytes(self.PNG)
        (self.files / "linked").symlink_to(self.root, target_is_directory=True)
        self.exercise_image()
        with patch.object(os, "supports_dir_fd", set()):
            self.exercise_image()

    def test_http_image_route_headers_and_refusals(self):
        self.put("photo.png", self.PNG)
        self.put("drawing.svg", "<svg/>")
        self.put("fake.png", b"<script>")
        (self.files / "alias.png").symlink_to(self.root / "outside.png")
        (self.root / "outside.png").write_bytes(self.PNG)
        app = Desk(Catalog(self.root, "lib_test"), [], HERE / "public", "Test", self.files, workspace_id="test-workspace")
        preview = app.api("/api/preview", {"path": [SHELF + "/photo.png"]})
        handler = make_handler(app, {"127.0.0.1"})
        handler.log_message = lambda *_: None
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                def get(url, method="GET"):
                    conn = http.client.HTTPConnection("127.0.0.1", server.server_port)
                    try:
                        conn.request(method, url)
                        response = conn.getresponse()
                        return response.status, response.getheader, response.read()
                    finally:
                        conn.close()

                for method in ("HEAD", "GET"):
                    status, header, body = get(preview["preview"]["src"], method)
                    self.assertEqual(status, 200)
                    self.assertEqual([header(name) for name in ("Content-Type", "X-Content-Type-Options", "Cache-Control",
                                                              "Content-Security-Policy", "Content-Disposition", "Content-Length")],
                                     ["image/png", "nosniff", "no-store", "default-src 'none'; sandbox",
                                      "inline; filename*=UTF-8''photo.png", str(len(self.PNG))])
                    self.assertEqual(body, b"" if method == "HEAD" else self.PNG)
                for bad, status in (("drawing.svg", 400), ("fake.png", 400), ("..", 400), ("missing.png", 404)):
                    self.assertEqual(get("/api/image?" + urlencode({"path": SHELF + "/" + bad}))[0], status, bad)
                # A link fails to open (ELOOP), which the server reports as an unavailable store.
                self.assertIn(get("/api/image?" + urlencode({"path": SHELF + "/alias.png"}))[0], (404, 503))
                self.assertEqual(get("/api/image?path=Protocols")[0], 400, "not a workspace path")
                self.assertEqual(get("/api/download?" + urlencode({"path": SHELF + "/photo.png"}))[1]("Content-Type"), "application/octet-stream")
                app.files = None
                self.assertEqual(get(preview["preview"]["src"])[0], 404, "no workspace files configured")
            finally:
                server.shutdown()
                worker.join()

    def test_previews_can_always_be_sent(self):
        notebook = (b'{"cells": [{"cell_type": "markdown", "source": "a\\ud800b"}, {"cell_type": "code", "source": ["x\\udfff"],'
                    b' "outputs": [{"output_type": "stream", "text": "\\udc80"}, {"output_type": "error", "ename": "E\\ud83d"},'
                    b' {"output_type": "execute_result", "data": {"text/plain": ["\\ud83d\\ude00 ok"]}}]}]}')
        path = self.put("lone.ipynb", notebook)
        preview = self.tree.preview(path)
        json.dumps(preview, ensure_ascii=False).encode("utf-8")
        self.assertEqual(preview["download"], "/api/download?path=%21files%2Flone.ipynb")
        cells = preview["preview"]["cells"]
        self.assertEqual([cells[0]["text"], cells[1]["text"], cells[1]["outputs"]],
                         ["a\ufffdb", "x\ufffd", ["\ufffd", "E\ufffd", "\U0001f600 ok"]])
        # Table bytes are decoded with replacement, so a surrogate's UTF-8 form cannot reach a cell.
        table = self.preview("lone.csv", b"a,\xed\xa0\x80\n")
        self.assertEqual(table["rows"], [["a", "\ufffd\ufffd\ufffd"]])
        json.dumps(table, ensure_ascii=False).encode("utf-8")

    def test_names_that_cannot_be_sent_are_not_listed(self):
        for name in ("notes.csv", "caf\u00e9.png", "a b"):
            self.assertTrue(listable(name), name)
        for name in (".hidden", "a\\b", "tab\tname", "del\x7f", "byte\udcff.csv"):
            self.assertFalse(listable(name), name)

    def test_copy_stops_at_the_declared_length(self):
        source, target = io.BytesIO(b"x" * 100), io.BytesIO()
        copy_bytes(source, target, 10, chunk=4)
        self.assertEqual((target.getvalue(), source.tell()), (b"x" * 10, 10))
        copy_bytes(io.BytesIO(b"short"), target, 50)
        self.assertEqual(target.getvalue(), b"x" * 10 + b"short")

    def test_a_file_that_grows_after_validation_is_sent_at_its_accepted_length(self):
        self.put("photo.png", self.PNG)
        self.put("data.bin", b"0123456789")
        app = Desk(Catalog(self.root, "lib_test"), [], HERE / "public", "Test", self.files, workspace_id="test-workspace")
        for method in ("image", "download"):
            opener = getattr(app.files, method)

            @contextlib.contextmanager
            def growing(path, opener=opener):
                with opener(path) as (name, size, handle):
                    with open(self.files / name, "ab") as grow:
                        grow.write(b"\0" * 300000)
                    yield name, size, handle

            setattr(app.files, method, growing)
        handler = make_handler(app, {"127.0.0.1"})
        handler.log_message = lambda *_: None
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                for url, expected in (("/api/image?path=%21files%2Fphoto.png", self.PNG),
                                      ("/api/download?path=%21files%2Fdata.bin", b"0123456789")):
                    with socket.create_connection(("127.0.0.1", server.server_port)) as conn:
                        conn.sendall(f"GET {url} HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n".encode())
                        response = b""
                        while chunk := conn.recv(65536):
                            response += chunk
                    head, body = response.split(b"\r\n\r\n", 1)
                    self.assertIn(b"Content-Length: %d" % len(expected), head)
                    self.assertEqual(body, expected, url)
            finally:
                server.shutdown()
                worker.join()


if __name__ == "__main__":
    unittest.main()
