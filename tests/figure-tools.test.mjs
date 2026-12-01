import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import { figureTools } from "../public/figure-tools.js";
import { hashFor, restoreTabs, routeFor } from "../public/desk.js";

const base = "http://127.0.0.1:8874/";
const home = { kind: "figures", url: "figures.html", id: null, shell: true };
const pinned = [{ kind: "explorer", url: "explorer.html" }, { kind: "figures", url: "figures.html" }];

test("registered editors have unique stable routes, pages and local artwork", () => {
  for (const key of ["id", "page"]) assert.equal(new Set(figureTools.map(tool => tool[key])).size, figureTools.length);
  for (const tool of figureTools) {
    assert.match(tool.id, /^[a-z0-9-]+$/);
    for (const path of [tool.page, tool.icon]) assert.ok(existsSync(new URL("../public/" + path, import.meta.url)));
    const hash = "#figures/" + tool.id;
    assert.equal(hashFor("figures", null, tool.page), hash);
    assert.deepEqual(routeFor(hash, base), { ...home, url: tool.page });
    assert.deepEqual(routeFor(tool.page, base), { ...home, url: tool.page, shell: false });
  }
  assert.deepEqual(routeFor("#cycler", base), routeFor("#figures/pcr-cycle", base));
  assert.deepEqual(routeFor("#figures/removed-tool", base), home);
  assert.deepEqual(routeFor("#figures", base), home);
  assert.equal(hashFor("figures", null, "figures.html"), "#figures");
  assert.equal(routeFor("https://other.invalid/cycler.html", base), null);
});

test("restore always pins both tabs, converting old cyclers without duplicating them", () => {
  for (const raw of [null, "{", "null", "[]"]) assert.deepEqual(restoreTabs(raw, base), pinned);
  const saved = [
    { kind: "reader", url: "reader.html#doc/demo", label: "My note", docKind: "Note" },
    { kind: "cycler", url: "cycler.html?run=2" }, { kind: "cycler", url: "explorer.html" },
    { kind: "figures", url: "explorer.html" }, { kind: "explorer", url: "explorer.html?path=g" },
  ];
  const expected = [{kind:"explorer",url:"explorer.html?path=g"}, {kind:"figures",url:"cycler.html"}, saved[0]];
  assert.deepEqual(restoreTabs(JSON.stringify(saved), base), expected);
  assert.deepEqual(restoreTabs(JSON.stringify(expected), base), expected);
});
