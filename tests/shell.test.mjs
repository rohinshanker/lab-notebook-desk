import assert from "node:assert/strict";
import { test } from "node:test";

import { dropIndex, fitTabs, hashFor, moreLabel, movedLabel, promote, PROTOCOLS_PAGE, routeFor } from "../public/desk.js";
import { formatTimestamp, listingStatus } from "../public/explorer.js";
import { markReturn, returnEntry } from "../public/file-types.js";
import { formatTimestamp as readerTimestamp } from "../public/reader.js";

test("Explorer's status bar counts saved records in Benchling folders and files in Workspace files", () => {
  assert.equal(listingStatus({ project: "Lab", folders: 8, documents: 6, total: 102 }), "8 folders, 6 documents · 102 saved records in Lab");
  assert.equal(listingStatus({ project: "Lab", folders: 1, documents: 1, total: 1 }), "1 folder, 1 document · 1 saved record in Lab");
  assert.equal(listingStatus({ folders: 0, documents: 0, total: 0 }), "0 folders, 0 documents · 0 saved records");
  assert.equal(listingStatus({ project: "Lab", folders: 1, documents: 2 }), "1 folder, 2 files");
  assert.equal(listingStatus({ project: "Lab", folders: 0, documents: 1, total: null }), "0 folders, 1 file");
});

test("Explorer timestamps use the reader's local YYYY-MM-DD HH:MM form", () => {
  for (const value of ["2026-11-14T03:26:53Z", "2026-12-02T14:19:01.5+00:00", "2026-11-20T15:04:05-08:00"]) {
    assert.match(formatTimestamp(value), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.equal(formatTimestamp(value), readerTimestamp(value));
  }
  for (const value of ["2026-11-28", "", "2026-13-99T99:99:99Z", "soon"]) assert.equal(formatTimestamp(value), value);
});

test("Back to Explorer traverses only to the entry Explorer stamped and this page was just pushed from", () => {
  const href = "http://127.0.0.1:8874/explorer.html?path=Files";
  const entry = (key, state) => ({ key, getState: () => state });
  const explorer = entry("a", { explorerReturn: href });
  const nav = (navigationType, from, previous = explorer) => ({
    activation: { navigationType, from }, currentEntry: { index: 1 }, entries: () => [previous, entry("b")],
  });
  assert.equal(returnEntry(nav("push", explorer), href), explorer);
  assert.equal(returnEntry(nav("push", explorer), href + "&item=x"), null, "stamped for another address");
  for (const type of ["reload", "traverse", "replace"]) assert.equal(returnEntry(nav(type, explorer), href), null, type);
  assert.equal(returnEntry(nav("push", null), href), null, "first page in this frame");
  assert.equal(returnEntry(nav("push", entry("z")), href), null, "came from an entry that is not the previous one");
  assert.equal(returnEntry(nav("push", explorer, entry("a", undefined)), href), null, "not stamped");
  const first = { activation: { navigationType: "push", from: explorer }, currentEntry: { index: 0 }, entries: () => [entry("b")] };
  assert.equal(returnEntry(first, href), null, "no previous entry");
  for (const missing of [undefined, null, {}, { activation: null, currentEntry: { index: 1 } }]) assert.equal(returnEntry(missing, href), null);

  let stamped = null;
  markReturn({ updateCurrentEntry: (options) => (stamped = options) }, href);
  assert.deepEqual(stamped, { state: { explorerReturn: href } });
  assert.doesNotThrow(() => markReturn(undefined, href));
});

// Tab overflow: the strip is order[0..shown), the rest the list. Each tab is 10
// wide; the overflow button needs 5 while the list holds tabs.
const room = (width) => (order, count) => count * 10 + (count < order.length ? 5 : 0) <= width;
const pinned = (tab) => tab === "E" || tab === "F";

test("#protocols opens a reader tab on the Protocols group and keeps that address", () => {
  const base = "http://127.0.0.1:9/index.html";
  assert.deepEqual(routeFor("/#protocols", base), { kind: "reader", url: "reader.html#protocols", id: null, shell: true });
  assert.deepEqual(routeFor("reader.html#protocols", base), { kind: "reader", url: PROTOCOLS_PAGE, id: null, shell: false });
  assert.equal(hashFor("reader", null, PROTOCOLS_PAGE), "#protocols");
  assert.equal(hashFor("reader", null, "reader.html"), "#reader");
  assert.equal(hashFor("reader", "a", PROTOCOLS_PAGE), "#doc/a", "a record wins over the page");
});

test("promote moves a listed tab to the end of the strip and leaves strip tabs alone", () => {
  const order = ["E", "F", "a", "b", "c"];
  assert.deepEqual(promote(order, 3, "c"), { order: ["E", "F", "a", "c", "b"], shown: 4 });
  assert.deepEqual(promote(order, 3, "a"), { order, shown: 3 });
  assert.deepEqual(order, ["E", "F", "a", "b", "c"]);
});

test("fitTabs lists the least recently used tab first and never Explorer, Figure Creator or the active tab", () => {
  const used = (tab) => ({ a: 3, b: 1, c: 2, d: 4 })[tab] || 0;
  assert.deepEqual(fitTabs(["E", "F", "a", "b", "c", "d"], 6, { pinned, active: "d", used, fits: room(45) }),
    { order: ["E", "F", "a", "d", "c", "b"], shown: 4 });
  assert.deepEqual(fitTabs(["E", "F", "a", "b"], 4, { pinned, active: "b", used, fits: room(10) }),
    { order: ["E", "F", "b", "a"], shown: 3 }, "pinned and active stay even when they alone overflow");
});

test("after a refresh ties go leftmost first, and tabs return from the top of the list while they fit", () => {
  assert.deepEqual(fitTabs(["E", "F", "a", "b", "c"], 5, { pinned, active: "c", used: () => 0, fits: room(35) }),
    { order: ["E", "F", "c", "b", "a"], shown: 3 });
  const order = ["E", "F", "a", "b", "c"];
  assert.deepEqual(fitTabs(order, 2, { pinned, active: "E", used: () => 0, fits: room(45) }), { order, shown: 4 });
  assert.deepEqual(fitTabs(order, 2, { pinned, active: "E", used: () => 0, fits: room(50) }), { order, shown: 5 });
  assert.equal(moreLabel(1), "1 more open tab");
  assert.equal(moreLabel(3), "3 more open tabs");
});

// Tab reorder: strip tabs side by side from x = 0, with these widths.
const boxes = (...widths) => widths.map((width, i) => ({ left: widths.slice(0, i).reduce((sum, w) => sum + w, 0), width }));

test("a dragged tab passes a neighbour once its leading edge crosses that neighbour's middle", () => {
  const strip = boxes(50, 100, 100, 100); // 0-50, 50-150, 150-250, 250-350
  assert.equal(dropIndex(strip, 1, 50), 1, "at rest");
  assert.equal(dropIndex(strip, 1, 100), 1, "its right edge on the next tab's middle");
  assert.equal(dropIndex(strip, 1, 100.5), 2);
  assert.equal(dropIndex(strip, 1, 201), 3, "several neighbours in one move");
  assert.equal(dropIndex(strip, 1, 999), 3, "never past the strip's last tab");
  assert.equal(dropIndex(strip, 3, 200), 3, "its left edge on the previous tab's middle");
  assert.equal(dropIndex(strip, 3, 199.5), 2);
  assert.equal(dropIndex(strip, 3, 99), 1);
  assert.equal(dropIndex(strip, 3, -999), 0, "to the strip's start when nothing is pinned");
});

test("a dragged tab never goes before the first closable tab, and holds still at a crossing whatever the widths", () => {
  const strip = boxes(50, 50, 100, 100);
  assert.equal(dropIndex(strip, 3, -999, 2), 2);
  assert.equal(dropIndex(strip, 2, -999, 2), 2);
  // Wide tab 1 passes narrow tab 2 (middle 160) at left > 60; in the new order tab 2 rests at 50-70 (middle 60).
  const before = boxes(50, 100, 20, 100);
  const after = boxes(50, 20, 100, 100);
  assert.equal(dropIndex(before, 1, 60), 1);
  assert.equal(dropIndex(before, 1, 61), 2);
  assert.equal(dropIndex(after, 2, 61), 2, "the same position does not send it back");
  assert.equal(dropIndex(after, 2, 59), 1);
  assert.equal(movedLabel("Buffer", 3, 5), "Buffer moved to position 3 of 5");
});

import * as D from "../public/desk.js";

test("launcher filters preserve folder paths, combine predicates and count before capping", () => {
  const body = {documents: [{id: "a", title: "Alpha", kind: "Note"}], index: [
    {id: "a", folders: ["Shelf", "Nested"]}, {id: "b", title: "Beta", kind: "Protocol", folders: ["Shelf"]},
    {id: "c", title: "Alpha two", kind: "Note", folders: null}, {id: "d", title: "Old", folders: [null, 4, "Shelf"]}, null]};
  const {headers} = D.libraryHeaders(body);
  assert.deepEqual(headers[0].folders, ["Shelf", "Nested"]);
  assert.deepEqual(headers[2].folders, []);
  assert.deepEqual(headers[3].folders, ["Shelf"]);
  const filter = (term, options, limit) => D.filterDocuments(headers, term, options, limit);
  assert.deepEqual(filter("", {kind: "Note"}), {matches: [headers[0], headers[2]], total: 2});
  assert.deepEqual(filter("", {folder: JSON.stringify(["Shelf"])}).matches, [headers[0], headers[1], headers[3]]);
  assert.deepEqual(filter("ALPHA", {kind: "Note", folder: JSON.stringify(["Shelf", "Nested"])}).matches, [headers[0]]);
  assert.equal(filter("beta", {kind: "Note"}).total, 0);
  assert.equal(filter("A", {kind: "Note"}, 1).total, 2);
  assert.equal(filter("", {}, 0).matches.length, 0);
  assert.equal(filter("b", {}).matches[0].id, "b");
  assert.equal(D.findDocuments(headers, " ").length, 0);
  assert.deepEqual(D.libraryHeaders(null), {headers: [], featured: 0});
});

test("folder subtree matching respects whole segments and encoded separators", () => {
  const headers = [
    {id: "a", title: "A", folders: ["Shelf", "Nested"]},
    {id: "b", title: "B", folders: ["Shelf two"]},
    {id: "c", title: "C", folders: ["Shelf / Nested"]},
    {id: "d", title: "D"},
  ];
  const found = folder => D.filterDocuments(headers, "", {folder}).matches.map(header => header.id);
  assert.deepEqual(found(JSON.stringify(["Shelf"])), ["a"]);
  assert.deepEqual(found(JSON.stringify(["Shelf", "Nested"])), ["a"]);
  assert.deepEqual(found(JSON.stringify(["Shelf / Nested"])), ["c"]);
  assert.deepEqual(found("broken"), []);
  assert.deepEqual(found("null"), []);
  assert.deepEqual(found("[4]"), []);
});
