import assert from "node:assert/strict";
import * as C from "../public/cycler.js";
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

test("moves preserve target identity and reject new validation errors", async () => {
  const { moveStep, holdStep, gotoStep } = await import("../public/cycler.js");
  const d = { name: "P", volume: "", lid: "", steps: [holdStep("95", "10"), holdStep("60", "20"), gotoStep("1", "2"), holdStep("20", "10")] };
  assert.equal(moveStep(d, 0, 1).draft.steps[2].target, "1");
  assert.match(moveStep(d, 0, -1).error, /cannot move/);
  assert.match(moveStep(d, 0, 2).error, /cannot move/);
  assert.match(moveStep(d, 2, -1).error ?? "", /^$/);
  const one = { ...d, steps: [d.steps[0], gotoStep("1", "2")] };
  assert.match(moveStep(one, 0, 1).error, /Cannot move/);
  assert.equal(moveStep(d, 3, -1).draft.steps[3].target, "1");
  assert.equal(d.steps[0].temp, "95");
});


test("history keeps 50 independent snapshots and clears redo after an edit", async () => {
  const { createHistory } = await import("../public/cycler.js");
  const initial = { steps: [], name: "0" };
  const h = createHistory(initial);
  assert.equal(h.undo(), null);
  assert.equal(h.redo(), null);
  h.commit(initial);
  for (let i = 1; i <= 55; i++) h.commit({ ...initial, name: String(i) });
  assert.equal(h.undo().name, "54");
  assert.equal(h.redo().name, "55");
  h.undo(); h.commit({ ...initial, name: "new" });
  assert.equal(h.canRedo, false);
  for (let i = 0; i < 50; i++) assert.ok(h.undo());
  assert.equal(h.canUndo, false);
  assert.equal(initial.name, "0");
});


test("ramp estimate counts repeated returns and adjacent loops; old drafts use 3 °C/s", async () => {
  const { validate, estimateTime, holdStep: h, gotoStep: g } = await import("../public/cycler.js");
  const d = { name: "P", steps: [h("90", "10"), h("60", "20"), g("1", "2"), h("30", "10"), h("50", "20"), g("4", "1")] };
  // 90,60,90,60,90,60,30,50,30,50 => 240 °C; holds 90+60=150 s.
  const t = estimateTime(validate(d).program);
  assert.equal(t.hold, 150); assert.equal(t.ramp, 240 / 3); assert.equal(t.total, 150 + 240 / 3);
  assert.equal(estimateTime(validate({ ...d, rampRate: "2" }).program).ramp, 120);
  assert.equal(estimateTime(validate({ ...d, rampRate: "0" }).program).complete, false);
  assert.equal(estimateTime(validate({ ...d, rampRate: "invalid" }).program).complete, false);
  const nested = { ...d, steps: [h("90", "10"), h("60", "20"), g("2", "2"), g("1", "1")] };
  // Nested ranges [2,3) and [1,4) are forbidden by the unchanged validator.
  assert.ok(validate(nested).errors.some(e => e.message.includes("overlap or nest")));
  assert.equal(estimateTime(validate(nested).program).complete, false);
  assert.equal(estimateTime(validate({ ...d, steps: [h("30", "10"), h("50", "", true)] }).program).forever, true);
});


test("transfer validates the entire file and merges special names without prototypes", async () => {
  const C = await import("../public/cycler.js");
  const d = { name: "__proto__", volume: "", lid: "", steps: [C.holdStep("90", "10")] };
  const source = Object.assign(Object.create(null), { [d.name]: d });
  const round = C.importPrograms(C.exportPrograms(source));
  assert.deepEqual(round, source);
  assert.equal(Object.getPrototypeOf(round), null);
  assert.deepEqual(C.mergePrograms(round, source, false), { imported: 0, replaced: 0, skipped: 1 });
  assert.deepEqual(C.mergePrograms(round, source, true), { imported: 0, replaced: 1, skipped: 0 });
  const empty = Object.create(null);
  assert.equal(C.mergePrograms(empty, source, false).imported, 1);
  const wrap = programs => JSON.stringify({ format: C.TRANSFER_FORMAT, version: 1, programs });
  for (const text of ["{", "null", "[]", "{}", wrap([]), wrap({ " ": d }), wrap({ A: d }),
    wrap({ [d.name]: { ...d, volume: 2 } }), wrap({ [d.name]: { ...d, steps: Array(31).fill(d.steps[0]) } }),
    wrap({ [d.name]: { ...d, steps: [{ kind: "other" }] } }),
    wrap({ [d.name]: { ...d, steps: [{ ...d.steps[0], forever: "false" }] } }),
    wrap({ [d.name]: { ...d, rampRate: 0 } }), wrap({ [d.name]: { ...d, lid: "x".repeat(129) } }),
    wrap(Object.fromEntries(Array.from({ length: 101 }, (_, i) => [String(i), d]))), " ".repeat(C.MAX_IMPORT_BYTES + 1)]) {
    assert.throws(() => C.importPrograms(text));
  }
  const refused = { getItem: () => null, setItem: () => { throw Error("refused"); } };
  assert.match(C.commitStore(refused, d, source, saved => C.mergePrograms(saved, source, true)).error, /refused/);
});


test("unfinished saved drafts transfer exactly, including invalid numeric fields", async () => {
  const C = await import("../public/cycler.js");
  const draft = { name: "  Unfinished ", volume: "abc", lid: "", rampRate: "bad", steps: [C.holdStep("", ""), C.gotoStep()] };
  const saved = Object.assign(Object.create(null), { [draft.name.trim()]: draft });
  assert.deepEqual(C.importPrograms(C.exportPrograms(saved)), saved);
  const opened = C.resolveOpen("saved:Unfinished", C.importPrograms(C.exportPrograms(saved)));
  assert.ok(C.validate(opened.draft).errors.length > 0);
  const empty = { ...draft, steps: [] };
  saved.Unfinished = empty;
  assert.deepEqual(C.importPrograms(C.exportPrograms(saved)), saved);
});

test("transfer rejects unknown keys, unsafe shapes and every text bound before merging", async () => {
  const C = await import("../public/cycler.js");
  const hold = C.holdStep("", "");
  const d = { name: "A", volume: "", lid: "", steps: [hold] };
  const wrap = programs => ({ format: C.TRANSFER_FORMAT, version: 1, programs });
  const variants = [
    { ...wrap({ A: d }), extra: true }, { ...wrap({ A: d }), version: 2 }, { ...wrap({ A: d }), format: "other" },
    wrap(null), wrap({ A: null }), wrap({ A: [] }), wrap({ " A": d }), wrap({ ["x".repeat(41)]: d }),
    ...["name", "volume", "lid", "rampRate"].map(key => wrap({ A: { ...d, [key]: "x".repeat(129) } })),
    wrap({ A: { ...d, unknown: true } }), wrap({ A: { ...d, steps: null } }),
    ...[null, [], { kind: "unknown" }, { ...hold, extra: true }, { ...hold, temp: 1 },
      { ...hold, time: 1 }, { ...hold, forever: null }, { ...hold, time: "x".repeat(129) },
      { kind: "goto", target: 1, repeats: "" }, { kind: "goto", target: "", repeats: 1 },
      { kind: "goto", target: "", repeats: "", extra: true },
    ].map(step => wrap({ A: { ...d, steps: [step] } })),
  ];
  for (const data of variants) assert.throws(() => C.importPrograms(JSON.stringify(data)));
});


test("interior swaps preserve each loop while boundary swaps announce old and new ranges", () => {
  const h = C.holdStep, g = C.gotoStep;
  const d = { name: "P", volume: "", lid: "", steps: [h("90", "10"), h("95", "10"), h("60", "20"), g("2", "1"), h("72", "10")] };
  const inside = C.moveStep(d, 2, -1);
  assert.equal(inside.draft.steps[3].target, "2");
  assert.deepEqual(inside.rangeChanges, []);
  assert.equal(C.describeMove(2, -1, inside), "Moved step 3 to position 2.");
  const boundary = C.moveStep(d, 0, 1);
  assert.equal(boundary.draft.steps[3].target, "1");
  assert.equal(C.describeMove(0, 1, boundary), "Moved step 1 to position 2. The loop at step 4 now repeats steps 1–3 (was steps 2–3).");
  const acrossGoto = C.moveStep(d, 3, 1);
  assert.equal(acrossGoto.draft.steps[4].target, "2");
  assert.equal(C.describeMove(3, 1, acrossGoto), "Moved step 4 to position 5. The loop at step 5 now repeats steps 2–4 (was steps 2–3).");
  const shared = { ...d, steps: [h("95", "10"), h("60", "20"), g("1", "1"), g("1", "1")] };
  const swapped = C.moveStep(shared, 0, 1);
  assert.equal(swapped.draft.steps[2].target, "1");
  assert.equal(swapped.draft.steps[3].target, "1");
  const single = { ...d, steps: [h("95", "10"), g("1", "1"), h("60", "20")] };
  assert.ok(C.moveStep(single, 0, 1).error);
  assert.equal(C.moveStep(single, 1, 1).draft.steps[2].target, "1");
  const history = C.createHistory(d);
  history.commit(boundary.draft);
  assert.deepEqual(history.undo(), d, "undo restores the original loop target");
});

test("moving an unrelated step does not reject a pre-existing invalid GOTO target", () => {
  for (const target of ["3", "9"]) {
    const d = { name: "P", volume: "", lid: "", steps: [C.holdStep("95", "10"), C.holdStep("60", "20"), C.gotoStep(target, "1"), C.holdStep("72", "10")] };
    assert.ok(C.moveStep(d, 0, 1).draft, target);
    assert.ok(C.moveStep(d, 3, -1).draft, target);
  }
});

test("export refusals explain legacy fields and collection bounds without changing them", () => {
  const draft = { name: "Legacy", volume: "x".repeat(129), lid: "", steps: [] };
  const saved = { Legacy: draft };
  const before = JSON.stringify(saved);
  assert.equal(C.exportRefusal(saved), "Saved program “Legacy” cannot be exported: Volume exceeds 128 characters.");
  assert.equal(JSON.stringify(saved), before);
  const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => ["Program " + i, { ...draft, name: "Program " + i, volume: "" }]));
  assert.equal(C.exportRefusal(many), "Cannot export 101 saved programs: the export limit is 100.");
  assert.equal(Object.keys(many).length, 101);
  assert.equal(C.exportRefusal({ Legacy: { ...draft, volume: "" } }), null);
  const history = C.createHistory(draft);
  history.commit({ ...draft, name: "New" }, "program replacement");
  history.undo(); assert.equal(history.action, "program replacement");
  history.redo(); assert.equal(history.action, "program replacement");
});

test("export refusals use the same visible field labels as undo and the editor", () => {
  const draft = { name: "Legacy", volume: "", lid: "", steps: [] };
  assert.equal(C.exportRefusal({ Legacy: { ...draft, rampRate: "x".repeat(129) } }),
    "Saved program “Legacy” cannot be exported: Ramp rate exceeds 128 characters.");
  assert.equal(C.exportRefusal({ Legacy: { ...draft, steps: [C.holdStep("x".repeat(129), "10")] } }),
    "Saved program “Legacy” cannot be exported: step 1 Temperature (°C) exceeds 128 characters.");
});

test("range announcements describe valid loops and singular endpoints only", () => {
  const h = temp => C.holdStep(temp, "10"), g = target => C.gotoStep(target, "1");
  const d = steps => ({ name: "P", volume: "", lid: "", steps });
  const overlap = C.moveStep(d([h("95"), g("1"), h("60"), g("1"), h("72")]), 4, -1);
  assert.ok(overlap.draft);
  assert.deepEqual(overlap.rangeChanges, []);
  assert.equal(C.describeMove(4, -1, overlap), "Moved step 5 to position 4.");
  const newlyValid = C.moveStep(d([h("95"), g("9"), h("60"), h("72"), g("2")]), 1, 1);
  assert.ok(newlyValid.draft);
  assert.deepEqual(newlyValid.rangeChanges, [], "a loop valid only after the move has no old range to announce");
  const shorter = C.moveStep(d([h("95"), h("60"), h("72"), g("2")]), 2, 1);
  assert.deepEqual(shorter.rangeChanges, ["The loop at step 3 now repeats step 2 (was steps 2–3)."]);
  const longer = C.moveStep(d([h("95"), g("1"), h("60")]), 2, -1);
  assert.deepEqual(longer.rangeChanges, ["The loop at step 3 now repeats steps 1–2 (was step 1)."]);
});
