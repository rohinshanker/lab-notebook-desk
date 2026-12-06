"""Synthetic setup, import, source validation and session transport checks."""

import json
import os
import subprocess
import tempfile
import time
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

import desk
from catalog import Catalog, cell_value, fixed_text, number_text, sections_for, source_url, table_evaluation, table_parts
from records import checked_record, fetch_record, store_record, target
from workspace import create_workspace, setup_workspace


def sample():
    return {"id": "etr_Test", "name": "Inventory", "folder": {"api_identifier": "lib_Test"},
            "editURL": "/member/f/etr_Test-inventory/edit",
            "entryDays": [{"title": "Shelves", "note": {"noteParts": [{"type": "text", "text": "Box A"}]}}]}


def evaluated(value, error=False):
    """One cell of a Benchling evaluation snapshot."""
    cell = {"value": {"type": "NUMBER" if type(value) in (int, float) else "STRING", "rawValue": value}, "locked": False}
    return dict(cell, error={"type": "Value error", "message": "Operator * does not support ''."}) if error else cell


class FormulaTables(unittest.TestCase):
    def test_formulas_show_the_evaluation_benchling_saved(self):
        eight = {"cachedValue": "8", "cachedTypedValue": {"type": "NUMBER", "rawValue": 8}}
        table = {"name": "Mix", "table": [
            [{"text": "10", "precision": 3}, {"text": "=A1/3", "precision": 2}, {"text": "=A1/3"}, {"text": "=A1*2"}],
            [{"text": ""}, {"text": "=A2*2", "precision": 4}, {"text": "=CONCATENATE(A1, \" µL\")"}, {"text": "=A2"}],
            [{"text": "=A1", **eight}, {"text": "=A1", "precision": 2, **eight}, {"text": "="}, {"text": "=A1-A1"}],
            [{"text": "=A9*2", "precision": 2, **eight}, {"text": "=A9*3"}, {"text": "=A9"}, {"text": "#VALUE!"}]]}
        record = {"id": "prt_Mix", "noteRuntimeSnapshot": {"evaluationSnapshot": {"Mix": [
            [evaluated(10), evaluated(10 / 3), evaluated(10 / 3), evaluated(20)],
            [evaluated(""), evaluated("#VALUE!", error=True), evaluated("10 µL"), evaluated("")],
            [evaluated(10), evaluated(10), evaluated("="), evaluated(-0.0)],
            [evaluated("#VALUE!", error=True), evaluated(3, error=True), evaluated("#ERROR!"), evaluated("#VALUE!")]]}},
                  "steps": [{"table": table}]}
        section = sections_for(record)[0]
        self.assertEqual(section["lines"], ["10.000  |  3.33  |  3.3333333333  |  20", "  |  #VALUE!  |  10 µL  |  ", "10  |  10.00  |  =  |  0",
                                            "#VALUE!  |  #VALUE!  |  #ERROR!  |  #VALUE!"])
        block = section["blocks"][0]
        self.assertEqual([row["cells"] for row in block["rows"]], [
            [{"text": "10.000"}, {"text": "3.33", "formula": "=A1/3"}, {"text": "3.3333333333", "formula": "=A1/3"},
             {"text": "20", "formula": "=A1*2"}],
            [{"text": ""}, {"text": "#VALUE!", "formula": "=A2*2", "error": True},
             {"text": "10 µL", "formula": "=CONCATENATE(A1, \" µL\")"}, {"text": "", "formula": "=A2"}],
            [{"text": "10", "formula": "=A1"}, {"text": "10.00", "formula": "=A1"}, {"text": "="}, {"text": "0", "formula": "=A1-A1"}],
            [{"text": "#VALUE!", "formula": "=A9*2", "error": True}, {"text": "#VALUE!", "formula": "=A9*3", "error": True},
             {"text": "#ERROR!", "formula": "=A9", "error": True}, {"text": "#VALUE!"}]],
            "the evaluation outranks a differing cell cache, with or without a precision; a saved error never shows a number")
        self.assertNotIn("rawGrid", block, "nothing is left for the reader to compute")
        self.assertEqual(sections_for(record, calculator=True)[0]["blocks"][0]["rawGrid"][1], ["", "=A2*2", '=CONCATENATE(A1, " µL")', "=A2"])
        note = {"id": "etr_Mix", "noteRuntimeSnapshot": record["noteRuntimeSnapshot"],
                "entryDays": [{"note": {"noteParts": [{"type": "text", "text": "Mix"}, {"type": "table", "table": table}]}}]}
        self.assertEqual(sections_for(note)[0]["blocks"][1]["rows"], block["rows"], "notes read the same evaluation")

    def test_the_cell_cache_stands_in_for_a_missing_evaluation(self):
        nine = {"cachedValue": "9.999", "cachedTypedValue": {"type": "NUMBER", "rawValue": 9.999}}
        scientific = {"cachedValue": "1e+7", "cachedTypedValue": {"type": "SCIENTIFIC", "rawValue": 10000000}}
        table = {"name": "Mix", "table": [[{"text": "=A9", **nine}, {"text": "=A9", "precision": 1, **nine}, {"text": "=A9", "cachedValue": "ten"},
                                           {"text": "=A9", "precision": 2, **scientific}, {"text": "=A9", "cachedValue": "#VALUE!"},
                                           {"text": "=A9", "cachedValue": ""}, {"text": "1e7", "precision": 2, **scientific}]]}
        expected = [{"text": "9.999", "formula": "=A9"}, {"text": "10.0", "formula": "=A9"}, {"text": "ten", "formula": "=A9"},
                    {"text": "1e+7", "formula": "=A9"}, {"text": "#VALUE!", "formula": "=A9", "error": True},
                    {"text": "=A9 (formula, see original)", "formula": "=A9", "uncachedFormula": True}, {"text": "1e7"}]
        self.assertEqual(table_parts(table)[1]["rows"][0]["cells"], expected)
        typed = [[{"value": cell.get("cachedTypedValue", {"type": "STRING", "rawValue": 4})} for cell in table["table"][0]]]
        typed[0][2:6] = [{"value": {"type": "STRING", "rawValue": "ten"}}, typed[0][3], {"value": {"type": "NUMBER", "rawValue": True}},
                         {"value": {"type": "NUMBER", "rawValue": 2 ** 1100}}]
        self.assertEqual(table_parts(table, evaluation=typed)[1]["rows"][0]["cells"], expected,
                         "an evaluation without a usable result falls back to the cached text")
        unusable = {"value": {"type": "NUMBER", "rawValue": None}}
        self.assertEqual(table_parts(table, evaluation=[[unusable] * 7])[1]["rows"][0]["cells"], expected,
                         "an unusable evaluation leaves the whole cell cache in charge, its typed number first")
        uncached = {"name": "Mix", "table": [[{"text": "=A9", "precision": 2, "cachedTypedValue": {"type": "NUMBER", "rawValue": 8}},
                                              {"text": "=A9", "cachedTypedValue": {"type": "NUMBER", "rawValue": 8}}]]}
        for evaluation in (None, [[unusable] * 2]):
            self.assertEqual(table_parts(uncached, evaluation=evaluation)[1]["rows"][0]["cells"],
                             [{"text": "8.00", "formula": "=A9"}, {"text": "8", "formula": "=A9"}], "a typed cache needs no cached text")
        self.assertEqual(table_parts(uncached, evaluation=[[evaluated("ten")] * 2])[1]["rows"][0]["cells"],
                         [{"text": "ten", "formula": "=A9"}] * 2, "saved text outranks a cached number")
        twice = {"id": "prt_Twice", "noteRuntimeSnapshot": {"evaluationSnapshot": {"Mix": [[evaluated(2), evaluated(4)]]}},
                 "steps": [{"table": {"name": "Mix", "table": [[{"text": first}, {"text": "=A1*2"}]]}} for first in ("2", "3")]}
        unsaved = {"text": "=A1*2 (formula, see original)", "formula": "=A1*2", "uncachedFormula": True}
        self.assertEqual([block["rows"][0]["cells"][1] for block in sections_for(twice)[0]["blocks"]], [unsaved, unsaved],
                         "one saved evaluation cannot belong to two tables of the same name")
        days = {"id": "etr_Twice", "noteRuntimeSnapshot": twice["noteRuntimeSnapshot"], "entryDays": [
            {"note": {"noteParts": [{"type": "table", "table": step["table"]}]}} for step in twice["steps"]]}
        self.assertEqual([section["blocks"][0]["rows"][0]["cells"][1] for section in sections_for(days)], [unsaved, unsaved])
        once = dict(twice, steps=twice["steps"][:1])
        self.assertEqual(sections_for(once)[0]["blocks"][0]["rows"][0]["cells"][1], {"text": "4", "formula": "=A1*2"})

    def test_saved_error_results_are_marked_without_an_error_entry(self):
        results = ["#ERROR!", "#VALUE!", "#DIV/0!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#1", "# VALUE!", "#value!", "#VALUE! ", "ok #VALUE!", "#"]
        table = {"name": "T", "table": [[{"text": "=A9", "cachedValue": result} for result in results]]}
        cells = table_parts(table)[1]["rows"][0]["cells"]
        self.assertEqual([cell["text"] for cell in cells], results)
        self.assertEqual([cell.get("error", False) for cell in cells], [True] * 7 + [False] * 6)
        evaluation = [[{"value": {"type": "STRING", "rawValue": result}} for result in results]]
        self.assertEqual([cell.get("error", False) for cell in table_parts({"name": "T", "table": [[{"text": "=A9"}] * len(results)]},
                                                                           evaluation=evaluation)[1]["rows"][0]["cells"]], [True] * 7 + [False] * 6)
        self.assertEqual(table_parts({"table": [[{"text": "#VALUE!"}]]})[1]["rows"][0]["cells"], [{"text": "#VALUE!"}], "typed text is not an error")

    def test_unusable_evaluations_leave_formulas_for_the_reader(self):
        table = {"name": "Mix", "table": [[{"text": "2"}, {"text": "=A1*2", "precision": 1}, {"text": "=A1*3", "precision": 21}]]}
        expected = [{"text": "2"}, {"text": "=A1*2 (formula, see original)", "formula": "=A1*2", "uncachedFormula": True, "precision": 1},
                    {"text": "=A1*3 (formula, see original)", "formula": "=A1*3", "uncachedFormula": True}]
        good = [[evaluated(2), evaluated(4), evaluated(6)]]
        self.assertEqual(table_evaluation({"noteRuntimeSnapshot": {"evaluationSnapshot": {"Mix": good}}}, table), good)
        for snapshot in (None, "x", {}, {"evaluationSnapshot": "x"}, {"evaluationSnapshot": {"Other": good}},
                         {"evaluationSnapshot": {"Mix": "x"}}, {"evaluationSnapshot": {"Mix": good + good}},
                         {"evaluationSnapshot": {"Mix": [good[0][:2]]}}, {"evaluationSnapshot": {"Mix": ["abc"]}}):
            record = {"id": "prt_Mix", "noteRuntimeSnapshot": snapshot, "steps": [{"table": table}]}
            self.assertIsNone(table_evaluation(record, table), snapshot)
            block = sections_for(record)[0]["blocks"][0]
            self.assertEqual(block["rows"][0]["cells"], expected, snapshot)
            self.assertEqual((block["rawGrid"], block["calculator"]), ([["2", "=A1*2", "=A1*3"]], False))
        unnamed = {"table": table["table"], "name": ["Mix"]}
        self.assertIsNone(table_evaluation({"noteRuntimeSnapshot": {"evaluationSnapshot": {"Mix": good}}}, unnamed))
        self.assertIsNone(table_evaluation({"noteRuntimeSnapshot": {"evaluationSnapshot": {"Mix": [[]]}}}, {"name": "Mix", "table": ["x"]}))
        self.assertIsNone(table_evaluation({"noteRuntimeSnapshot": {"evaluationSnapshot": {"Mix": good}}}, {"name": "Mix", "table": None}))
        for kind, value in (("NUMBER", None), ("NUMBER", True), ("NUMBER", float("nan")), ("NUMBER", float("inf")), ("NUMBER", {"n": 1}),
                            ("NUMBER", [4]), ("SCIENTIFIC", 4), (None, 4)):
            cells = [[evaluated(2), {"value": {"type": kind, "rawValue": value}}, "not a cell"]]
            record = {"id": "prt_Mix", "noteRuntimeSnapshot": {"evaluationSnapshot": {"Mix": cells}}, "steps": [{"table": table}]}
            self.assertEqual(sections_for(record)[0]["blocks"][0]["rows"][0]["cells"], expected, repr((kind, value)))
        self.assertEqual(sections_for({"id": "prt_Mix", "noteRuntimeSnapshot": {"evaluationSnapshot": {"Mix": [[{}, {"value": 4}, None]]}},
                                       "steps": [{"table": table}]})[0]["blocks"][0]["rows"][0]["cells"], expected, "cells without a value")

    def test_saved_numbers_read_as_the_reader_computes_them(self):
        """The shared rows also bind sheet.js and reader.js (tests/reader.test.mjs), so both sources of a number read alike."""
        rows = json.loads((Path(__file__).parent / "number-display.json").read_text(encoding="utf-8"))
        self.assertGreater(min(len(rows["plain"]), len(rows["fixed"])), 15)
        for number, shown in rows["plain"]:
            self.assertEqual(number_text(float(number)), shown, number)
            self.assertEqual(cell_value({"text": "=A1"}, evaluated(float(number))), (shown, False), number)
        for number, decimals, shown in rows["fixed"]:
            self.assertEqual(fixed_text(float(number), decimals), shown, (number, decimals))
            self.assertEqual(cell_value({"text": "=A1", "precision": decimals}, evaluated(float(number))), (shown, False), (number, decimals))
        self.assertEqual([number_text(7), fixed_text(7, 2), number_text(2 ** 70), fixed_text(2 ** 70, 1)],
                         ["7", "7.00", "1.1805916207174113e+21", "1.1805916207174113e+21"], "integers read as the doubles a browser holds")
        self.assertEqual(cell_value({"text": "10", "precision": 2}, evaluated(10)), ("10.00", False), "a typed constant takes the precision")
        self.assertEqual(cell_value({"text": "10", "precision": 2}, evaluated("10")), ("10", False), "text keeps its text")
        self.assertEqual(cell_value({"text": "10", "precision": 2}), ("10", False), "no saved number to format")
        self.assertEqual(cell_value({"text": "10.0"}, evaluated(10)), ("10.0", False), "a typed constant stays as typed")
        for precision in (-1, 21, True, "3", 2.0, None):
            self.assertEqual(cell_value({"text": "=A1", "precision": precision}, evaluated(2.5)), ("2.5", False), repr(precision))
        self.assertEqual(cell_value({"text": "=A1", "cachedValue": ""}), (None, False))
        self.assertEqual(cell_value({"text": None, "cachedValue": None}), ("", False))
        self.assertEqual(cell_value({"text": "", "cachedValue": "kept"}), ("kept", False))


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

    def test_share_link_names_its_record_through_item_id(self):
        note = sample()
        part = note["entryDays"][0]["note"]["noteParts"][0]
        share = "https://benchling.com/s/prt-Share1?item_id=prt_Box&m=slm-x"
        part["formats"] = {"link": [{"start": 0, "end": 1, "data": {"url": share}},
                                    {"start": 1, "end": 2, "data": {"url": "https://benchling.com/s/prt-Share2?item_id=prt_Box-x"}}]}
        links = sections_for(note)[0]["blocks"][0]["links"]
        self.assertEqual(links[0], {"start": 0, "end": 1, "url": share, "record": "prt_Box"})
        self.assertNotIn("record", links[1])

    def test_documents_list_saved_records_that_link_to_them(self):
        def note(record_id, name, *urls, **updates):
            record = sample() | {"id": record_id, "name": name, "editURL": f"/member/f/{record_id}/edit"} | updates
            record["entryDays"][0]["note"]["noteParts"] = [
                {"type": "text", "text": "link", "formats": {"link": [{"start": 0, "end": 4, "data": {"url": url}}]}} for url in urls]
            (self.root / f"{record_id}.json").write_text(json.dumps(record))

        target = "https://team.benchling.com/member/f/etr_Test-inventory/edit"
        note("etr_Test", "Inventory", "https://team.benchling.com/member/f/etr_Beta/edit")
        note("etr_Beta", "Beta log", target, target, "https://team.benchling.com/x/etr_Beta/edit")
        note("etr_Alpha", "Alpha log", "https://team.benchling.com/s/etr-share?item_id=etr_Test")
        note("etr_Gone", "Archived log", target, archiveRecord={"id": 1})
        note("etr_Lost", "Unknown targets", "https://team.benchling.com/x/etr_Nowhere/edit", "https://team.benchling.com/x/etr_Gone/edit")
        catalog = Catalog(self.root, "lib_Test", 0)
        self.assertEqual(catalog.document("etr_Test")["linkedFrom"], [
            {"id": "etr_Alpha", "title": "Alpha log", "kind": "Note"}, {"id": "etr_Beta", "title": "Beta log", "kind": "Note"}])
        self.assertEqual(catalog.document("etr_Beta")["linkedFrom"], [{"id": "etr_Test", "title": "Inventory", "kind": "Note"}],
                         "both directions; the self-link is ignored")
        self.assertEqual(catalog.document("etr_Lost")["linkedFrom"], [])
        broken = sample() | {"id": "etr_Broken", "name": "Broken log", "entryDays": [{"note": None}]}
        (self.root / "etr_Broken.json").write_text(json.dumps(broken))
        with self.assertLogs(level="WARNING") as logs:
            self.assertIn("etr_Broken", [item["id"] for item in catalog.index(refresh=True)])
        self.assertEqual(logs.output, ["WARNING:root:Leaving out links and text of unreadable local snapshot etr_Broken.json (TypeError)"],
                         "an unreadable layout keeps its record, loses its links, and is named in one warning")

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


class SavedDate(unittest.TestCase):
    """`saved` is the date the snapshot was written in the server's own time zone."""

    def setUp(self):
        previous = os.environ.get("TZ")

        def restore():
            if previous is None:
                os.environ.pop("TZ", None)
            else:
                os.environ["TZ"] = previous
            time.tzset()

        self.addCleanup(restore)
        os.environ["TZ"] = "America/New_York"
        time.tzset()

    def test_saved_is_the_local_date_either_side_of_midnight(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            path = root / "etr_Saved.json"
            path.write_text(json.dumps({"id": "etr_Saved", "name": "Saved late", "folder": {"api_identifier": "lib_Dates"},
                                        "entryDays": []}), encoding="utf-8")
            # 03:30 UTC on the 21st is 22:30 on the 20th in New York; 05:30 UTC is 00:30 on the 21st.
            for instant, day in ((1795231800, "2026-11-20"), (1795239000, "2026-11-21")):
                os.utime(path, (instant, instant))
                self.assertEqual(Catalog(root, "lib_Dates").index()[0]["saved"], day)


if __name__ == "__main__":
    unittest.main()
