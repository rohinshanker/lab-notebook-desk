import http.client
import json
import random
import tempfile
import threading
import unicodedata
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote

from catalog import (ELLIPSIS, SEARCH_HITS, SEARCH_QUERY_CHARS, SEARCH_SNIPPETS, SEARCH_TERMS, SNIPPET_CHARS, SNIPPET_LEAD,
                     Catalog, SearchText, block_texts, search_terms, sections_for)
from desk import Desk, make_handler

PROJECT = "lib_Search"


def text(line):
    return {"type": "text", "text": line}


def note(key, title, *parts):
    return {"id": key, "name": title, "folder": {"api_identifier": PROJECT},
            "entryDays": [{"date": "2026-01-02", "title": "Day heading", "note": {"noteParts": list(parts)}}]}


def joined(snippet):
    return "".join(part["text"] for part in snippet)


def marked(snippet):
    return [part["text"] for part in snippet if part["match"]]


class SearchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.catalog = Catalog(self.root, PROJECT, recheck_seconds=0)

    def save(self, record):
        (self.root / (record["id"] + ".json")).write_text(json.dumps(record))

    def hit(self, query, key):
        return next(hit for hit in self.catalog.search(query)["hits"] if hit["id"] == key)

    def test_query_bounds(self):
        for query in (None, "", " \t\n\u3000 ", "x" * (SEARCH_QUERY_CHARS + 1), " ".join("x" * (SEARCH_TERMS + 1))):
            with self.assertRaises(ValueError, msg=repr(query)):
                self.catalog.search(query)
        self.assertEqual(search_terms("  Cell \n\tCOUNT  cell "), ("Cell COUNT cell", ["cell", "count"]))
        self.assertEqual(search_terms("x" * SEARCH_QUERY_CHARS)[1], ["x" * SEARCH_QUERY_CHARS])
        self.assertEqual(len(search_terms(" ".join("x" * SEARCH_TERMS))[0].split()), SEARCH_TERMS)
        # The length bound counts the normalized query: NFKC can lengthen or shorten it.
        self.assertEqual(search_terms("\u3392" * 66)[0], "MHz" * 66)
        with self.assertRaises(ValueError):
            search_terms("\u3392" * 67)
        self.assertEqual(search_terms("x" + " " * 300 + "y")[0], "x y")
        self.assertEqual(self.catalog.search("anything"), {"query": "anything", "hits": [], "total": 0, "truncated": False})

    def test_one_term_and_every_term_required(self):
        self.save(note("etr_Both", "Plate log", text("Count the colonies on each plate.")))
        self.save(note("etr_One", "Media log", text("Pour the colonies medium.")))
        self.assertEqual({hit["id"] for hit in self.catalog.search("colonies")["hits"]}, {"etr_Both", "etr_One"})
        both = self.catalog.search("COLONIES plate")
        self.assertEqual([hit["id"] for hit in both["hits"]], ["etr_Both"])
        hit = both["hits"][0]
        self.assertEqual((hit["title"], hit["kind"], hit["titleMatch"], hit["matches"]), ("Plate log", "Note", False, 3))
        self.assertEqual(both["query"], "COLONIES plate")
        # A term may match the title while another matches the text.
        self.assertEqual([hit["id"] for hit in self.catalog.search("media pour")["hits"]], ["etr_One"])
        # Repeating a term does not count its matches twice.
        self.assertEqual(self.hit("plate PLATE", "etr_Both")["matches"], 2)

    def test_terms_are_literal_text(self):
        self.save(note("etr_Literal", "Patterns", text("Use a.*b and (x+)? here.")))
        self.save(note("etr_Other", "Other", text("Use aXXb and xx here.")))
        for query in ("a.*b", "(x+)?", "a.*b (x+)?"):
            self.assertEqual([hit["id"] for hit in self.catalog.search(query)["hits"]], ["etr_Literal"], query)
        self.assertEqual(marked(self.hit("(x+)?", "etr_Literal")["snippets"][0]), ["(x+)?"])
        self.assertEqual(self.catalog.search("[a-z]")["total"], 0)

    def test_case_and_compatibility_equivalence(self):
        self.save(note("etr_Units", "Units", text("Add 5 \u00b5L of BUFFER to the Stra\u00dfe tube.")))
        for query in ("5 \u03bcl", "\uff22\uff35\uff26\uff26\uff25\uff32", "strasse", "STRASSE", "\u039cL"):
            self.assertEqual(self.catalog.search(query)["total"], 1, query)
        self.assertEqual(marked(self.hit("strasse", "etr_Units")["snippets"][0]), ["Stra\u00dfe"])
        # Micro sign and Greek mu find each other; a snippet shows the character the record has.
        self.assertEqual(marked(self.hit("\u03bcl", "etr_Units")["snippets"][0]), ["\u00b5L"])
        self.save(note("etr_Mu", "Mu", text("Take 2 \u03bcg.")))
        self.assertEqual(marked(self.hit("\u00b5g", "etr_Mu")["snippets"][0]), ["\u03bcg"])

    def test_snippets_show_the_records_own_characters(self):
        self.save(note("etr_Power", "Power", text("Dilute to 10\u00b2 cells.")))
        for query in ("10\u00b2", "102"):
            snippet = self.hit(query, "etr_Power")["snippets"][0]
            self.assertEqual(snippet, [{"text": "Dilute to ", "match": False}, {"text": "10\u00b2", "match": True},
                                       {"text": " cells.", "match": False}], query)
        self.save(note("etr_Ligature", "Ligature", text("An of\ufb01ce stock")))
        self.assertEqual(marked(self.hit("office", "etr_Ligature")["snippets"][0]), ["of\ufb01ce"])
        snippet = self.hit("fi", "etr_Ligature")["snippets"][0]
        self.assertEqual((marked(snippet), joined(snippet)), (["\ufb01"], "An of\ufb01ce stock"))
        # A match beside an expanded character cuts right at that character.
        self.save(note("etr_Beside", "Beside", text("x\ufb01\u00b2abc \u2474end")))
        self.assertEqual(self.hit("abc", "etr_Beside")["snippets"][0][:2],
                         [{"text": "x\ufb01\u00b2", "match": False}, {"text": "abc", "match": True}])
        self.assertEqual(marked(self.hit("2abc", "etr_Beside")["snippets"][0]), ["\u00b2abc"])
        self.assertEqual(marked(self.hit("1)e", "etr_Beside")["snippets"][0]), ["\u2474e"])
        # Whitespace runs, NBSP and tabs included, collapse to one space; NFC keeps the look.
        self.save(note("etr_Spaces", "Spaces", text("a\u00a0\u00a0b\t\tc caf\u0065\u0301")))
        self.assertEqual(joined(self.hit("b c", "etr_Spaces")["snippets"][0]), "a b c caf\u00e9")
        self.assertEqual(marked(self.hit("caf\u00e9", "etr_Spaces")["snippets"][0]), ["caf\u00e9"])
        # Text is folded per character on both sides, so it always finds itself, even
        # where NFKC of a whole string would compose across characters.
        self.save(note("etr_Jamo", "Jamo", text("\u3131\u314f mark")))
        self.assertEqual(marked(self.hit("\u3131\u314f", "etr_Jamo")["snippets"][0]), ["\u3131\u314f"])

    def test_positions_survive_length_changing_case_maps(self):
        line = "\u00df\u0130\u00dfx gro\u00dfe Stra\u00dfe then buffer, \u0390 and BUFFER"
        self.save(note("etr_Grow", "Grow", text(line)))
        snippet = self.hit("buffer", "etr_Grow")["snippets"][0]
        self.assertEqual(joined(snippet), line)
        self.assertEqual(marked(snippet), ["buffer", "BUFFER"])
        self.assertEqual(marked(self.hit("stra\u00dfe", "etr_Grow")["snippets"][0]), ["Stra\u00dfe"])
        self.assertEqual(marked(self.hit("\u03b9\u0308\u0301", "etr_Grow")["snippets"][0]), ["\u0390"])
        # A term matching inside one character's folding marks that whole character, once.
        snippet = self.hit("s", "etr_Grow")["snippets"][0]
        self.assertEqual(joined(snippet), line)
        self.assertEqual(marked(snippet), ["\u00df", "\u00df", "\u00df", "S", "\u00df"])
        self.assertEqual(marked(self.hit("i\u0307", "etr_Grow")["snippets"][0]), ["\u0130"])

    def test_astral_characters_before_a_match(self):
        line = "\U0001d11e score \U0001f600\U0001f600 then glucose"
        self.save(note("etr_Astral", "Astral", text(line)))
        snippet = self.hit("glucose", "etr_Astral")["snippets"][0]
        self.assertEqual(snippet, [{"text": "\U0001d11e score \U0001f600\U0001f600 then ", "match": False},
                                   {"text": "glucose", "match": True}])

    def test_title_only_match_and_no_hits(self):
        self.save(note("etr_Title", "Glycerol stocks", text("Nothing else here.")))
        self.assertEqual(self.catalog.search("glycerol")["hits"],
                         [{"id": "etr_Title", "title": "Glycerol stocks", "kind": "Note", "titleMatch": True,
                           "matches": 1, "snippets": []}])
        self.assertEqual(self.catalog.search("glycerol absent"),
                         {"query": "glycerol absent", "hits": [], "total": 0, "truncated": False})

    def test_hit_cap(self):
        for n in range(SEARCH_HITS + 2):
            self.save(note(f"etr_Cap{n:03d}", f"Cap {n:03d}", text("shared word")))
        result = self.catalog.search("shared")
        self.assertEqual((len(result["hits"]), result["total"], result["truncated"]), (SEARCH_HITS, SEARCH_HITS + 2, True))
        self.assertEqual(result["hits"][-1]["id"], f"etr_Cap{SEARCH_HITS - 1:03d}")
        exact = self.catalog.search("cap 000")
        self.assertEqual((exact["total"], exact["truncated"]), (1, False))

    def test_snippet_cap_and_document_order(self):
        self.save(note("etr_Many", "Many", *(text(f"line {n} names the marker") for n in range(SEARCH_SNIPPETS + 3))))
        hit = self.hit("marker", "etr_Many")
        self.assertEqual(hit["matches"], SEARCH_SNIPPETS + 3)
        self.assertEqual([joined(s) for s in hit["snippets"]], [f"line {n} names the marker" for n in range(SEARCH_SNIPPETS)])

    def test_snippet_edges(self):
        filler = "".join(chr(ord("a") + n % 26) for n in range(400)).replace("e", "-")
        self.save(note("etr_Edges", "Edges", text("start" + filler[:300]), text(filler[:300] + "final"),
                       text(filler[:100] + "middle" + filler[:300])))
        head, tail, middle = self.hit("start", "etr_Edges")["snippets"][0], self.hit("final", "etr_Edges")["snippets"][0], \
            self.hit("middle", "etr_Edges")["snippets"][0]
        self.assertEqual(head, [{"text": "start", "match": True}, {"text": filler[:SNIPPET_CHARS - 5] + ELLIPSIS, "match": False}])
        # At the end of the text the window takes more lead, so it still spans SNIPPET_CHARS.
        self.assertEqual(tail, [{"text": ELLIPSIS + filler[300 - SNIPPET_CHARS + 5:300], "match": False},
                                {"text": "final", "match": True}])
        self.assertEqual(middle, [{"text": ELLIPSIS + filler[100 - SNIPPET_LEAD:100], "match": False},
                                  {"text": "middle", "match": True},
                                  {"text": filler[:SNIPPET_CHARS - SNIPPET_LEAD - 6] + ELLIPSIS, "match": False}])
        self.save(note("etr_Short", "Short", text("only gel here")))
        self.assertEqual(self.hit("gel", "etr_Short")["snippets"], [[{"text": "only ", "match": False},
                                                                     {"text": "gel", "match": True},
                                                                     {"text": " here", "match": False}]])

    def test_windows_merge_never_overlap_and_never_split_a_match(self):
        gap = "-" * 30
        far = "-" * 400
        self.save(note("etr_Windows", "Windows", text(f"pick {gap} pick{far}pick")))
        first, second = self.hit("pick", "etr_Windows")["snippets"]
        self.assertEqual(marked(first), ["pick", "pick"])
        self.assertEqual(marked(second), ["pick"])
        line = f"pick {gap} pick{far}pick"
        self.assertTrue(line.startswith(joined(first).rstrip(ELLIPSIS)))
        self.assertTrue(line.endswith(joined(second).lstrip(ELLIPSIS)))
        # A match straddling the window's end starts the next window instead, right where the first ended.
        straddle = "x" * (SNIPPET_CHARS - 2) + "tick" + "y" * 10
        self.save(note("etr_Straddle", "Straddle", text("tick" + straddle[4:])))
        first, second = self.hit("tick", "etr_Straddle")["snippets"]
        self.assertEqual(first, [{"text": "tick", "match": True}, {"text": "x" * (SNIPPET_CHARS - 6) + ELLIPSIS, "match": False}])
        self.assertEqual(second, [{"text": ELLIPSIS, "match": False}, {"text": "tick", "match": True},
                                  {"text": "y" * 10, "match": False}])
        # Matches overlapping each other across a window's end are split there, never
        # inside the match that reaches furthest, and the next window marks the rest.
        self.save(note("etr_Chain", "Chain", text("zz" + "-" * 150 + "abcdefghi" + "-" * 20)))
        first, second = self.hit("zz abcdef b efghi", "etr_Chain")["snippets"]
        self.assertEqual((marked(first), joined(first)[-7:]), (["zz", "abcdef"], "abcdef" + ELLIPSIS))
        self.assertEqual(second, [{"text": ELLIPSIS, "match": False}, {"text": "ghi", "match": True},
                                  {"text": "-" * 20, "match": False}])
        # A single match longer than a window stays whole.
        long_term = "q" * (SNIPPET_CHARS + 20)
        self.save(note("etr_Long", "Long", text("lead " + long_term + " trail")))
        self.assertEqual(marked(self.hit(long_term, "etr_Long")["snippets"][0]), [long_term])

    def test_overlapping_and_adjacent_matches(self):
        self.save(note("etr_Overlap", "Overlap", text("abc abab buffer")))
        self.assertEqual(marked(self.hit("ab bc", "etr_Overlap")["snippets"][0]), ["abc", "abab"])
        self.assertEqual(marked(self.hit("buf buffer", "etr_Overlap")["snippets"][0]), ["buffer"])
        self.assertEqual(self.hit("ab bc", "etr_Overlap")["matches"], 4)

    def test_ordering(self):
        self.save(note("etr_B", "Beta", text("enzyme enzyme enzyme")))
        self.save(note("etr_A2", "alpha", text("enzyme")))
        self.save(note("etr_A1", "Alpha", text("enzyme")))
        self.save(note("etr_T", "Enzyme stock", text("none")))
        self.save(note("etr_C", "Gamma", text("enzyme enzyme enzyme")))
        self.assertEqual([hit["id"] for hit in self.catalog.search("enzyme")["hits"]],
                         ["etr_T", "etr_B", "etr_C", "etr_A1", "etr_A2"])

    def test_searched_text_is_what_the_reader_shows(self):
        table = {"name": "Plate map", "columnLabels": ["Well", "Volume"], "rowLabels": ["first", "second"],
                 "table": [[{"text": "A1"}, {"text": "=B9*2", "cachedValue": "8400"}],
                           [{"text": "A2", "mergeColSpan": 2}, {"text": "hidden by merge"}],
                           [{"text": "A3"}, {"text": "=B9*3"}]]}
        record = note("etr_Table", "Table", text("Before"), {"type": "table", "table": table}, text("After"))
        self.save(record)
        self.assertEqual(list(block_texts(sections_for(record))),
                         ["2026-01-02 \u00b7 Day heading", "Before", "Plate map", "Well", "Volume", "first", "A1", "8400",
                          "second", "A2", "", "A3", "After"])
        for query in ("plate map", "volume", "second", "8400", "a3", "after", "day heading", "2026-01-02"):
            self.assertEqual(self.catalog.search(query)["total"], 1, query)
        # Formula sources, merged-away cells and unsaved formulas are not shown text.
        for query in ("=b9*2", "hidden", "=b9*3"):
            self.assertEqual(self.catalog.search(query)["total"], 0, query)

    def test_wording_the_desk_writes_is_not_searched(self):
        self.save({"id": "seq_Plasmid", "name": "Plasmid map", "folder": {"api_identifier": PROJECT}})
        parts = note("etr_Parts", "Parts", text("plain line"),
                     {"type": "note_linked_object", "item": {"name": "Freezer box 7"}},
                     {"type": "note_linked_object", "item": {}},
                     {"type": "external_file"}, {"type": "table", "table": {"name": "Empty"}})
        parts["entryDays"].insert(0, {"note": {"noteParts": [text("undated day")]}})
        self.save(parts)
        self.save({"id": "prt_Steps", "name": "Steps protocol", "folder": {"api_identifier": PROJECT},
                   "description": "About it.", "materials": [{"name": "Salt"}],
                   "steps": [{"text": "Wash phase", "level": "HEADER"}, {"text": "Rinse twice", "image": {"id": "x"},
                                                                       "time_seconds": 90}]})
        for query in ("benchling", "original", "sequence", "embedded", "available", "entry", "description",
                      "materials", "record"):
            self.assertEqual(self.catalog.search(query)["total"], 0, query)
        self.assertEqual([hit["id"] for hit in self.catalog.search("steps")["hits"]], ["prt_Steps"])
        self.assertTrue(self.hit("steps", "prt_Steps")["titleMatch"])
        for query, key in (("freezer box", "etr_Parts"), ("linked object", "etr_Parts"), ("timer 90", "prt_Steps"),
                           ("wash phase", "prt_Steps"), ("undated", "etr_Parts")):
            self.assertEqual([hit["id"] for hit in self.catalog.search(query)["hits"]], [key], query)
        steps = self.root / "prt_Steps.json"
        self.assertEqual(list(block_texts(sections_for(json.loads(steps.read_text())))),
                         ["About it.", "Salt", "Wash phase", "Rinse twice", "Timer \u00b7 90 s"])
        # The reader still gets every line and title, as plain strings.
        document = json.loads(json.dumps(self.catalog.document("seq_Plasmid")))
        self.assertEqual(document["sections"][0]["title"], "Sequence record")
        self.assertEqual(document["sections"][0]["lines"], ["Open the original in Benchling for the sequence and annotations."])
        lines = self.catalog.document("etr_Parts")["sections"][1]["lines"]
        self.assertEqual(lines[2:], ["Linked object \u00b7 See Benchling original",
                                     "Embedded content available in the Benchling original.",
                                     "Table available in the Benchling original."])

    def test_unreadable_layout_and_inactive_records(self):
        self.save(dict(note("etr_Broken", "Broken layout"), entryDays=[{"note": None}]))
        self.save(dict(note("etr_Elsewhere", "Broken elsewhere"), folder={"api_identifier": "lib_Other"}))
        with self.assertLogs(level="WARNING") as logs:
            result = self.catalog.search("broken")
        self.assertEqual([(hit["id"], hit["snippets"]) for hit in result["hits"]], [("etr_Broken", [])])
        self.assertEqual(logs.output, ["WARNING:root:Leaving out links and text of unreadable local snapshot etr_Broken.json (TypeError)"])

    def test_unreadable_text_keeps_the_record_and_its_links(self):
        link = {"link": [{"start": 0, "end": 4, "data": {"url": "https://benchling.com/s/etr_Target/edit"}}]}
        self.save({"id": "prt_Odd", "name": "Odd materials", "folder": {"api_identifier": PROJECT},
                   "materials": [{"name": 42}], "steps": [{"text": "See the target", "formats": link}]})
        self.save(note("etr_Target", "Target", text("linked here")))
        with self.assertLogs(level="WARNING") as logs:
            index = self.catalog.index()
        self.assertEqual(logs.output, ["WARNING:root:Leaving out text of unreadable local snapshot prt_Odd.json (TypeError)"])
        self.assertIn("prt_Odd", [item["id"] for item in index])
        self.assertEqual([hit["id"] for hit in self.catalog.search("odd")["hits"]], ["prt_Odd"])
        self.assertEqual(self.catalog.search("target")["total"], 1)
        self.assertEqual([item["id"] for item in self.catalog.document("etr_Target")["linkedFrom"]], ["prt_Odd"])

    def test_text_is_built_once_and_rebuilt_when_a_record_changes(self):
        self.save(note("etr_Kept", "Kept", text("steady words")))
        self.save(note("etr_Edit", "Edit", text("first version")))
        self.assertEqual(self.catalog.search("first")["total"], 1)
        kept = self.catalog._records["etr_Kept"][4]
        self.save(note("etr_Edit", "Edit", text("second version, longer")))
        self.assertEqual(self.catalog.search("first")["total"], 0)
        self.assertEqual([hit["id"] for hit in self.catalog.search("second")["hits"]], ["etr_Edit"])
        self.assertIs(self.catalog._records["etr_Kept"][4], kept)
        (self.root / "etr_Edit.json").unlink()
        self.assertEqual(self.catalog.search("second")["total"], 0)
        # Within the recheck interval the scan, and so the text, is reused.
        cached = Catalog(self.root, PROJECT, recheck_seconds=3600)
        self.assertEqual(cached.search("steady")["total"], 1)
        self.save(note("etr_Late", "Late", text("steady again")))
        self.assertEqual(cached.search("steady")["total"], 1)
        cached.index(refresh=True)
        self.assertEqual(cached.search("steady")["total"], 2)

    def test_counts_and_marks_match_a_plain_scan(self):
        rng = random.Random(1205)
        alphabet = "ab \u00df\u0130S\u0390\u00b2\ufb01\u00a0\U0001f600"
        for _ in range(400):
            lines = ["".join(rng.choice(alphabet) for _ in range(rng.randint(0, 30))) for _ in range(rng.randint(0, 3))]
            record = SearchText("t", lines)
            shown = [" ".join(line.split()) for line in lines if line.split()]
            self.assertEqual(record.segments, shown)
            folded = ["".join(unicodedata.normalize("NFKC", char).casefold() for char in line) for line in shown]
            self.assertEqual(record.folded, "\n".join(folded))
            for term in ("a", "ab", "s", "ss", "bs", "i\u0307", "\u03b9\u0308\u0301", "2", "fi", "if"):
                self.assertEqual(record.count(term), "\n".join(folded).count(term) + "t".count(term), (lines, term))
                self.assertEqual(record.holds(term), term in "\n".join(folded) or term in "t")
                # Lines this short fit one window each, so the snippets mark exactly the characters whose
                # folding holds an occurrence of the term.
                expected = []
                for line, low in zip(shown, folded):
                    origin = [i for i, char in enumerate(line) for _ in unicodedata.normalize("NFKC", char).casefold()]
                    hits, at = set(), low.find(term)
                    while at >= 0:
                        hits.update(origin[at:at + len(term)])
                        at = low.find(term, at + len(term))
                    if hits:
                        expected.append(sorted(hits))
                got = []
                for snippet in record.snippets([term]):
                    at, chars = 0, []
                    for part in snippet:
                        size = len(part["text"])
                        chars += range(at, at + size) if part["match"] else []
                        at += size
                    got.append(chars)
                self.assertEqual(got, expected[:SEARCH_SNIPPETS], (lines, term))


class SearchRouteTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        (root / "public").mkdir()
        (root / "snapshots").mkdir()
        (root / "snapshots" / "etr_Route.json").write_text(json.dumps(note("etr_Route", "Route note", text("Spin at 4 \u00b0C."))))
        self.app = Desk(Catalog(root / "snapshots", PROJECT), [], root / "public")

    def test_api(self):
        self.assertEqual(self.app.api("/api/search", {"q": ["spin"]})["total"], 1)
        for query in ({}, {"q": ["   "]}):
            with self.assertRaises(ValueError):
                self.app.api("/api/search", query)

    def test_a_lone_surrogate_never_breaks_an_answer(self):
        snapshots = self.app.catalog.root
        (snapshots / "prt_Damaged.json").write_text(json.dumps(
            {"id": "prt_Damaged", "name": "Damaged list", "folder": {"api_identifier": PROJECT},
             "materials": [{"name": "spin marker\ud800"}]}))
        status, _, body = self.get("/api/search?q=spin")
        self.assertEqual((status, body["total"]), (200, 2))
        damaged = next(hit for hit in body["hits"] if hit["id"] == "prt_Damaged")
        self.assertEqual(joined(damaged["snippets"][0]), "spin marker\ufffd")
        self.assertEqual([hit["id"] for hit in self.get("/api/search?q=damaged")[2]["hits"]], ["prt_Damaged"])
        self.assertEqual(self.get("/api/search?q=" + quote("marker\ufffd"))[2]["total"], 1)

    def get(self, path):
        if not hasattr(self, "port"):
            handler = make_handler(self.app, {"127.0.0.1"})
            handler.log_message = lambda *_: None
            server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
            worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
            worker.start()
            self.addCleanup(server.server_close)
            self.addCleanup(worker.join)
            self.addCleanup(server.shutdown)
            self.port = server.server_port
        conn = http.client.HTTPConnection("127.0.0.1", self.port)
        try:
            conn.request("GET", path, headers={"Host": "127.0.0.1"})
            response = conn.getresponse()
            return response.status, response.getheader("Content-Type"), json.loads(response.read())
        finally:
            conn.close()

    def test_status_codes(self):
        status, kind, body = self.get("/api/search?q=" + quote("4 \u00b0c spin"))
        self.assertEqual((status, kind), (200, "application/json; charset=utf-8"))
        self.assertEqual((body["query"], body["total"], body["hits"][0]["id"]), ("4 \u00b0c spin", 1, "etr_Route"))
        for path in ("/api/search", "/api/search?q=", "/api/search?q=%20%20",
                     "/api/search?q=" + "x" * (SEARCH_QUERY_CHARS + 1),
                     "/api/search?q=" + "+".join("x" * (SEARCH_TERMS + 1))):
            self.assertEqual(self.get(path)[0::2], (400, {"error": "Bad Request"}), path)
        self.assertEqual(self.get("/api/search?q=absent")[2]["hits"], [])


if __name__ == "__main__":
    unittest.main()
