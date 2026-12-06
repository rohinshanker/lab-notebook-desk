// Thermal-cycler program visualizer for the notebook desk.
//
// The diagram follows the Bio-Rad protocol editor screen: Name/Vol/Lid header,
// numbered yellow step columns, a red temperature trace with each plateau's
// temperature above and duration below, GOTO columns with a leftward red arrow
// to the target step and the extra-repeat count, and an END column.
//
// A GOTO's count is the number of EXTRA passes: "GOTO 2, 19 x" runs the looped
// steps 20 times in total. The page only displays values the user enters.
//
// Draft = {name, volume, lid, steps: [DraftStep]} with every value a string as
// typed (so saved drafts round-trip exactly). DraftStep is either
//   {kind: "hold", temp, time, forever: boolean}   or
//   {kind: "goto", target, repeats}                 (target = 1-based step number).
// validate(draft) turns it into a Program with numbers (null where invalid).

import { TEMPLATES } from "./cycler-templates.js";
import { downloadBlob } from "./downloads.js";
import { workspaceStorageKey } from "./workspace-storage.js";

export { TEMPLATES };
export const STORAGE_KEY = workspaceStorageKey("notebook-desk:cycler:v1");
export const MAX_STEPS = 30;
export const DEFAULT_RAMP_RATE = "3";
// Sanity bounds for typed values, not instrument specifications.
export const LIMITS = {
  temp: [0, 100],
  lid: [0, 110],
  volume: [0, 100],
  seconds: [1, 99 * 3600 + 59 * 60 + 59],
  repeats: [1, 999],
  name: 40,
  rampRate: [0.1, 20],
};

// ---------------------------------------------------------------- drafts


/** Option value for the Open menu: "template:<id>" or "saved:<name>". */
export function openValue(kind, key) {
  return `${kind}:${key}`;
}

/** Resolves an Open menu value to {kind, key, label, draft}, or null. */
export function resolveOpen(value, saved) {
  const at = String(value).indexOf(":");
  if (at < 0) return null;
  const kind = value.slice(0, at);
  const key = value.slice(at + 1);
  if (kind === "template") {
    const t = TEMPLATES.find((x) => x.id === key);
    return t ? { kind, key, label: t.label, draft: normalizeDraft(t.draft) } : null;
  }
  if (kind === "saved" && Object.hasOwn(saved, key)) return { kind, key, label: key, draft: normalizeDraft(saved[key]) };
  return null;
}

/** Open menu contents: its accessible label and groups of [text, value] options. */
export function openMenu(saved) {
  const names = Object.keys(saved).sort((a, b) => a.localeCompare(b));
  const groups = [{ label: "Saved on this device", options: names.map((n) => [n, openValue("saved", n)]) }];
  if (!TEMPLATES.length) return { label: "Open a saved program", groups };
  groups.unshift({ label: "Templates", options: TEMPLATES.map((t) => [t.label, openValue("template", t.id)]) });
  return { label: "Open a template or saved program", groups };
}

export function emptyDraft() {
  return { name: "New program", volume: "", lid: "", steps: [] };
}

export function holdStep(temp = "", time = "", forever = false) {
  return { kind: "hold", temp, time, forever };
}

export function gotoStep(target = "", repeats = "") {
  return { kind: "goto", target, repeats };
}

/** Coerces untrusted JSON into a Draft, or null when it is not one. */
export function normalizeDraft(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.steps)) return null;
  const str = (v) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
  const steps = raw.steps
    .filter((s) => s && (s.kind === "hold" || s.kind === "goto"))
    .slice(0, MAX_STEPS)
    .map((s) => (s.kind === "hold" ? holdStep(str(s.temp), str(s.time), s.forever === true) : gotoStep(str(s.target), str(s.repeats))));
  return { name: str(raw.name), volume: str(raw.volume), lid: str(raw.lid), steps, ...(raw.rampRate === undefined ? {} : { rampRate: str(raw.rampRate) }) };
}

/** Inserts `step` at `index`, renumbering GOTO targets at or after it. */
export function insertStep(draft, index, step) {
  const at = Math.max(0, Math.min(index, draft.steps.length));
  const shifted = draft.steps.map((s) => {
    if (s.kind !== "goto") return s;
    const t = parseInteger(s.target);
    return t !== null && t >= at + 1 ? { ...s, target: String(t + 1) } : s;
  });
  shifted.splice(at, 0, step);
  return { ...draft, steps: shifted };
}

/** Removes the step at `index`. GOTOs aimed at it lose their target. */
export function removeStep(draft, index) {
  const removed = index + 1;
  const steps = draft.steps
    .filter((_, i) => i !== index)
    .map((s) => {
      if (s.kind !== "goto") return s;
      const t = parseInteger(s.target);
      if (t === null) return s;
      if (t === removed) return { ...s, target: "" };
      return t > removed ? { ...s, target: String(t - 1) } : s;
    });
  return { ...draft, steps };
}

/** Replaces the step at `index` with an empty step of `kind`. */
export function changeKind(draft, index, kind) {
  const steps = draft.steps.slice();
  steps[index] = kind === "goto" ? gotoStep() : holdStep();
  return { ...draft, steps };
}

/** Interior swaps preserve loop membership; boundary swaps follow target identity. */
export function moveStep(draft, index, direction) {
  const to = index + direction;
  if (![-1, 1].includes(direction) || index < 0 || to < 0 || index >= draft.steps.length || to >= draft.steps.length) {
    return { error: "This step cannot move further." };
  }
  const order = draft.steps.map((_, i) => i);
  [order[index], order[to]] = [order[to], order[index]];
  const steps = order.map(old => {
    const step = draft.steps[old];
    const target = parseInteger(step.target);
    if (step.kind !== "goto" || target < 1 || target > order.length || target === null) return step;
    const inside = position => position >= target - 1 && position < old;
    const nextTarget = inside(index) && inside(to) ? target : order.indexOf(target - 1) + 1;
    return { ...step, target: String(nextTarget) };
  });
  const next = { ...draft, steps };
  // Compare by step identity and field so existing unfinished inputs may move.
  const identity = (e, positions) => e.path.replace(/^steps\.(\d+)\./, (_, i) => `steps.${positions[Number(i)]}.`);
  const previous = validate(draft);
  const following = validate(next);
  const before = new Set(previous.errors.map(e => identity(e, draft.steps.map((_, i) => i))));
  const added = following.errors.find(e => !before.has(identity(e, order)));
  if (added) return { error: `Cannot move: ${added.message}` };
  const rangeChanges = [];
  const previousLoops = loopsOf(previous.program);
  const nextLoops = new Map(loopsOf(following.program).map(loop => [loop.goto - 1, loop]));
  for (const loop of previousLoops) {
    const at = order.indexOf(loop.goto - 1);
    const nextLoop = nextLoops.get(at);
    if (!nextLoop || (loop.first === nextLoop.first && loop.last === nextLoop.last)) continue;
    rangeChanges.push(`The loop at step ${at + 1} now repeats ${rangeLabel(nextLoop.first, nextLoop.last)} (was ${rangeLabel(loop.first, loop.last)}).`);
  }
  return { draft: next, rangeChanges };
}

export function describeMove(index, direction, result) {
  return [`Moved step ${index + 1} to position ${index + direction + 1}.`, ...result.rangeChanges].join(" ");
}

/** In-memory snapshots, bounded to 50 committed program edits. */
export function createHistory(initial) {
  let present = structuredClone(initial);
  const past = [], future = [];
  let action = "";
  return {
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    get action() { return action; },
    commit(next, detail = "") {
      if (JSON.stringify(next) === JSON.stringify(present)) return;
      past.push({ draft: present, action: detail });
      if (past.length > 50) past.shift();
      present = structuredClone(next);
      future.length = 0;
    },
    undo() {
      if (!past.length) return null;
      const entry = past.pop();
      future.push({ draft: present, action: entry.action });
      present = entry.draft;
      action = entry.action;
      return structuredClone(present);
    },
    redo() {
      if (!future.length) return null;
      const entry = future.pop();
      past.push({ draft: present, action: entry.action });
      present = entry.draft;
      action = entry.action;
      return structuredClone(present);
    },
  };
}

// ---------------------------------------------------------------- parsing

function parseInteger(text) {
  const s = String(text ?? "").trim();
  return /^\d+$/.test(s) ? Number(s) : null;
}

/** Parses a number with at most `decimals` decimal places; null if malformed. */
export function parseDecimal(text, decimals = 1) {
  const s = String(text ?? "").trim();
  const pattern = decimals > 0 ? new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`) : /^\d+$/;
  return pattern.test(s) ? Number(s) : null;
}

/** Whole seconds ("90"), "m:ss" or "h:mm:ss" -> seconds; null if malformed. */
export function parseDuration(text) {
  const s = String(text ?? "").trim();
  if (/^\d{1,6}$/.test(s)) return Number(s);
  let m = /^(\d{1,4}):([0-5]\d)$/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(s);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return null;
}

/** Seconds -> "m:ss" below an hour, else "h:mm:ss" (instrument style). */
export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const s = Math.round(seconds);
  const two = (n) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

export function formatTemp(t) {
  return Number.isFinite(t) ? t.toFixed(1) : "--.-";
}

// ---------------------------------------------------------------- validation

/**
 * Returns {program, errors}. `program` mirrors the draft with parsed numbers
 * (null where a value is invalid) so the diagram can still be drawn.
 * Each error is {path, message} with path "name" | "volume" | "lid" |
 * "steps" | "steps.<i>.<field>".
 */
export function validate(draft) {
  const errors = [];
  const fail = (path, message) => errors.push({ path, message });
  const name = String(draft.name ?? "").trim();
  if (!name) fail("name", "Name is required.");
  else if (name.length > LIMITS.name) fail("name", `Name must be at most ${LIMITS.name} characters.`);

  const optional = (path, text, label, [lo, hi], decimals, unit) => {
    if (String(text ?? "").trim() === "") return null;
    const v = parseDecimal(text, decimals);
    if (v === null || v < lo || v > hi) {
      fail(path, `${label} must be ${decimals ? "a number" : "a whole number"} from ${lo} to ${hi} ${unit}, or blank.`);
      return null;
    }
    return v;
  };
  const volume = optional("volume", draft.volume, "Volume", LIMITS.volume, 0, "µl");
  const lid = optional("lid", draft.lid, "Lid temperature", LIMITS.lid, 1, "°C");

  const rampRate = parseDecimal(draft.rampRate ?? DEFAULT_RAMP_RATE, 1);
  if (rampRate === null || rampRate < LIMITS.rampRate[0] || rampRate > LIMITS.rampRate[1]) {
    fail("rampRate", "Ramp rate must be 0.1–20 °C per second with at most one decimal.");
  }
  const n = draft.steps.length;
  if (!draft.steps.some((s) => s.kind === "hold")) fail("steps", "Add at least one temperature step.");
  if (n > MAX_STEPS) fail("steps", `A program can have at most ${MAX_STEPS} steps.`);

  const steps = draft.steps.map((s, i) => {
    const where = `Step ${i + 1}`;
    if (s.kind === "hold") {
      const temp = parseDecimal(s.temp, 1);
      const tempOk = temp !== null && temp >= LIMITS.temp[0] && temp <= LIMITS.temp[1];
      if (!tempOk) fail(`steps.${i}.temp`, `${where}: temperature must be ${LIMITS.temp[0]}–${LIMITS.temp[1]} °C with at most one decimal.`);
      let seconds = null;
      if (s.forever) {
        if (i !== n - 1) fail(`steps.${i}.forever`, `${where}: only the last step can hold forever.`);
      } else {
        seconds = parseDuration(s.time);
        if (seconds === null || seconds < LIMITS.seconds[0] || seconds > LIMITS.seconds[1]) {
          fail(`steps.${i}.time`, `${where}: time must be seconds (90), m:ss (1:30) or h:mm:ss, from 0:01 to 99:59:59.`);
          seconds = null;
        }
      }
      return { kind: "hold", temp: tempOk ? temp : null, seconds, forever: s.forever === true };
    }
    let target = parseInteger(s.target);
    if (target === null || target < 1 || target > i) {
      fail(`steps.${i}.target`, i === 0 ? `${where}: a GOTO needs earlier steps to repeat.` : `${where}: GOTO target must be an earlier step, 1–${i}.`);
      target = null;
    } else if (draft.steps[target - 1].kind !== "hold") {
      fail(`steps.${i}.target`, `${where}: GOTO target must be a temperature step.`);
      target = null;
    }
    let repeats = parseInteger(s.repeats);
    if (repeats === null || repeats < LIMITS.repeats[0] || repeats > LIMITS.repeats[1]) {
      fail(`steps.${i}.repeats`, `${where}: extra repeats must be a whole number, ${LIMITS.repeats[0]}–${LIMITS.repeats[1]}.`);
      repeats = null;
    }
    return { kind: "goto", target, repeats };
  });

  // Loops are the ranges [target, goto); they may not overlap or nest.
  let lastEnd = 0;
  steps.forEach((s, i) => {
    if (s.kind !== "goto" || s.target === null) return;
    if (s.target <= lastEnd) {
      fail(`steps.${i}.target`, `Step ${i + 1}: GOTO loops cannot overlap or nest; target a step after step ${lastEnd}.`);
      s.target = null;
    } else {
      lastEnd = i + 1;
    }
  });

  return { program: { name, volume, lid, steps, rampRate }, errors };
}

// ---------------------------------------------------------------- program facts

/** Valid loops as {goto, target, repeats, first, last} (1-based step numbers). */
export function loopsOf(program) {
  const loops = [];
  program.steps.forEach((s, i) => {
    if (s.kind === "goto" && s.target !== null && s.repeats !== null) {
      loops.push({ goto: i + 1, target: s.target, repeats: s.repeats, first: s.target, last: i });
    }
  });
  return loops;
}

/** How many times each step runs; GOTO steps report 0. */
export function passCounts(program) {
  const counts = program.steps.map((s) => (s.kind === "hold" ? 1 : 0));
  for (const loop of loopsOf(program)) {
    for (let k = loop.first; k <= loop.last; k++) {
      if (program.steps[k - 1].kind === "hold") counts[k - 1] = loop.repeats + 1;
    }
  }
  return counts;
}

/** Total hold time of finite steps; ramps are not included. */
export function holdTime(program) {
  const counts = passCounts(program);
  let seconds = 0;
  let complete = true;
  program.steps.forEach((s, i) => {
    if (s.kind !== "hold" || s.forever) return;
    if (s.seconds === null) complete = false;
    else seconds += s.seconds * counts[i];
  });
  return { seconds, complete, forever: program.steps.some((s) => s.kind === "hold" && s.forever) };
}

/** Estimate finite hold and ramp seconds, excluding initial heat-up.
 * Valid programs contain disjoint loops. Each repeated block adds its internal
 * transitions and its last-to-first transition once per extra pass.
 */
export function estimateTime(program) {
  const hold = holdTime(program);
  const rate = program.rampRate === undefined ? Number(DEFAULT_RAMP_RATE) : program.rampRate;
  let distance = 0, previous = null;
  let complete = hold.complete && Number.isFinite(rate) && rate >= 0.1 && rate <= 20;
  for (const step of program.steps) {
    if (step.kind !== "hold") {
      if (step.target === null || step.repeats === null) complete = false;
      continue;
    }
    if (step.temp === null) complete = false;
    else if (previous !== null) distance += Math.abs(step.temp - previous);
    previous = step.temp;
    if (step.forever) break;
  }
  for (const loop of loopsOf(program)) {
    const holds = program.steps.slice(loop.first - 1, loop.last).filter(s => s.kind === "hold");
    if (!holds.length || holds.some(s => s.temp === null)) { complete = false; continue; }
    let cycle = Math.abs(holds.at(-1).temp - holds[0].temp);
    for (let i = 1; i < holds.length; i++) cycle += Math.abs(holds[i].temp - holds[i - 1].temp);
    distance += cycle * loop.repeats;
  }
  const ramp = complete ? distance / rate : null;
  return { hold: hold.seconds, ramp, total: ramp === null ? null : hold.seconds + ramp, complete, forever: hold.forever, rate };
}

function rangeLabel(first, last) {
  return first === last ? `step ${first}` : `steps ${first}–${last}`;
}

function stepRange(first, last) {
  return first === last ? `step ${first} runs` : `steps ${first}–${last} run`;
}

export function describeLoop(loop) {
  const total = loop.repeats + 1;
  return `GOTO ${loop.target}, ${loop.repeats} x: ${stepRange(loop.first, loop.last)} ${total} times (${loop.repeats} extra + 1).`;
}

export function describeTime(program) {
  const t = estimateTime(program);
  if (!t.complete) return "Run time estimate incomplete until all steps and the ramp rate are valid.";
  const tail = t.forever ? ", then the final hold continues until stopped" : "";
  return `Estimated run time ${formatDuration(t.total)}${tail}: hold time ${formatDuration(t.hold)}, ramp time ${formatDuration(t.ramp)} at ${t.rate} °C/s. Initial heat-up is excluded.`;
}

/** One-line text alternative for the diagram. */
export function describeProgram(program) {
  const parts = [`Thermal cycler program ${program.name || "(unnamed)"}.`];
  if (program.volume !== null) parts.push(`Volume ${program.volume} µl.`);
  if (program.lid !== null) parts.push(`Lid ${formatTemp(program.lid)} °C.`);
  program.steps.forEach((s, i) => {
    if (s.kind === "hold") {
      const time = s.forever ? "forever" : s.seconds === null ? "for an invalid time" : `for ${formatDuration(s.seconds)}`;
      parts.push(`Step ${i + 1}: ${formatTemp(s.temp)} °C ${time}.`);
    } else if (s.target !== null && s.repeats !== null) {
      parts.push(`Step ${i + 1}: ${describeLoop({ target: s.target, repeats: s.repeats, first: s.target, last: i })}`);
    } else {
      parts.push(`Step ${i + 1}: GOTO with invalid settings.`);
    }
  });
  parts.push(describeTime(program));
  return parts.join(" ");
}

export function fileNameFor(name) {
  const slug = String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `cycler-${slug || "program"}.png`;
}

// ---------------------------------------------------------------- storage

/**
 * Reads {draft, saved}; `error` is set when stored data could not be read,
 * and `unavailable` too when storage itself refused the read.
 * `saved` has no prototype, so any program name is an ordinary key.
 */
export function readStore(storage) {
  const empty = { draft: null, saved: Object.create(null), error: null };
  let text;
  try {
    text = storage.getItem(STORAGE_KEY);
  } catch (e) {
    return { ...empty, error: `Local storage is unavailable (${e.message}).`, unavailable: true };
  }
  if (!text) return empty;
  try {
    const data = JSON.parse(text);
    const saved = Object.create(null);
    for (const [key, value] of Object.entries(data.saved || {})) {
      const d = normalizeDraft(value);
      if (d) saved[key] = d;
    }
    return { draft: normalizeDraft(data.draft), saved, error: null };
  } catch {
    return { ...empty, error: "Saved cycler programs could not be read; starting fresh." };
  }
}

/** Writes the store; returns an error message or null. */
export function writeStore(storage, store) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ draft: store.draft, saved: store.saved }));
    return null;
  } catch (e) {
    return `Could not save on this device (${e.message}).`;
  }
}

/** The saved programs from a readStore() result, or a copy of `known` when it failed. */
function savedOrKnown(read, known) {
  return read.error ? Object.assign(Object.create(null), known) : read.saved;
}

/** The saved programs as stored right now, or a copy of this page's last known list. */
export function currentSaved(storage, known) {
  return savedOrKnown(readStore(storage), known);
}

/**
 * Writes `draft` with the saved programs as stored right now after
 * `change(saved)` edits them. Unreadable stored text is replaced, starting
 * from `known` (this page's last known list). When storage refuses the read,
 * nothing is changed or written. Returns {saved, error}.
 */
export function commitStore(storage, draft, known, change = () => {}) {
  const read = readStore(storage);
  if (read.unavailable) return { saved: known, error: read.error };
  const saved = savedOrKnown(read, known);
  change(saved);
  return { saved, error: writeStore(storage, { draft, saved }) };
}

/**
 * How the page opens on its first readStore() result: the status to show and
 * whether to write the draft now. A refused read writes nothing, so the stored
 * draft is still there for a reload; the first later edit replaces it.
 */
export function startupLoad(read) {
  if (read.unavailable) return { message: `${read.error} Reload to try again.`, persist: false, storageError: true };
  return { message: read.error || "Edit values below; the diagram updates as you type.", persist: true, storageError: false };
}

/**
 * `draft` with what was typed into the Name, Volume and Lid fields before this
 * module ran (the page shows them first), stored as the input handler stores
 * a typed value. `fields` maps those keys to their inputs; one still at its
 * default value was not typed in. These inputs have autocomplete off, so a
 * browser does not restore old values into them on reload or Back.
 */
export function withEarlyEdits(draft, fields) {
  let next = draft;
  for (const [key, field] of Object.entries(fields)) if (field.value !== field.defaultValue) next = { ...next, [key]: field.value };
  return next;
}

export const TRANSFER_FORMAT = "notebook-desk-cycler";
export const MAX_IMPORT_BYTES = 1024 * 1024;
export const MAX_IMPORT_PROGRAMS = 100;
export const MAX_FIELD_LENGTH = 128;

export function exportPrograms(saved) {
  return JSON.stringify({ format: TRANSFER_FORMAT, version: 1, programs: saved }, null, 2);
}

/** Export-specific reasons for refusing an otherwise unimportable download. */
export function exportRefusal(saved) {
  const entries = Object.entries(saved);
  if (entries.length > MAX_IMPORT_PROGRAMS) return `Cannot export ${entries.length} saved programs: the export limit is ${MAX_IMPORT_PROGRAMS}.`;
  for (const [name, draft] of entries) {
    const fields = Object.entries(draft).filter(([key]) => key !== "steps")
      .map(([key, value]) => [FIELD_LABELS[key] || key, value, key === "name" ? LIMITS.name : MAX_FIELD_LENGTH]);
    draft.steps.forEach((step, i) => {
      for (const [field, value] of Object.entries(step)) fields.push([`step ${i + 1} ${FIELD_LABELS[field] || field}`, value, MAX_FIELD_LENGTH]);
    });
    for (const [field, value, limit] of fields) {
      if (typeof value === "string" && value.length > limit) return `Saved program “${name}” cannot be exported: ${field} exceeds ${limit} characters.`;
    }
    try { importPrograms(exportPrograms({ [name]: draft })); }
    catch (error) { return `Saved program “${name}” cannot be exported: ${error.message}`; }
  }
  if (new TextEncoder().encode(exportPrograms(saved)).length > MAX_IMPORT_BYTES) return "Cannot export saved programs: the JSON file exceeds the 1 MiB export limit.";
  return null;
}

/** Strictly validates the entire file before any saved program is changed. */
export function importPrograms(text) {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) throw Error("The file is larger than 1 MiB.");
  let data;
  try { data = JSON.parse(text); } catch { throw Error("Choose a valid JSON file."); }
  const object = x => x && typeof x === "object" && !Array.isArray(x);
  const keys = (x, allowed) => Object.keys(x).every(k => allowed.includes(k));
  if (!object(data) || data.format !== TRANSFER_FORMAT || data.version !== 1 || !keys(data, ["format", "version", "programs"])) {
    throw Error("This file is not cycler format version 1.");
  }
  if (!object(data.programs)) throw Error("Programs must be a named collection.");
  const entries = Object.entries(data.programs);
  if (entries.length > MAX_IMPORT_PROGRAMS) throw Error("Import at most 100 programs at once.");
  const result = Object.create(null);
  for (const [name, raw] of entries) {
    if (!name.trim() || name !== name.trim() || name.length > LIMITS.name) throw Error("Every program needs a name of 1–40 characters without outer spaces.");
    if (!object(raw) || !keys(raw, ["name", "volume", "lid", "rampRate", "steps"]) ||
        ["name", "volume", "lid"].some(k => typeof raw[k] !== "string" || raw[k].length > (k === "name" ? LIMITS.name : MAX_FIELD_LENGTH)) || raw.name.trim() !== name ||
        (raw.rampRate !== undefined && (typeof raw.rampRate !== "string" || raw.rampRate.length > MAX_FIELD_LENGTH)) || !Array.isArray(raw.steps) || raw.steps.length > MAX_STEPS) {
      throw Error(`Program “${name}” has invalid fields or too many steps.`);
    }
    for (const step of raw.steps) {
      if (!object(step) || (step.kind === "hold"
        ? !keys(step, ["kind", "temp", "time", "forever"]) || typeof step.temp !== "string" || typeof step.time !== "string" || typeof step.forever !== "boolean"
        : step.kind !== "goto" || !keys(step, ["kind", "target", "repeats"]) || typeof step.target !== "string" || typeof step.repeats !== "string")) {
        throw Error(`Program “${name}” has an invalid step.`);
      }
      if (Object.values(step).some(value => typeof value === "string" && value.length > MAX_FIELD_LENGTH)) {
        throw Error(`Program “${name}” has a field longer than 128 characters.`);
      }
    }
    result[name] = normalizeDraft(raw);
  }
  return result;
}

/** Merge into the freshest saved collection inside commitStore's transaction. */
export function mergePrograms(saved, incoming, replace) {
  const counts = { imported: 0, replaced: 0, skipped: 0 };
  for (const [name, draft] of Object.entries(incoming)) {
    const exists = Object.hasOwn(saved, name);
    if (exists && !replace) { counts.skipped++; continue; }
    counts[exists ? "replaced" : "imported"]++;
    saved[name] = draft;
  }
  return counts;
}

// ---------------------------------------------------------------- layout

const LIGHT_BLUE = "#a9bef7";

export const COLORS = {
  screen: LIGHT_BLUE,
  header: ["#1232c8", "#2f5cf0"],
  headerLabel: "#d0dcff",
  field: LIGHT_BLUE,
  fieldBorder: "#eef2ff",
  fieldText: "#0d1b66",
  band: "#c3cdf6",
  yellow: "#d8d23a",
  yellowText: "#2a2a10",
  text: "#101848",
  trace: "#b3201c",
  dashed: "#2232a8",
  solid: "#101010",
  end: "#1d4a1f",
  endText: "#cfe0ff",
  select: "#000080",
  selectText: "#ffffff",
  footer: LIGHT_BLUE,
};

const G = {
  pad: 4,
  headerH: 30,
  bandH: 6,
  rowH: 20,
  plotH: 300,
  holdW: 132,
  gotoW: 96,
  endW: 40,
  minW: 640,
  ramp: 10,
  startTemp: 25,
  lineH: 17,
};

/** Pure geometry for draw(); all numbers are in logical pixels. */
export function layout(program) {
  const steps = program.steps;
  const natural = steps.reduce((w, s) => w + (s.kind === "goto" ? G.gotoW : G.holdW), 0);
  const avail = G.minW - 2 * G.pad - G.endW;
  const stretch = natural > 0 && natural < avail ? avail / natural : 1;
  const width = Math.max(G.minW, Math.round(natural * stretch) + 2 * G.pad + G.endW);

  const rowY = G.headerH + G.bandH;
  const plotTop = rowY + G.rowH;
  const plotBottom = plotTop + G.plotH;
  const tempTop = plotTop + 48;
  const tempBottom = plotTop + 212;
  const tempY = (t) => (t === null ? null : tempBottom - ((t - LIMITS.temp[0]) / (LIMITS.temp[1] - LIMITS.temp[0])) * (tempBottom - tempTop));
  const arrowY = plotBottom - 42;

  let x = G.pad;
  let prevY = tempY(G.startTemp);
  const columns = steps.map((s, i) => {
    const w = (s.kind === "goto" ? G.gotoW : G.holdW) * stretch;
    const col = { index: i, number: i + 1, kind: s.kind, x, w };
    if (s.kind === "hold") {
      const y = tempY(s.temp);
      col.y = y;
      col.tempText = `${formatTemp(s.temp)} °C`;
      col.timeText = s.forever ? "Forever" : s.seconds === null ? "--:--" : formatDuration(s.seconds);
      const labelX = x + G.ramp + 4;
      const labelY = y ?? (tempTop + tempBottom) / 2;
      col.tempLabel = { x: labelX, y: labelY - 7 };
      col.timeLabel = { x: labelX, y: labelY + 17 };
      if (y === null) prevY = null;
      else {
        col.trace = prevY === null || prevY === y
          ? [[x, y], [x + w, y]]
          : [[x, prevY], [x + G.ramp, y], [x + w, y]];
        prevY = y;
      }
    } else {
      col.gotoLetters = { x: x + w / 2, y: tempTop + 40, step: 20 };
    }
    x += w;
    return col;
  });

  const loops = loopsOf(program).map((loop) => {
    const target = columns[loop.target - 1];
    const go = columns[loop.goto - 1];
    return {
      ...loop,
      x1: target.x,
      x2: go.x + go.w,
      y: arrowY,
      targetLabel: { x: go.x + 6, y: arrowY - 8, text: String(loop.target) },
      countLabel: { x: go.x + 6, y: arrowY + 18, text: `${loop.repeats} x` },
      totalLabel: { x: go.x + 6, y: arrowY + 35, text: `${loop.repeats + 1} total` },
    };
  });
  const solidX = [...new Set(loops.flatMap((l) => [l.x1, l.x2]))];

  const estimate = estimateTime(program);
  const timeLines = estimate.complete ? [
    `Estimated run time ${formatDuration(estimate.total)}; hold time ${formatDuration(estimate.hold)}.`,
    `Ramp time ${formatDuration(estimate.ramp)} at ${estimate.rate} °C/s; initial heat-up excluded.`,
    ...(estimate.forever ? ["The final hold then continues until stopped."] : []),
  ] : [describeTime(program)];
  const footerLines = [...loopsOf(program).map(describeLoop), ...timeLines];
  const footerY = plotBottom + 8;
  const height = footerY + footerLines.length * G.lineH + 10;
  if (steps.length === 0) x = width - G.pad - G.endW;

  return {
    width,
    height,
    header: headerLayout(program, width),
    band: { y: G.headerH, h: G.bandH },
    row: { y: rowY, h: G.rowH },
    plot: { top: plotTop, bottom: plotBottom, left: G.pad, right: x },
    columns,
    end: { x, w: width - G.pad - x, letters: { y: tempTop + 30, step: 20 } },
    loops,
    solidX,
    footer: { y: footerY, lineH: G.lineH, lines: footerLines },
    empty: steps.length === 0,
  };
}

function headerLayout(program, width) {
  const lidW = 46;
  const volW = 42;
  const lidX = width - 8 - 22 - lidW;
  const volX = lidX - 34 - 26 - volW;
  return {
    h: G.headerH,
    name: { labelX: 8, x: 56, w: Math.max(80, volX - 36 - 56 - 12), text: program.name },
    vol: { labelX: volX - 34, x: volX, w: volW, unitX: volX + volW + 5, text: program.volume === null ? "" : String(program.volume) },
    lid: { labelX: lidX - 30, x: lidX, w: lidW, unitX: lidX + lidW + 5, text: program.lid === null ? "" : formatTemp(program.lid).replace(/\.0$/, "") },
  };
}

/** Index of the step column under logical x, or -1. */
export function hitTest(lay, x, y) {
  if (y < lay.row.y || y > lay.plot.bottom) return -1;
  return lay.columns.findIndex((c) => x >= c.x && x < c.x + c.w);
}

// ---------------------------------------------------------------- drawing

export const FONT = 'Tahoma, Verdana, "DejaVu Sans", Arial, sans-serif';

function fitText(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > maxW) s = s.slice(0, -1);
  return `${s}…`;
}

function verticalText(ctx, letters, x, y, step) {
  [...letters].forEach((ch, k) => ctx.fillText(ch, x, y + k * step));
}

/** Draws the screen into a 2D context already scaled to logical pixels. */
export function draw(ctx, lay, { selected = -1 } = {}) {
  const { width, height } = lay;
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = COLORS.screen;
  ctx.fillRect(0, 0, width, height);

  // Header: Name / Vol / Lid fields.
  const hd = lay.header;
  const grad = ctx.createLinearGradient(0, 0, width, 0);
  grad.addColorStop(0, COLORS.header[0]);
  grad.addColorStop(1, COLORS.header[1]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, hd.h);
  ctx.font = `14px ${FONT}`;
  const field = (f, label) => {
    ctx.fillStyle = COLORS.headerLabel;
    ctx.textAlign = "left";
    ctx.fillText(label, f.labelX, 20);
    ctx.fillStyle = COLORS.field;
    ctx.fillRect(f.x, 5, f.w, 20);
    ctx.strokeStyle = COLORS.fieldBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(f.x + 0.5, 5.5, f.w - 1, 19);
    ctx.fillStyle = COLORS.fieldText;
    if (label === "Name") ctx.fillText(fitText(ctx, f.text, f.w - 8), f.x + 4, 20);
    else {
      ctx.textAlign = "center";
      ctx.fillText(f.text, f.x + f.w / 2, 20);
    }
  };
  field(hd.name, "Name");
  field(hd.vol, "Vol");
  field(hd.lid, "Lid");
  ctx.textAlign = "left";
  ctx.fillStyle = COLORS.headerLabel;
  ctx.fillText("µl", hd.vol.unitX, 20);
  ctx.fillText("°C", hd.lid.unitX, 20);

  ctx.fillStyle = COLORS.band;
  ctx.fillRect(0, lay.band.y, width, lay.band.h);

  // Step-number row.
  const { row, plot } = lay;
  ctx.fillStyle = COLORS.yellow;
  ctx.fillRect(plot.left, row.y, plot.right - plot.left, row.h);
  ctx.font = `bold 13px ${FONT}`;
  ctx.textAlign = "center";
  ctx.fillStyle = COLORS.yellowText;
  for (const c of lay.columns) ctx.fillText(String(c.number), c.x + c.w / 2, row.y + 15);

  // Column separators: dashed, solid where a loop starts or ends.
  const solid = new Set(lay.solidX.map((v) => Math.round(v)));
  const edges = [...new Set([...lay.columns.map((c) => c.x), plot.right].map((v) => Math.round(v)))];
  for (const ex of edges) {
    const isSolid = solid.has(ex);
    ctx.strokeStyle = isSolid ? COLORS.solid : COLORS.dashed;
    ctx.lineWidth = isSolid ? 2 : 1;
    ctx.setLineDash(isSolid ? [] : [3, 3]);
    ctx.beginPath();
    ctx.moveTo(ex + 0.5, row.y);
    ctx.lineTo(ex + 0.5, plot.bottom);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // END column.
  ctx.fillStyle = COLORS.end;
  ctx.fillRect(lay.end.x, row.y, lay.end.w, plot.bottom - row.y);
  ctx.fillStyle = COLORS.endText;
  ctx.font = `bold 16px ${FONT}`;
  ctx.textAlign = "center";
  verticalText(ctx, "END", lay.end.x + lay.end.w / 2, lay.end.letters.y, lay.end.letters.step);

  // Temperature trace.
  ctx.strokeStyle = COLORS.trace;
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  for (const c of lay.columns) {
    if (!c.trace) continue;
    ctx.beginPath();
    c.trace.forEach(([px, py], k) => (k ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.stroke();
  }

  // Labels.
  ctx.font = `14px ${FONT}`;
  ctx.textAlign = "left";
  const label = (text, x, y, highlight) => {
    if (highlight) {
      const w = ctx.measureText(text).width;
      ctx.fillStyle = COLORS.select;
      ctx.fillRect(x - 2, y - 13, w + 4, 17);
      ctx.fillStyle = COLORS.selectText;
    } else {
      ctx.fillStyle = COLORS.text;
    }
    ctx.fillText(text, x, y);
  };
  for (const c of lay.columns) {
    const on = c.index === selected;
    if (c.kind === "hold") {
      label(c.tempText, c.tempLabel.x, c.tempLabel.y, on);
      label(c.timeText, c.timeLabel.x, c.timeLabel.y, false);
    } else {
      ctx.font = `bold 16px ${FONT}`;
      ctx.textAlign = "center";
      ctx.fillStyle = on ? COLORS.select : COLORS.text;
      verticalText(ctx, "GOTO", c.gotoLetters.x, c.gotoLetters.y, c.gotoLetters.step);
      ctx.font = `14px ${FONT}`;
      ctx.textAlign = "left";
    }
  }

  // GOTO arrows: from the GOTO column back to the target step.
  for (const l of lay.loops) {
    ctx.strokeStyle = COLORS.trace;
    ctx.fillStyle = COLORS.trace;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(l.x2, l.y);
    ctx.lineTo(l.x1 + 4, l.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(l.x1 + 3, l.y);
    ctx.lineTo(l.x1 + 15, l.y - 7);
    ctx.lineTo(l.x1 + 15, l.y + 7);
    ctx.closePath();
    ctx.fill();
    const on = lay.columns[l.goto - 1].index === selected;
    ctx.font = `14px ${FONT}`;
    label(l.targetLabel.text, l.targetLabel.x, l.targetLabel.y, false);
    label(l.countLabel.text, l.countLabel.x, l.countLabel.y, on);
    ctx.font = `12px ${FONT}`;
    label(l.totalLabel.text, l.totalLabel.x, l.totalLabel.y, false);
  }

  if (lay.empty) {
    ctx.font = `14px ${FONT}`;
    ctx.textAlign = "center";
    ctx.fillStyle = COLORS.text;
    ctx.fillText("No steps yet. Add a temperature step below.", (plot.left + lay.end.x) / 2, (plot.top + plot.bottom) / 2);
  }

  // Footer: plain-language loop and time summary.
  ctx.strokeStyle = COLORS.band;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, plot.bottom + 0.5);
  ctx.lineTo(width, plot.bottom + 0.5);
  ctx.stroke();
  ctx.font = `13px ${FONT}`;
  ctx.textAlign = "left";
  ctx.fillStyle = COLORS.text;
  lay.footer.lines.forEach((line, k) => {
    ctx.fillText(fitText(ctx, line, width - 16), 8, lay.footer.y + 13 + k * lay.footer.lineH);
  });
  ctx.restore();
}

// ---------------------------------------------------------------- page

export const MIN_SCREEN_SCALE = 0.8;
export const MAX_SCREEN_SCALE = 1.4;
const FIELD_LABELS = { name: "Name", volume: "Volume", lid: "Lid", rampRate: "Ramp rate", kind: "Type", forever: "Forever", temp: "Temperature (°C)", time: "Time (seconds or m:ss)", target: "GOTO step", repeats: "Extra repeats" };

/** Wires the editor page. `root` is the document; returns a small test handle. */
export function createCycler(root = document, { storage = localStorage, devicePixelRatio = window.devicePixelRatio || 1 } = {}) {
  const $ = (id) => root.getElementById(id);
  const ui = {
    canvas: $("cy-canvas"), scroll: $("cy-scroll"), steps: $("cy-steps"), errors: $("cy-errors"),
    status: $("cy-status"), name: $("cy-name"), volume: $("cy-volume"), lid: $("cy-lid"),
    rampRate: $("cy-ramp-rate"), estimate: $("cy-estimate"), open: $("cy-open"), save: $("cy-save"), remove: $("cy-delete"), fresh: $("cy-new"),
    png: $("cy-png"), addHold: $("cy-add-hold"), addGoto: $("cy-add-goto"), summary: $("cy-summary"),
  };
  const store = readStore(storage);
  let history;
  const undo = $("cy-undo"), redo = $("cy-redo");
  let draft = store.draft || emptyDraft();
  let selected = -1;
  let renderingSteps = false;
  let current = { program: null, errors: [], layout: null };

  // True while the status line reports a storage failure, so the next good
  // write can say storage works again without wiping any other message.
  let storageTrouble = false;
  const setStatus = (text, { storageError = false } = {}) => {
    ui.status.textContent = text;
    storageTrouble = storageError;
  };

  /** Stores the draft; returns false after showing why the write was refused. */
  function persistDraft() {
    const { saved, error } = commitStore(storage, draft, store.saved);
    if (error) {
      setStatus(error, { storageError: true });
      return false;
    }
    if (!storageTrouble) return true;
    store.saved = saved;
    refreshOpenList(ui.open.value);
    setStatus("Local storage is working again.");
    return true;
  }

  /** Applies `change` to the stored saved programs; returns an error message or null. */
  function commitSaved(change) {
    const { saved, error } = commitStore(storage, draft, store.saved, change);
    if (!error) store.saved = saved;
    return error;
  }

  function group({ label, options }) {
    const g = root.createElement("optgroup");
    g.label = label;
    g.append(...(options.length ? options.map(([text, value]) => new Option(text, value)) : [new Option("None yet", "")]));
    return g;
  }

  /** Rebuilds the Open menu; `value` is an openValue() to keep selected. */
  function refreshOpenList(value = "") {
    const menu = openMenu(store.saved);
    ui.open.labels[0].textContent = menu.label;
    ui.open.replaceChildren(new Option("Open…", ""), ...menu.groups.map(group));
    for (const opt of ui.open.querySelectorAll('optgroup option[value=""]')) opt.disabled = true;
    ui.open.value = resolveOpen(value, store.saved) ? value : "";
    ui.remove.disabled = !ui.open.value.startsWith("saved:");
  }

  function input(path, value, attrs = {}) {
    const el = root.createElement("input");
    el.type = "text";
    el.value = value;
    el.dataset.path = path;
    el.autocomplete = "off";
    el.maxLength = MAX_FIELD_LENGTH;
    Object.assign(el, attrs);
    return el;
  }

  function labeled(text, control, unit = "") {
    const label = root.createElement("label");
    label.className = "cy-field";
    const span = root.createElement("span");
    span.textContent = text;
    label.append(span, control);
    if (unit) {
      const u = root.createElement("span");
      u.className = "cy-unit";
      u.textContent = unit;
      label.append(u);
    }
    return label;
  }

  function button(text, action, index, title) {
    const b = root.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.dataset.action = action;
    b.dataset.index = String(index);
    b.title = title;
    return b;
  }

  function renderSteps() {
    renderingSteps = true;
    ui.steps.replaceChildren();
    draft.steps.forEach((s, i) => {
      const li = root.createElement("li");
      li.className = "cy-step";
      li.dataset.index = String(i);
      li.setAttribute("aria-label", `Step ${i + 1}`);
      const num = root.createElement("span");
      num.className = "cy-step-num";
      num.textContent = String(i + 1);
      const kind = root.createElement("select");
      kind.dataset.path = `steps.${i}.kind`;
      kind.setAttribute("aria-label", `Step ${i + 1} type`);
      kind.add(new Option("Temperature", "hold"));
      kind.add(new Option("GOTO", "goto"));
      kind.value = s.kind;
      const fields = root.createElement("div");
      fields.className = "cy-step-fields";
      if (s.kind === "hold") {
        const forever = root.createElement("input");
        forever.type = "checkbox";
        forever.checked = s.forever;
        forever.dataset.path = `steps.${i}.forever`;
        const time = input(`steps.${i}.time`, s.time, { placeholder: "90 or 1:30", inputMode: "numeric", disabled: s.forever });
        const timeAs = root.createElement("span");
        timeAs.className = "cy-time-as";
        timeAs.dataset.timeFor = String(i);
        const foreverLabel = root.createElement("label");
        foreverLabel.className = "cy-check";
        foreverLabel.append(forever, root.createTextNode(" Forever"));
        fields.append(
          labeled(FIELD_LABELS.temp, input(`steps.${i}.temp`, s.temp, { inputMode: "decimal", placeholder: "°C" })),
          labeled(FIELD_LABELS.time, time),
          timeAs,
          foreverLabel,
        );
      } else {
        const passes = root.createElement("span");
        passes.className = "cy-passes";
        passes.dataset.passesFor = String(i);
        fields.append(
          labeled(FIELD_LABELS.target, input(`steps.${i}.target`, s.target, { inputMode: "numeric" })),
          labeled(FIELD_LABELS.repeats, input(`steps.${i}.repeats`, s.repeats, { inputMode: "numeric" }), "x"),
          passes,
        );
      }
      const actions = root.createElement("div");
      actions.className = "cy-step-actions";
      actions.append(
        Object.assign(button("Move up", "up", i, `Move step ${i + 1} up`), { disabled: i === 0 }),
        Object.assign(button("Move down", "down", i, `Move step ${i + 1} down`), { disabled: i === draft.steps.length - 1 }),
        button("Insert", "insert", i, `Insert a temperature step before step ${i + 1}`),
        button("Remove", "remove", i, `Remove step ${i + 1}`),
      );
      li.append(num, kind, fields, actions);
      ui.steps.append(li);
    });
    renderingSteps = false;
  }

  function update() {
    undo.disabled = !history?.canUndo;
    redo.disabled = !history?.canRedo;
    const { program, errors } = validate(draft);
    current = { program, errors, layout: layout(program) };
    ui.errors.replaceChildren(...errors.map((e) => {
      const li = root.createElement("li");
      li.textContent = e.message;
      return li;
    }));
    ui.errors.hidden = errors.length === 0;
    const bad = new Set(errors.map((e) => e.path));
    for (const el of root.querySelectorAll("[data-path]")) {
      if (bad.has(el.dataset.path)) el.setAttribute("aria-invalid", "true");
      else el.removeAttribute("aria-invalid");
    }
    for (const el of root.querySelectorAll("[data-passes-for]")) {
      const s = program.steps[Number(el.dataset.passesFor)];
      el.textContent = s && s.repeats !== null ? `= ${s.repeats + 1} passes total` : "";
    }
    for (const el of root.querySelectorAll('[data-path$=".time"]')) {
      el.disabled = draft.steps[Number(el.dataset.path.split(".")[1])]?.forever === true;
    }
    for (const el of root.querySelectorAll("[data-time-for]")) {
      const i = Number(el.dataset.timeFor);
      const seconds = program.steps[i]?.seconds;
      const typed = String(draft.steps[i]?.time ?? "").trim();
      el.textContent = Number.isFinite(seconds) && typed !== formatDuration(seconds) ? `= ${formatDuration(seconds)}` : "";
    }
    for (const li of ui.steps.children) li.classList.toggle("cy-selected", Number(li.dataset.index) === selected);
    ui.png.disabled = errors.length > 0;
    ui.png.title = errors.length ? "Fix the listed problems to download a PNG" : "Download the diagram as a PNG";
    ui.summary.textContent = describeProgram(program);
    ui.estimate.textContent = describeTime(program);
    paint();
  }

  function paint() {
    const lay = current.layout;
    const avail = Math.max(1, ui.scroll.clientWidth - 4);
    // Below MIN_SCREEN_SCALE the screen scrolls sideways instead of shrinking labels.
    const scale = Math.min(MAX_SCREEN_SCALE, Math.max(MIN_SCREEN_SCALE, avail / lay.width));
    const cssW = Math.round(lay.width * scale);
    const cssH = Math.round(lay.height * scale);
    const ratio = scale * devicePixelRatio;
    ui.canvas.style.width = `${cssW}px`;
    ui.canvas.style.height = `${cssH}px`;
    ui.canvas.width = Math.round(lay.width * ratio);
    ui.canvas.height = Math.round(lay.height * ratio);
    ui.canvas.dataset.scale = String(scale);
    const ctx = ui.canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw(ctx, lay, { selected });
  }

  /** Shows `next`; `persist: false` leaves the stored draft alone. */
  function loadDraft(next, message, { persist = true, storageError = false } = {}) {
    history?.commit(next, "program replacement");
    draft = next;
    selected = -1;
    ui.name.value = draft.name;
    ui.volume.value = draft.volume;
    ui.lid.value = draft.lid;
    ui.rampRate.value = draft.rampRate ?? DEFAULT_RAMP_RATE;
    renderSteps();
    update();
    // A refused write's error outranks the caller's message, and keeps recovery reportable.
    const stored = !persist || persistDraft();
    if (message && stored) setStatus(message, { storageError });
  }

  function edit(next, { rerender = false, focusPath = "", commit = true } = {}) {
    if (commit) history.commit(next);
    draft = next;
    if (rerender) renderSteps();
    update();
    persistDraft();
    if (focusPath) root.querySelector(`[data-path="${focusPath}"]`)?.focus();
  }

  function setField(path, value) {
    const [, idx, field] = path.split(".");
    if (path.startsWith("steps.")) {
      const steps = draft.steps.slice();
      steps[Number(idx)] = { ...steps[Number(idx)], [field]: value };
      return { ...draft, steps };
    }
    return { ...draft, [path]: value };
  }

  function unsavedWouldBeLost() {
    if (!draft.steps.length) return false;
    const same = (d) => JSON.stringify(normalizeDraft(d)) === JSON.stringify(draft);
    if (same(store.saved[draft.name.trim()]) || TEMPLATES.some((t) => same(t.draft))) return false;
    return !root.defaultView.confirm("Discard the current unsaved program?");
  }

  function select(index) {
    selected = index;
    update();
  }

  root.addEventListener("input", (e) => {
    const path = e.target.dataset?.path;
    if (!path || e.target.tagName === "SELECT" || e.target.type === "checkbox") return;
    edit(setField(path, e.target.value), { commit: false });
  });

  root.addEventListener("change", (e) => {
    if (renderingSteps || !e.target.isConnected) return;
    const path = e.target.dataset?.path;
    if (!path) return;
    const i = Number(path.split(".")[1]);
    if (path.endsWith(".time")) {
      // Settle a bare seconds entry such as "90" into its canonical "1:30".
      const seconds = parseDuration(e.target.value);
      if (seconds !== null && seconds >= LIMITS.seconds[0] && seconds <= LIMITS.seconds[1]) {
        e.target.value = formatDuration(seconds);
        edit(setField(path, e.target.value));
      } else edit(setField(path, e.target.value));
    } else if (path.endsWith(".kind")) edit(changeKind(draft, i, e.target.value), { rerender: true, focusPath: `steps.${i}.${e.target.value === "goto" ? "target" : "temp"}` });
    else if (path.endsWith(".forever")) edit(setField(path, e.target.checked), { focusPath: path });
    else { history.commit(draft); update(); }
  });

  root.addEventListener("focusin", (e) => {
    const li = e.target.closest?.(".cy-step");
    if (li && Number(li.dataset.index) !== selected) select(Number(li.dataset.index));
  });

  ui.steps.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-action]");
    if (!b) return;
    const i = Number(b.dataset.index);
    if (["up", "down"].includes(b.dataset.action)) {
      const direction = b.dataset.action === "up" ? -1 : 1;
      const moved = moveStep(draft, i, direction);
      if (moved.error) return setStatus(moved.error);
      selected = i + direction;
      edit(moved.draft, { rerender: true });
      const control = ui.steps.querySelector(`button[data-action="${b.dataset.action}"][data-index="${selected}"]`);
      // At an end the requested direction is disabled; focus the opposite move.
      (control.disabled ? ui.steps.querySelector(`button[data-action="${direction < 0 ? "down" : "up"}"][data-index="${selected}"]`) : control).focus();
      setStatus(describeMove(i, direction, moved));
    } else if (b.dataset.action === "insert") {
      if (draft.steps.length >= MAX_STEPS) return setStatus(`A program can have at most ${MAX_STEPS} steps.`);
      selected = i;
      edit(insertStep(draft, i, holdStep()), { rerender: true, focusPath: `steps.${i}.temp` });
      setStatus(`Inserted step ${i + 1}.`);
    } else {
      selected = -1;
      edit(removeStep(draft, i), { rerender: true });
      // Keep focus in the list: the step now at this place, else the last, else Add.
      const at = Math.min(i, draft.steps.length - 1);
      (at < 0 ? ui.addHold : ui.steps.querySelector(`button[data-action="remove"][data-index="${at}"]`)).focus();
      setStatus(`Removed step ${i + 1}.`);
    }
  });

  const append = (step, field) => {
    if (draft.steps.length >= MAX_STEPS) return setStatus(`A program can have at most ${MAX_STEPS} steps.`);
    const i = draft.steps.length;
    selected = i;
    edit(insertStep(draft, i, step), { rerender: true, focusPath: `steps.${i}.${field}` });
    setStatus(`Added step ${i + 1}.`);
  };
  ui.addHold.addEventListener("click", () => append(holdStep(), "temp"));
  ui.addGoto.addEventListener("click", () => append(gotoStep(), "target"));

  ui.canvas.addEventListener("click", (e) => {
    const rect = ui.canvas.getBoundingClientRect();
    const scale = rect.width / current.layout.width;
    const i = hitTest(current.layout, (e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
    if (i < 0) return;
    const s = draft.steps[i];
    root.querySelector(`[data-path="steps.${i}.${s.kind === "hold" ? "temp" : "repeats"}"]`)?.focus();
    select(i);
  });

  function travel(direction) {
    history.commit(draft);
    const next = history[direction]();
    if (!next) return;
    const changed = Array.from({ length: Math.max(next.steps.length, draft.steps.length) }, (_, i) => i)
      .findIndex(i => JSON.stringify(next.steps[i]) !== JSON.stringify(draft.steps[i]));
    // Do not add the restored snapshot back to history.
    const changedField = ["name", "volume", "lid", "rampRate"].find(key => next[key] !== draft[key]);
    const activeHistory = history;
    history = null;
    const action = direction === "undo" ? "Undid" : "Redid";
    const detail = activeHistory.action || (changedField ? `${FIELD_LABELS[changedField]} edit` : next.steps.length !== draft.steps.length
      ? `program edit; restored ${next.steps.length} steps at position ${Math.min(changed + 1, Math.max(1, next.steps.length))}` : `edit at step ${Math.max(0, changed) + 1}`);
    loadDraft(next, `${action} ${detail}.`);
    history = activeHistory;
    update();
    const at = Math.min(Math.max(0, changed), draft.steps.length - 1);
    (changed < 0 && changedField ? ui[changedField] : at < 0 ? ui.addHold : ui.steps.querySelector(`[data-path="steps.${at}.kind"]`)).focus();
  }
  undo.addEventListener("click", () => travel("undo"));
  redo.addEventListener("click", () => travel("redo"));
  root.addEventListener("keydown", e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.target.closest?.('input[type="text"], input:not([type]), textarea, [contenteditable=true]')) return;
    const key = e.key.toLowerCase();
    if (key !== "z" && !(key === "y" && e.ctrlKey)) return;
    e.preventDefault();
    travel(key === "y" || e.shiftKey ? "redo" : "undo");
  });

  ui.fresh.addEventListener("click", () => {
    if (unsavedWouldBeLost()) return;
    refreshOpenList();
    loadDraft(emptyDraft(), "Started a new program.");
  });

  ui.open.addEventListener("change", () => {
    const item = resolveOpen(ui.open.value, store.saved);
    ui.remove.disabled = item?.kind !== "saved";
    if (!item) return;
    if (unsavedWouldBeLost()) return refreshOpenList();
    const note = item.kind === "template" ? `Opened template ${item.label}. Save keeps your edits as your own program.` : `Opened ${item.label}.`;
    loadDraft(item.draft, note);
  });

  ui.save.addEventListener("click", () => {
    const key = draft.name.trim();
    if (!key) return setStatus("Enter a name before saving.");
    if (draft.name.length > LIMITS.name) return setStatus("Name must be at most 40 characters before saving.");
    const value = openValue("saved", key);
    const existed = Object.hasOwn(currentSaved(storage, store.saved), key);
    // Replacing asks first unless this program was opened from, or last saved as, that entry.
    if (existed && ui.open.value !== value && !root.defaultView.confirm(`Replace the saved program “${key}” on this device?`)) {
      return setStatus(`Not saved. The saved program ${key} is unchanged.`);
    }
    const error = commitSaved((saved) => { saved[key] = draft; });
    if (error) return setStatus(error, { storageError: true });
    refreshOpenList(value);
    const invalid = current.errors.length ? " It still has problems to fix." : "";
    setStatus(`${existed ? "Replaced" : "Saved"} ${key} on this device.${invalid}`);
  });

  ui.remove.addEventListener("click", () => {
    const item = resolveOpen(ui.open.value, store.saved);
    if (item?.kind !== "saved") return;
    const key = item.key;
    if (!root.defaultView.confirm(`Delete the saved program “${key}” from this device?`)) return;
    const error = commitSaved((saved) => { delete saved[key]; });
    if (error) return setStatus(error, { storageError: true });
    refreshOpenList();
    ui.open.focus();
    setStatus(`Deleted ${key}. The open draft is unchanged.`);
  });

  // Another page saved or deleted a program: refresh the list, keep this draft.
  root.defaultView.addEventListener("storage", (e) => {
    if (e.key !== STORAGE_KEY && e.key !== null) return;
    store.saved = currentSaved(storage, store.saved);
    refreshOpenList(ui.open.value);
  });

  $("cy-export").addEventListener("click", () => {
    const saved = currentSaved(storage, store.saved);
    const count = Object.keys(saved).length;
    if (!count) return setStatus("There are no saved programs to export.");
    const refusal = exportRefusal(saved);
    if (refusal) return setStatus(refusal);
    const text = exportPrograms(saved);
    downloadBlob(root, new Blob([text], { type: "application/json" }), "cycler-programs.json");
    setStatus(`Exported ${count} saved ${count === 1 ? "program" : "programs"}.`);
  });
  const fileInput = $("cy-import-file");
  $("cy-import").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    if (!file) return;
    try {
      if (file.size > MAX_IMPORT_BYTES) throw Error("The file is larger than 1 MiB.");
      const incoming = importPrograms(await file.text());
      const saved = currentSaved(storage, store.saved);
      const collisions = Object.keys(incoming).filter(name => Object.hasOwn(saved, name));
      const replace = collisions.length > 0 && root.defaultView.confirm(
        `${collisions.length} imported ${collisions.length === 1 ? "name is" : "names are"} already saved. Replace ${collisions.length === 1 ? "it" : "them"}? Cancel keeps the saved programs and imports the rest.`);
      let counts;
      const error = commitSaved(current => { counts = mergePrograms(current, incoming, replace); });
      if (error) return setStatus(error, { storageError: true });
      refreshOpenList(ui.open.value);
      setStatus(`Imported ${counts.imported}, replaced ${counts.replaced}, skipped ${counts.skipped}. Import changes saved programs and cannot be undone.`);
    } catch (error) {
      setStatus(`Not imported. ${error.message}`);
    } finally {
      fileInput.value = "";
      $("cy-import").focus();
    }
  });

  ui.png.addEventListener("click", () => {
    const lay = current.layout;
    const scale = 2;
    const canvas = root.createElement("canvas");
    canvas.width = lay.width * scale;
    canvas.height = lay.height * scale;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    draw(ctx, lay);
    canvas.toBlob((blob) => {
      if (!blob) return setStatus("The PNG could not be created.");
      const filename = fileNameFor(draft.name);
      downloadBlob(root, blob, filename);
      setStatus(`Downloaded ${filename} (${canvas.width}×${canvas.height}).`);
    }, "image/png");
  });

  for (const [el, key] of [[ui.name, "name"], [ui.volume, "volume"], [ui.lid, "lid"], [ui.rampRate, "rampRate"]]) el.dataset.path = key;

  root.defaultView.addEventListener("resize", () => current.layout && paint());
  refreshOpenList();
  const start = startupLoad(store);
  loadDraft(withEarlyEdits(draft, { name: ui.name, volume: ui.volume, lid: ui.lid, rampRate: ui.rampRate }), start.message, start);
  history = createHistory(draft);
  update();
  return { get draft() { return draft; }, get current() { return current; } };
}

if (typeof document !== "undefined" && document.getElementById("cy-canvas")) createCycler();
