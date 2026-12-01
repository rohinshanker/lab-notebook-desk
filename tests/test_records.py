"""Synthetic setup, import, source validation and session transport checks."""

import json
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

import desk
from catalog import Catalog, sections_for, source_url
from records import checked_record, fetch_record, store_record, target
from workspace import create_workspace, setup_workspace


def sample():
    return {"id": "etr_Test", "name": "Inventory", "folder": {"api_identifier": "lib_Test"},
            "editURL": "/member/f/etr_Test-inventory/edit",
            "entryDays": [{"title": "Shelves", "note": {"noteParts": [{"type": "text", "text": "Box A"}]}}]}


class Workflow(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.config = self.root / "desk.json"

    def cli(self, *args):
        stdout, stderr = StringIO(), StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            status = desk.main(["--config", str(self.config), *args])
        return status, stdout.getvalue() + stderr.getvalue()

    def test_setup_import_find_read_refresh(self):
        self.assertEqual(self.cli("setup", "--project", "Team A", "--project-id", "lib_Test")[0], 0)
        self.assertEqual(self.cli("setup", "--project", "Other")[0], 1)
        data = sample()
        source = self.root / "selected.json"
        source.write_text(json.dumps(data))
        self.assertIn("saved etr_Test", self.cli("import", str(source))[1])
        self.assertIn("unchanged", self.cli("import", str(source))[1])
        self.assertIn("Inventory", self.cli("find", "inventory")[1])
        self.assertIn("Box A", self.cli("read", "etr_Test")[1])
        data["name"] = "Inventory 2"
        source.write_text(json.dumps(data))
        self.assertEqual(self.cli("import", str(source))[0], 1)
        self.assertIn("saved etr_Test", self.cli("import", str(source), "--replace")[1])
        self.assertIn("Inventory 2", self.cli("read", "etr_Test")[1])
        data["folder"]["api_identifier"] = "lib_Different"
        source.write_text(json.dumps(data))
        self.assertEqual(self.cli("import", str(source), "--replace")[0], 1)
        self.assertEqual(json.loads(self.config.read_text())["project_id"], "lib_Test")
        self.assertIn("Inventory 2", self.cli("read", "etr_Test")[1])
        self.assertEqual(len(list((self.root / "snapshots").iterdir())), 1)

    def test_archive_wrong_id_missing_body_bad_project_and_layout(self):
        data = sample()
        for update in ({"archiveRecord": True}, {"folder": {"archiveRecord": 1}},
                       {"id": "../../secret"}, {"name": None}, {"entryDays": None},
                       {"entryDays": [{"title": "Broken"}]}):
            with self.subTest(update=update), self.assertRaises(ValueError):
                checked_record(dict(data, **update), "lib_Test")
        for obj, project, wanted in (([], "lib_Test", None), (data, "local_X", None),
                                     (data, "lib_Test", "etr_Another")):
            with self.assertRaises(ValueError):
                checked_record(obj, project, wanted)
        for key, extra in (("prt_Test", {"steps": []}), ("seq_Test", {})):
            self.assertEqual(checked_record(dict(data, id=key, **extra), "lib_Test"), key)

    def test_locks_failed_refresh_and_link_handling(self):
        folder = self.root
        data = sample()
        lock = folder / ".etr_Test.lock"
        lock.mkdir()
        with self.assertRaisesRegex(ValueError, "in progress"):
            store_record(folder, "lib_Test", data)
        lock.rmdir()
        store_record(folder, "lib_Test", data)
        saved = folder / "etr_Test.json"
        before = saved.read_bytes()
        with self.assertRaises(TypeError):
            store_record(folder, "lib_Test", dict(data, bad=object()), replace=True)
        self.assertEqual(list(folder.iterdir()), [saved])
        self.assertEqual(saved.read_bytes(), before)
        saved.unlink()
        saved.symlink_to(folder / "elsewhere")
        with self.assertRaisesRegex(ValueError, "linked"):
            store_record(folder, "lib_Test", data, replace=True)

    def test_setup_project_validation_and_separate_identity(self):
        with self.assertRaises(ValueError):
            setup_workspace(self.config, "Study", "../../outside")
        with self.assertRaises(ValueError):
            setup_workspace(self.config, "  ")
        cfg = setup_workspace(self.config, "First")
        self.assertTrue(cfg["project_id"].startswith("local_"))
        self.assertEqual(self.cli("pull", "https://benchling.com/a/etr_Test")[0], 1)
        path = create_workspace(desk.HERE, self.root / "second", "Second", "lib_Test")
        for bundled in ("docs/figure-creators.md", "public/figure-tools.js", "public/figures.html", "public/cycler.html"):
            self.assertTrue((path / bundled).is_file(), bundled)
        cfg2 = json.loads((path / "desk.json").read_text())
        self.assertNotEqual(cfg2["workspace_id"], cfg["workspace_id"])
        self.assertTrue((path / ".agents/skills/benchling-sign-in/SKILL.md").is_file())
        self.assertTrue((path / "tools/benchling_session.py").is_file())
        self.assertEqual(list((path / "snapshots").iterdir()), [])
        self.assertEqual(list((path / "files").iterdir()), [])
        for folder in ("files", "snapshots", ".git"):
            with self.assertRaises(ValueError):
                create_workspace(path, path / folder / "nested", "Duplicate")

    def test_project_links(self):
        url = "https://team.benchling.com/project/etr_Test-inventory/edit"
        self.assertEqual(target(url), ("https://team.benchling.com", "etr_Test"))
        self.assertEqual(target("https://TEAM.benchling.com:443/etr_Test"), ("https://team.benchling.com", "etr_Test"))
        self.assertEqual(source_url("/project"), "https://benchling.com/project")
        for bad in ("http://benchling.com/a/etr_Test", "https://benchling.com.evil.test/a/etr_Test",
                    "https://benchling.com@elsewhere.test/a/etr_Test", "https://user@benchling.com/etr_Test",
                    "https://benchling.com:8443/a/etr_Test", "/etr_Test", "https://benchling.com/etr_A/prt_B",
                    "https://benchling.com/a?next=etr_Test", "https://[bad", "https://benchling.com/abc\n/etr_Test"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                target(bad)

    def test_relative_note_link_preserves_the_source_tenant(self):
        note = sample()
        note["editURL"] = "https://lab.benchling.com/f/etr_Test"
        part = note["entryDays"][0]["note"]["noteParts"][0]
        part["formats"] = {"link": [{"start": 0, "end": 3, "data": {"url": "/f/etr_Box"}}]}
        line = sections_for(note)[0]["blocks"][0]
        self.assertEqual(line["links"][0]["url"], "https://lab.benchling.com/f/etr_Box")

    def test_authenticated_transport(self):
        # No browser or account is contacted by this unit test.
        url = "https://lab.benchling.com/member/etr_Test-inventory/edit"
        data = sample()
        with patch("records.subprocess.run", return_value=subprocess.CompletedProcess([], 0, json.dumps(data).encode(), b"")) as run:
            key, record = fetch_record(self.root, url)
            self.assertEqual(key, "etr_Test")
            self.assertEqual(record["editURL"], "https://lab.benchling.com" + data["editURL"])
            cmd = run.call_args.args[0]
            self.assertEqual(cmd[0], "playwright-cli")
            self.assertIn("/1/api/entries/etr_Test", cmd[-1])
            self.assertNotIn("session=", cmd[-1])
        for output, code in [(b"not JSON", 0), (b'{"id":"etr_Other"}', 0), (b"private detail", 1)]:
            with patch("records.subprocess.run", return_value=subprocess.CompletedProcess([], code, output, b"")), self.assertRaisesRegex(ValueError, "Could not read"):
                fetch_record(self.root, url)
        for err in (FileNotFoundError(), subprocess.TimeoutExpired("playwright-cli", 30)):
            with patch("records.subprocess.run", side_effect=err), self.assertRaisesRegex(ValueError, "unavailable"):
                fetch_record(self.root, url)

    def test_cli_pull_roundtrip(self):
        self.cli("setup", "--project", "Test", "--project-id", "lib_Test")
        with patch("desk.fetch_record", return_value=("etr_Test", sample())):
            self.assertIn("saved etr_Test", self.cli("pull", "https://benchling.com/example/etr_Test")[1])
        data = Catalog(self.root / "snapshots", "lib_Test").document("etr_Test")
        self.assertEqual(data["sections"][0]["lines"], ["Box A"])


if __name__ == "__main__":
    unittest.main()
