import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceStorageKey } from "../public/workspace-storage.js";

test("clean workspaces use independent browser keys while legacy desks retain their state", () => {
  assert.equal(workspaceStorageKey("tabs"), "tabs");
  const previous = globalThis.document;
  const meta = { content: "office" };
  try {
    globalThis.document = { querySelector: () => meta };
    assert.equal(workspaceStorageKey("tabs"), "desk-workspace:office:tabs");
    meta.content = "bench";
    assert.equal(workspaceStorageKey("tabs"), "desk-workspace:bench:tabs");
    meta.content = "";
    assert.equal(workspaceStorageKey("tabs"), "tabs");
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});
