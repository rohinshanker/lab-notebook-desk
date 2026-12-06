import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { routeFor } from "../public/desk.js";
import * as E from "../public/explorer.js";
import { clearReturn, isPlainClick, isReturnNavigation, markReturn, returnEntry, traverseBack, watchReturn } from "../public/file-types.js";

const HREF = "http://127.0.0.1:8874/explorer.html?path=Files";
const TYPES = "http://127.0.0.1:8874/file-types.html?from=%2Fexplorer.html%3Fpath%3DFiles";

/** A Navigation API stand-in whose current entry holds `state`. */
function fakeNavigation() {
  const nav = Object.assign(new EventTarget(), {
    state: undefined, writes: 0,
    currentEntry: { getState: () => nav.state },
    updateCurrentEntry({ state }) {
      if (state === undefined) throw new TypeError("Required member is undefined.");
      nav.state = state;
      nav.writes += 1;
    },
  });
  return nav;
}

/** A watched File types link in a fake frame; `navigate()` defaults to the link taking this frame to File types. */
function watched() {
  const nav = fakeNavigation();
  const link = Object.assign(new EventTarget(), { href: TYPES });
  const win = Object.assign(new EventTarget(), { location: { href: HREF } });
  watchReturn(nav, link, win);
  return {
    nav, link, win,
    stamp: () => nav.state?.explorerReturn ?? null,
    navigate(change = {}) {
      nav.dispatchEvent(Object.assign(new Event("navigate"), { navigationType: "push", destination: { url: TYPES, sameDocument: false }, downloadRequest: null, sourceElement: link, ...change }));
    },
  };
}

test("Explorer stamps its entry when this frame's navigate event comes from the File types link", () => {
  const w = watched();
  w.navigate();
  assert.equal(w.stamp(), HREF, "click or Enter, in whichever task the engine fires navigate");
});

test("a navigation the link did not start never stamps, even right after a plain click on it", () => {
  const w = watched();
  for (const [why, sourceElement] of [["no source element (typed, scripted, or no sourceElement support)", null], ["left out", undefined], ["another element", new EventTarget()]]) {
    w.link.dispatchEvent(Object.assign(new Event("click", { cancelable: true }), { button: 0 }));
    w.navigate({ sourceElement });
    assert.equal(w.stamp(), null, why);
  }
  for (const [why, change] of [
    ["another address", { destination: { url: TYPES + "&q=x", sameDocument: false } }],
    ["same document", { destination: { url: TYPES, sameDocument: true } }],
    ["replace", { navigationType: "replace" }],
    ["download", { downloadRequest: "types.html" }],
  ]) {
    w.navigate(change);
    assert.equal(w.stamp(), null, why);
  }
});

test("an aborted navigation, Explorer's next navigation and every showing clear the stamp", () => {
  const w = watched();
  for (const [why, clear] of [
    ["navigateerror", () => w.nav.dispatchEvent(new Event("navigateerror"))],
    ["pageshow", () => w.win.dispatchEvent(new Event("pageshow"))],
    ["next navigation", () => w.navigate({ sourceElement: null, destination: { url: HREF + "&item=x", sameDocument: true } })],
  ]) {
    w.navigate();
    assert.equal(w.stamp(), HREF);
    clear();
    assert.equal(w.stamp(), null, why);
  }
  const writes = w.nav.writes;
  w.win.dispatchEvent(new Event("pageshow"));
  assert.equal(w.nav.writes, writes, "an unstamped entry is not written");
});

test("Navigation API refusals mean no stamp, never an error", () => {
  const refuse = () => { throw new DOMException("not fully active", "InvalidStateError"); };
  assert.doesNotThrow(() => markReturn({ updateCurrentEntry: refuse }, HREF));
  assert.doesNotThrow(() => clearReturn({ currentEntry: { getState: () => ({ explorerReturn: HREF }) }, updateCurrentEntry: refuse }));
  assert.doesNotThrow(() => clearReturn({ currentEntry: null }));
  assert.doesNotThrow(() => clearReturn(undefined));
  assert.doesNotThrow(() => watchReturn(undefined, new EventTarget(), new EventTarget()));
  assert.equal(returnEntry({ activation: { navigationType: "push", from: { key: "a" } }, currentEntry: { index: 1 }, entries: refuse }, HREF), null);
});

test("helpers: plain clicks, return navigations and a superseded traversal", async () => {
  assert.equal(isPlainClick({ button: 0 }), true);
  for (const change of [{ defaultPrevented: true }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    assert.equal(isPlainClick({ button: 0, ...change }), false, JSON.stringify(change));
  }
  assert.equal(isReturnNavigation({ navigationType: "push", destination: { url: TYPES, sameDocument: false }, downloadRequest: null }, TYPES), true);
  const rejected = [];
  const record = (reason) => rejected.push(reason);
  process.on("unhandledRejection", record);
  const keys = [];
  try {
    const abort = () => Promise.reject(new DOMException("superseded", "AbortError"));
    traverseBack({ traverseTo: (key) => (keys.push(key), { committed: abort(), finished: abort() }) }, { key: "a" });
    await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    process.off("unhandledRejection", record);
  }
  assert.deepEqual(keys, ["a"]);
  assert.deepEqual(rejected, []);
});

test("formatTimestamp shows the instant in the zone it is given, across midnight", () => {
  const late = "2026-11-21T03:30:00Z";
  assert.equal(E.formatTimestamp(late, "America/Los_Angeles"), "2026-11-20 19:30", "evening the day before");
  assert.equal(E.formatTimestamp(late, "Asia/Tokyo"), "2026-11-21 12:30");
  assert.equal(E.formatTimestamp(late, "UTC"), "2026-11-21 03:30");
  assert.equal(E.formatTimestamp("2026-11-20T23:30:00.250-08:00", "UTC"), "2026-11-21 07:30", "an offset is honoured");
  assert.equal(E.formatTimestamp("2026-11-21T00:00:00+00:00", "UTC"), "2026-11-21 00:00", "midnight is 00, not 24");
  assert.match(E.formatTimestamp(late), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, "the viewer's own zone by default");
  for (const value of ["2026-11-28", "", "2026-13-99T99:99:99Z", "soon"]) assert.equal(E.formatTimestamp(value, "Asia/Tokyo"), value);
});

test("folderLink gives the desk's route inside the desk and this page's form alone, and both round-trip", () => {
  const page = "http://127.0.0.1:9/explorer.html?path=Old&item=Old%2Fx#here";
  for (const path of ["Protocols/A%2FB", "!files/Analysis", "!files", ""]) {
    const desk = E.folderLink(path, page, true);
    assert.equal(desk, "http://127.0.0.1:9/#files/" + path);
    const route = routeFor(desk, "http://127.0.0.1:9/");
    assert.equal(route.kind, "explorer");
    assert.equal(new URL(route.url, "http://127.0.0.1:9/").searchParams.get("path") || "", path, "the desk opens Explorer there");
    const alone = new URL(E.folderLink(path, page, false));
    assert.deepEqual([alone.pathname, alone.searchParams.get("path") || "", alone.hash], ["/explorer.html", path, ""]);
  }
  assert.equal(E.folderLink("", page, false), "http://127.0.0.1:9/explorer.html");
});

test("copyText uses the Clipboard API, else the copy command, and says whether either worked", async () => {
  const calls = [];
  const fakeDocument = (result) => {
    const focused = { focus: () => calls.push("refocus") };
    return {
      activeElement: focused,
      body: { append: (area) => calls.push(["append", area.value, area.readOnly, area.className]) },
      createElement: (tag) => ({ tag, select: () => calls.push("select"), remove: () => calls.push("remove") }),
      execCommand: (command) => { calls.push(command); if (result instanceof Error) throw result; return result; },
    };
  };
  const writes = [];
  assert.equal(await E.copyText("http://x/", fakeDocument(true), { writeText: async (text) => writes.push(text) }), true);
  assert.deepEqual([writes, calls], [["http://x/"], []], "the API alone");
  const refuse = { writeText: async () => { throw new DOMException("Denied", "NotAllowedError"); } };
  assert.equal(await E.copyText("http://x/", fakeDocument(true), refuse), true);
  assert.deepEqual(calls.splice(0), [["append", "http://x/", true, "ex-visually-hidden"], "select", "copy", "remove", "refocus"]);
  assert.equal(await E.copyText("http://x/", fakeDocument(false), undefined), false, "no API, the command refused");
  assert.equal(await E.copyText("http://x/", fakeDocument(new Error("unsupported")), {}), false, "the command throws");
  assert.deepEqual(calls.splice(0).filter((call) => call === "remove" || call === "refocus"), ["remove", "refocus", "remove", "refocus"]);
});

describe("folder tree state", () => {
  const folder = (path, name = path) => ({ type: "folder", name, path });
  const doc = (path) => ({ type: "document", name: path, label: path, path });
  const ROOT = [folder("A"), folder("E"), doc("r1")];
  const loaded = (entries) => ({ status: "loaded", entries });
  const rowsOf = (rows) => rows.map((row) => row.type === "item"
    ? `${"  ".repeat(row.level - 1)}${row.entry.path} ${row.posinset}/${row.setsize}${row.expanded === null ? "" : row.expanded ? " open" : " closed"}`
    : `${"  ".repeat(row.level - 1)}(${row.status}${row.error ? ": " + row.error : ""})`);

  test("treeRows lists expanded folders' children depth first with levels and set positions", () => {
    const children = new Map([["A", loaded([folder("A/B"), doc("a1")])], ["A/B", loaded([doc("b1")])]]);
    const expanded = new Map([["A", ""], ["A/B", "A"]]);
    assert.deepEqual(rowsOf(E.treeRows(ROOT, expanded, children)), [
      "A 1/3 open", "  A/B 1/2 open", "    b1 1/1", "  a1 2/2", "E 2/3 closed", "r1 3/3",
    ]);
    const rows = E.treeRows(ROOT, expanded, children);
    assert.deepEqual(rows[2].parents, ["A", "A/B"]);
    assert.deepEqual(rows[0].parents, []);
    assert.deepEqual(rowsOf(E.treeRows(ROOT, new Map(), children)), ["A 1/3 closed", "E 2/3 closed", "r1 3/3"], "collapsed folders hide cached children");
  });

  test("treeRows shows one status line while an expanded folder has no children to show", () => {
    const expanded = new Map([["A", ""], ["E", ""]]);
    const lines = (a) => rowsOf(E.treeRows(ROOT, expanded, new Map([["A", a], ["E", loaded([])]]))).filter((row) => row.includes("("));
    assert.deepEqual(lines({ status: "loading", slow: false }), ["  (empty)"], "a load that is not slow yet shows nothing");
    assert.deepEqual(lines({ status: "loading", slow: true }), ["  (loading)", "  (empty)"]);
    assert.deepEqual(lines({ status: "error", error: "Down." }), ["  (error: Down.)", "  (empty)"]);
    assert.deepEqual(rowsOf(E.treeRows(ROOT, new Map([["A", ""]]), new Map())), ["A 1/3 open", "E 2/3 closed", "r1 3/3"], "not requested yet");
    assert.deepEqual(rowsOf(E.treeRows([], expanded, new Map())), []);
  });

  test("treeRows never expands a folder inside itself", () => {
    const children = new Map([["A", loaded([folder("A")])]]);
    assert.deepEqual(rowsOf(E.treeRows([folder("A")], new Map([["A", ""]]), children)), ["A 1/1 open", "  A 1/1 closed"]);
  });

  test("arrowAction: Right expands, then enters; Left collapses, then climbs", () => {
    const children = new Map([["A", loaded([folder("A/B"), doc("a1")])], ["A/B", loaded([])]]);
    const items = (expanded) => E.treeRows(ROOT, new Map(expanded), children).filter((row) => row.type === "item");
    const closed = items([]);
    assert.equal(E.arrowAction(closed, 0, "ArrowRight").expand.entry.path, "A");
    assert.equal(E.arrowAction(closed, 0, "ArrowLeft"), null, "a closed top-level folder");
    assert.equal(E.arrowAction(closed, 2, "ArrowRight"), null, "a document");
    assert.equal(E.arrowAction(closed, 2, "ArrowLeft"), null, "a top-level document");
    const open = items([["A", ""], ["A/B", "A"]]);
    assert.deepEqual(E.arrowAction(open, 0, "ArrowRight"), { move: 1 });
    assert.equal(E.arrowAction(open, 0, "ArrowLeft").collapse.entry.path, "A");
    assert.equal(E.arrowAction(open, 1, "ArrowRight"), null, "an open folder with no children");
    assert.equal(E.arrowAction(open, 1, "ArrowLeft").collapse.entry.path, "A/B");
    assert.deepEqual(E.arrowAction(open, 2, "ArrowLeft"), { move: 0 }, "a nested document climbs to its folder");
    const loadingA = E.treeRows(ROOT, new Map([["A", ""]]), new Map()).filter((row) => row.type === "item");
    assert.equal(E.arrowAction(loadingA, 0, "ArrowRight"), null, "children not shown yet");
    assert.equal(E.arrowAction(open, -1, "ArrowRight"), null);
    assert.equal(E.arrowAction(open, 0, "ArrowDown"), null);
  });

  test("expanded folders are stored by path and parent; bad storage forgets them quietly", () => {
    const data = new Map();
    const storage = E.safeStorage(() => ({ getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }));
    const expanded = new Map([["A", ""], ["A/B", "A"], ["__proto__", ""]]);
    E.writeExpanded(storage, "k", expanded);
    assert.deepEqual([...E.readExpanded(storage, "k")], [...expanded]);
    for (const text of [null, "", "{", "[]", "5", '"x"', "null"]) {
      data.set("k", text);
      assert.deepEqual([...E.readExpanded(storage, "k")], [], String(text));
    }
    data.set("k", JSON.stringify({ A: "", B: 3, C: null }));
    assert.deepEqual([...E.readExpanded(storage, "k")], [["A", ""]], "only string parents");
    const refuse = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
    assert.deepEqual([...E.readExpanded(E.safeStorage(() => refuse), "k")], []);
    assert.doesNotThrow(() => E.writeExpanded(E.safeStorage(() => refuse), "k", expanded));
  });

  test("safeStorage reads and writes, and turns every refusal into null or a forgotten write", () => {
    const data = new Map();
    const store = E.safeStorage(() => ({ getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }));
    assert.equal(store.setItem("k", "1"), undefined);
    assert.equal(store.getItem("k"), "1");
    assert.equal(store.getItem("missing"), null);
    const deny = () => { throw new DOMException("The operation is insecure.", "SecurityError"); };
    for (const [why, open] of [
      ["the storage getter throws", deny], ["no storage", () => null],
      ["every call throws", () => ({ getItem: deny, setItem: deny })],
    ]) {
      const refused = E.safeStorage(open);
      assert.equal(refused.getItem("k"), null, why);
      assert.equal(refused.setItem("k", "1"), undefined, why);
    }
  });

  test("inView is false only inside an inert part of a same-origin page above", () => {
    const top = { frameElement: null };
    const framedIn = (parent, inert) => ({ frameElement: { closest: (selector) => (selector === "[inert]" && inert ? {} : null) }, parent });
    assert.equal(E.inView(top), true, "a page on its own");
    assert.equal(E.inView(framedIn(top, false)), true, "the desk's active tab");
    assert.equal(E.inView(framedIn(top, true)), false, "a background desk tab");
    assert.equal(E.inView(framedIn(framedIn(top, true), false)), false, "inside a frame of a background tab");
    assert.equal(E.inView({ frameElement: null, parent: framedIn(top, true) }), true, "a cross-origin parent hides its frame element");
  });

  test("folderChain lists the folders between the listing and an address item", () => {
    assert.deepEqual(E.folderChain("", "Protocols/prt_Example1"), ["Protocols"]);
    assert.deepEqual(E.folderChain("", "!files/Analysis/notebook.ipynb"), ["!files", "!files/Analysis"]);
    assert.deepEqual(E.folderChain("!files", "!files/Analysis/notebook.ipynb"), ["!files/Analysis"]);
    assert.deepEqual(E.folderChain("Protocols", "Protocols/prt_1"), [], "a direct child");
    assert.deepEqual(E.folderChain("", "A%2FB/C%25D/etr_1"), ["A%2FB", "A%2FB/C%25D"], "encoded slashes and percents stay inside one name");
    for (const [why, folder, item] of [
      ["a sibling with a longer name", "Alpha", "Alphabet/x"], ["the folder itself", "Alpha", "Alpha"],
      ["another branch", "Alpha/Beta", "Alpha/x"], ["above the folder", "Alpha/Beta", "Alpha"],
      ["no item", "", ""], ["an empty name", "", "a//b"], ["a leading slash", "", "/a"], ["a trailing slash", "", "a/"],
      ["not text", "", 5], ["no folder", null, "a/b"],
    ]) assert.equal(E.folderChain(folder, item), null, why);
  });

  test("pruneExpanded drops only the folders their parent no longer lists", () => {
    const expanded = new Map([["A", ""], ["Gone", ""], ["A/B", "A"], ["A/Old", "A"]]);
    assert.deepEqual([...E.pruneExpanded(expanded, "", ROOT)], [["A", ""], ["A/B", "A"], ["A/Old", "A"]]);
    assert.deepEqual([...E.pruneExpanded(expanded, "A", [folder("A/B"), doc("A/Old")])], [["A", ""], ["Gone", ""], ["A/B", "A"]], "a document is not a folder");
    assert.deepEqual([...E.pruneExpanded(expanded, "Z", [])], [...expanded]);
  });
});