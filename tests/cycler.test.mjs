import assert from "node:assert/strict";
import { test } from "node:test";

import {
  STORAGE_KEY, commitStore, describeProgram, emptyDraft, formatDuration, holdStep, layout, openMenu, parseDuration, readStore,
  resolveOpen, startupLoad, validate, withEarlyEdits, writeStore,
} from "../public/cycler.js";

test("an empty program reserves the plot instead of filling it with END", () => {
  const diagram = layout(validate(emptyDraft()).program);
  assert.equal(diagram.end.w, 40);
  assert.ok(diagram.plot.right - diagram.plot.left > 500);
});

test("durations accept bare seconds, m:ss and h:mm:ss", () => {
  assert.equal(parseDuration("90"), 90);
  assert.equal(parseDuration(" 5 "), 5);
  assert.equal(parseDuration("1:30"), 90);
  assert.equal(parseDuration("0:01"), 1);
  assert.equal(parseDuration("1:00:00"), 3600);
  assert.equal(parseDuration("359999"), 359999);
  for (const bad of ["", "1:60", "1.5", "-5", "1234567", "1:2", "a", null, undefined]) assert.equal(parseDuration(bad), null, String(bad));
});

test("bare seconds and their canonical form give the same program", () => {
  const program = (time) => validate({ ...emptyDraft(), steps: [holdStep("95", time)] });
  const bare = program("90");
  assert.deepEqual(bare.errors, []);
  assert.deepEqual(bare.program, program("1:30").program);
  assert.equal(bare.program.steps[0].seconds, 90);
  assert.match(describeProgram(bare.program), /for 1:30\./);
  assert.equal(formatDuration(parseDuration("3725")), "1:02:05");
});

test("out-of-range seconds are rejected with the accepted formats named", () => {
  for (const time of ["0", "360000"]) {
    const { errors } = validate({ ...emptyDraft(), steps: [holdStep("95", time)] });
    assert.equal(errors.length, 1, time);
    assert.equal(errors[0].path, "steps.0.time");
    assert.match(errors[0].message, /seconds \(90\), m:ss \(1:30\) or h:mm:ss/);
  }
});

test("Forever ignores the time text", () => {
  const { errors, program } = validate({ ...emptyDraft(), steps: [holdStep("4", "", true)] });
  assert.deepEqual(errors, []);
  assert.equal(program.steps[0].forever, true);
});

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return { data, getItem: (key) => (key in data ? data[key] : null), setItem: (key, value) => { data[key] = value; } };
}

const program = (name) => ({ ...emptyDraft(), name, steps: [holdStep("95", "0:30")] });

test("each write starts from the saved list as stored at that moment", () => {
  const storage = memoryStorage();
  writeStore(storage, { draft: emptyDraft(), saved: { A: program("A") } });
  const loaded = readStore(storage).saved;
  commitStore(storage, emptyDraft(), loaded, (saved) => { saved.B = program("B"); });
  const edited = { ...emptyDraft(), lid: "104" };
  assert.equal(commitStore(storage, edited, loaded).error, null);
  assert.deepEqual(Object.keys(readStore(storage).saved), ["A", "B"], "a draft write keeps the stored list");
  commitStore(storage, edited, loaded, (saved) => { delete saved.A; });
  assert.deepEqual(Object.keys(readStore(storage).saved), ["B"]);
  assert.deepEqual(readStore(storage).draft, edited);
});

test("a store written by the previous version loads and rewrites unchanged", () => {
  const text = JSON.stringify({ draft: program("Draft"), saved: { "PCR 1": program("PCR 1"), "A:B": program("A:B") } });
  const storage = memoryStorage({ [STORAGE_KEY]: text });
  const { draft, saved } = readStore(storage);
  assert.deepEqual({ ...saved }, JSON.parse(text).saved);
  commitStore(storage, draft, saved);
  assert.equal(storage.data[STORAGE_KEY], text);
});

test("names such as __proto__ are ordinary saved programs", () => {
  const storage = memoryStorage();
  for (const name of ["__proto__", "constructor"]) {
    assert.equal(Object.hasOwn(readStore(storage).saved, name), false);
    commitStore(storage, emptyDraft(), readStore(storage).saved, (saved) => { saved[name] = program(name); });
  }
  const { saved } = readStore(storage);
  assert.deepEqual(Object.keys(saved), ["__proto__", "constructor"]);
  assert.equal(resolveOpen("saved:__proto__", saved).draft.name, "__proto__");
});

test("when storage refuses the read, nothing is changed or written", () => {
  const storage = memoryStorage();
  writeStore(storage, { draft: emptyDraft(), saved: { A: program("A"), B: program("B") } });
  const known = readStore(storage).saved;
  const before = storage.data[STORAGE_KEY];
  storage.getItem = () => { throw new Error("denied"); };
  assert.equal(readStore(storage).unavailable, true);
  const edited = { ...emptyDraft(), lid: "104" };
  for (const change of [undefined, (saved) => { saved.C = program("C"); }, (saved) => { delete saved.A; }]) {
    const result = commitStore(storage, edited, known, change);
    assert.equal(result.error, "Local storage is unavailable (denied).");
    assert.equal(result.saved, known);
  }
  assert.equal(storage.data[STORAGE_KEY], before, "stored text is byte-identical");
  assert.deepEqual(Object.keys(known), ["A", "B"]);
});

test("a refused first read writes nothing at load and says a reload retries", () => {
  const storage = memoryStorage();
  writeStore(storage, { draft: program("Unfinished"), saved: { A: program("A") } });
  assert.deepEqual(startupLoad(readStore(storage)), { message: "Edit values below; the diagram updates as you type.", persist: true, storageError: false });
  storage.getItem = () => { throw new Error("denied"); };
  assert.deepEqual(startupLoad(readStore(storage)), { message: "Local storage is unavailable (denied). Reload to try again.", persist: false, storageError: true });
  storage.getItem = () => "{";
  assert.equal(startupLoad(readStore(storage)).persist, true, "unreadable text is still replaced at once");
});

test("unreadable stored text after a good load is replaced from the known programs", () => {
  const storage = memoryStorage();
  writeStore(storage, { draft: emptyDraft(), saved: { A: program("A"), B: program("B") } });
  const known = readStore(storage).saved;
  storage.data[STORAGE_KEY] = "{not json";
  assert.equal(readStore(storage).unavailable, undefined);
  const edited = { ...emptyDraft(), lid: "104" };
  assert.equal(commitStore(storage, edited, known).error, null);
  assert.deepEqual(Object.keys(readStore(storage).saved), ["A", "B"], "the loaded programs are written back");
  assert.deepEqual(readStore(storage).draft, edited);
});

test("with no templates the Open menu offers saved programs only", () => {
  assert.deepEqual(openMenu(readStore(memoryStorage()).saved), { label: "Open a saved program", groups: [{ label: "Saved on this device", options: [] }] });
});

test("withEarlyEdits keeps what was typed into Name, Volume and Lid before the module ran", () => {
  const stored = { name: "Stored", volume: "20", lid: "105", steps: [{ kind: "hold", temp: "95", time: "0:30", forever: false }] };
  const field = (value, defaultValue = "") => ({ value, defaultValue });
  const untouched = { name: field(""), volume: field(""), lid: field("") };
  assert.equal(withEarlyEdits(stored, untouched), stored, "nothing typed keeps the stored draft itself");
  const typed = withEarlyEdits(stored, { name: field("Typed early"), volume: field("x"), lid: field("") });
  assert.deepEqual(typed, { ...stored, name: "Typed early", volume: "x" }, "typed text is kept as typed; validation reports it later");
  assert.equal(stored.name, "Stored", "the stored draft is not changed in place");
  assert.deepEqual(withEarlyEdits(stored, { name: field("A", "A"), volume: field("", "7"), lid: field("110") }), { ...stored, volume: "", lid: "110" },
    "only a value that differs from its default counts, including one cleared");
  assert.equal(withEarlyEdits(stored, {}), stored);
});
