// Notebook Reader: library + document view for saved notebook entries.
//
// Data contract (served from the site root):
//   GET api/library            -> {"documents": [Document, ...], "index"?: [Header, ...]}
//   GET api/document?id=<id>   -> Document (404 when unknown)
//   GET api/search?q=<text>    -> {query, hits: [{id, title, kind, titleMatch,
//     matches, snippets: [[{text, match}]]}], total, truncated}: every saved
//     record's text. 400 for a query the server will not search; an older
//     server answers 404. The reader falls back to its own search on 400, 404,
//     a failed request or an unreadable answer, and says so on a 5xx.
//   Document = {id, title, kind, updated, saved, url, sections: [Section],
//               linkedFrom?: [{id, title, kind}]}
//   `linkedFrom` lists the saved records whose links name this one, by title.
//   Section = {title, lines: [string], blocks?: [Block]}
//   `lines` is the flat text used for search, progress keys and the CLI.
//   Optional `blocks` describe layout and cover `lines` in order:
//     {type: "text", role, depth, level?, links?} covers one line. Roles: text,
//       step, description, heading (level 1-3), list, meta. Depth is 0-6.
//       links = [{start, end, url, record?}] in UTF-16 offsets of the line;
//       only HTTPS Benchling tenant URLs are linked. `record` is the Benchling
//       id in the URL; locally saved records open in this reader.
//     {type: "table", depth, caption, columns: [string]|null, headerRow,
//      headerColumn, rows: [{label: string|null, cells: [Cell|null]}],
//      rawGrid?, calculator?} covers one line for `columns` (when present)
//       plus one per row. Cell = {text, bold?, rowSpan?, colSpan?, formula?,
//       error?, uncachedFormula?, precision?}; null marks a cell under a merge.
//       A formula cell carries its source in `formula`, shown as a hover hint,
//       and its saved result in `text`; `error` marks a saved error result.
//       `uncachedFormula` means no result was saved: the reader computes it
//       from `rawGrid`, the table's literal cell strings, to `precision`
//       decimals when set, and shows #VALUE! when that fails. `rawGrid` also
//       feeds the calculator, unless `calculator` is false.
//   Sections without valid blocks render each line as plain text.
//   Header = Document metadata without sections. `documents` are the featured
//   library entries; the optional `index` lists every record, sorted by title,
//   for title search and the Protocols group (headers of kind "Protocol").
// A library entry without `sections` is a summary; its body is fetched on open.
// Documents list their links in both directions under "Linked Entries" in the
// sidebar; the Save export leaves that panel out, like the library.
//
// Routes: #doc/<encoded id> shows a document, #files opens the Explorer page,
// #protocols shows the Protocols group with no record open, and an empty hash
// shows the first library document.
//
// All supplied wording is rendered through textContent; nothing from the
// data is parsed as HTML.

import { bindSolution, MASS_CONCENTRATION, MOLAR_CONCENTRATION, SOLUTION_HTML } from "./solution.js";
import { downloadBlob } from "./downloads.js";
import { iconImage } from "./file-types.js";
import { evaluateGrid, hasFormulas, mountSheet, offlineSheetScript, sheetGridAttribute } from "./sheet.js";

export const API = {
  library: "api/library",
  document: (id) => `api/document?id=${encodeURIComponent(id)}`,
  search: (q) => `api/search?q=${encodeURIComponent(q)}`,
};

/** Pause after typing before the reader asks the server to search, in ms. */
export const SEARCH_DELAY_MS = 250;

// Most of a server search answer the reader renders; the rest is dropped. Each
// is several times what the server sends (50 hits, 3 snippets of about 160
// characters), so only a malformed answer is ever cut.
export const SEARCH_MAX_HITS = 200;
export const SEARCH_MAX_SNIPPETS = 10;
export const SEARCH_MAX_PARTS = 200;
export const SEARCH_MAX_PART_CHARS = 2000;

/** Longest record id the reader accepts from a search answer. */
export const MAX_ID_LENGTH = 200;
export const EXPLORER_URL = "explorer.html";
import { workspaceStorageKey } from "./workspace-storage.js";

export const STORAGE_PREFIX = workspaceStorageKey("notebook-reader:");
export const LINKED_COLLAPSED_KEY = `${STORAGE_PREFIX}linked-collapsed`;
export const OUTLINE_COLLAPSED_KEY = `${STORAGE_PREFIX}outline-collapsed`;
export const PROTOCOLS_COLLAPSED_KEY = `${STORAGE_PREFIX}protocols-collapsed`;
export const PROTOCOLS_HASH = "#protocols";
export const WALLPAPER_URL = "assets/wallpaper/background-2200.jpg";

// ---------------------------------------------------------------- units

// Unit families. Exponents of ten are relative to the family's base unit.
// The constants and functions from here to normalizeUnit also run inside
// saved files, so each uses only the others.
export const UNIT_GROUPS = [
  { id: "volume", name: "Liter", symbol: "L", units: [["nL", -9], ["µL", -6], ["mL", -3], ["L", 0]] },
  { id: "mass", name: "Gram", symbol: "g", units: [["ng", -9], ["µg", -6], ["mg", -3], ["g", 0], ["kg", 3]] },
  { id: "amount", name: "Mole", symbol: "mol", units: [["nmol", -9], ["µmol", -6], ["mmol", -3], ["mol", 0]] },
  { id: "concentration", name: "Molar", symbol: "M", units: [["nM", -9], ["µM", -6], ["mM", -3], ["M", 0]] },
];

export const PREFIX_NAMES = { "-9": "nano", "-6": "micro", "-3": "milli", 0: "no prefix", 3: "kilo" };

/** Returns {group, exponent, prefix} for a canonical unit symbol, or null. */
export function unitInfo(unit) {
  for (const group of UNIT_GROUPS) {
    for (const [symbol, exponent] of group.units) {
      if (symbol === unit) return { group: group.id, exponent, prefix: symbol.slice(0, symbol.length - group.symbol.length) };
    }
  }
  return null;
}

/** Menu label for a family: "Liter (L)". */
export function familyLabel(group) {
  return `${group.name} (${group.symbol})`;
}

/** Menu label for a unit's scale: "milli (m)", or "no prefix (L)" for the base unit. */
export function scaleLabel(unit) {
  const info = unitInfo(unit);
  return info ? `${PREFIX_NAMES[info.exponent]} (${info.prefix || unit})` : unit;
}

// Exact arithmetic. A number is {n, d, e}: the fraction n/d of BigInts
// (d > 0) times 10^e. Typed decimals are exact (d = 1n), products, the one
// quotient and differences stay exact, and a shown number is rounded once to
// SIGNIFICANT_DIGITS digits, ties away from zero.

/** Digits kept in every shown number. */
export const SIGNIFICANT_DIGITS = 12;

/** The calculator's range: every typed and shown number is 0 or has a size from 10⁻¹⁵ to 10¹⁵. */
export const RANGE_EXPONENT = 15;

/** Longest entry read, in characters; "1,000,000,000,000,000" is 21. Longer text is refused, never cut. */
export const MAX_ENTRY_LENGTH = 40;

/** 10^k as a BigInt, for an integer k >= 0. */
export function pow10(k) {
  return 10n ** BigInt(k);
}

/**
 * Reads a typed or pasted number exactly as {n, d: 1n, e} without trailing
 * zeros in n. Accepts a sign, comma thousands groups ("1,000.5"), a leading
 * or trailing point and an exponent ("1e-3"). A single comma without a point
 * that cannot group thousands is the decimal separator ("1,5", "1234,5"). A
 * comma that could do either ("1,234") is a decimal separator only when
 * `decimalComma` says the viewer's locale writes decimals that way, and
 * always when the whole part is zero ("0,123"), which no thousands group
 * starts with. Returns null for anything else, including "1.234,5", "1,2,3"
 * and an exponent too long to hold as a number.
 */
export function parseDecimal(value, { decimalComma = false } = {}) {
  const text = String(value ?? "").trim();
  const comma = /^([+-]?)(\d*),(\d*)(?:e([+-]?\d+))?$/i.exec(text);
  const grouped = /^([+-]?)(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  const match = comma && (!grouped || decimalComma || !/[1-9]/.test(comma[2])) ? comma : grouped;
  if (!match || !/\d/.test(match[2] + (match[3] ?? ""))) return null;
  const [, sign, whole, fraction = "", exponent = "0"] = match;
  const digits = whole.replace(/,/g, "") + fraction;
  let end = digits.length; // A loop: a /0+$/ search is quadratic on long runs of zeros.
  while (end > 0 && digits[end - 1] === "0") end -= 1;
  const e = Number(exponent) - fraction.length + digits.length - end;
  if (!Number.isFinite(e)) return null;
  const kept = digits.slice(0, end);
  if (!/[1-9]/.test(kept)) return { n: 0n, d: 1n, e: 0 };
  const n = BigInt(kept);
  return { n: sign === "-" ? -n : n, d: 1n, e };
}

/** Whether the viewer's locale (or `locale`) writes decimals with a comma, as in "1,5". */
export function localeDecimalComma(locale = undefined) {
  return new Intl.NumberFormat(locale).formatToParts(1.5).find((part) => part.type === "decimal")?.value === ",";
}

/** An exact decimal (d = 1n) in plain digits with a point and no grouping: 1000, 0.0015. */
export function plainDecimal({ n, e }) {
  const sign = n < 0n ? "-" : "";
  const digits = String(n < 0n ? -n : n);
  if (e >= 0) return sign + digits + "0".repeat(e);
  const point = digits.length + e;
  return sign + (point > 0 ? `${digits.slice(0, point)}.${digits.slice(point)}` : `0.${"0".repeat(-point)}${digits}`);
}

/** Superscript digits for a power of ten: -9 -> "⁻⁹". */
export function superscript(exponent) {
  return String(exponent).replace(/-|\d/g, (c) => (c === "-" ? "⁻" : "⁰¹²³⁴⁵⁶⁷⁸⁹"[c]));
}

/** The power of ten of a decimal's leading digit (d = 1n): 0.05 -> -2; -Infinity for zero. */
export function orderOf({ n, e }) {
  return n === 0n ? -Infinity : String(n < 0n ? -n : n).length - 1 + e;
}

/** "above" or "below" when a decimal (d = 1n, no trailing zeros) is outside the range, else null. */
export function rangeSide(decimal) {
  if (decimal.n === 0n) return null;
  const order = orderOf(decimal);
  if (order < -RANGE_EXPONENT) return "below";
  return order > RANGE_EXPONENT || (order === RANGE_EXPONENT && decimal.n !== 1n && decimal.n !== -1n) ? "above" : null;
}

/**
 * Reads a calculator field: {amount} for a number in range, {problem} with a
 * message for the field, or {} when it is blank.
 */
export function readAmount(value, options = {}) {
  const text = String(value ?? "").trim();
  if (!text) return {};
  if (text.length > MAX_ENTRY_LENGTH) return { problem: `Too long: use at most ${MAX_ENTRY_LENGTH} characters` };
  const amount = parseDecimal(text, options);
  if (!amount) return { problem: "Enter a number like 2.5 or 1e-3" };
  const side = rangeSide(amount);
  if (side === "above") return { problem: `Too large: use at most 10${superscript(RANGE_EXPONENT)}` };
  if (side === "below") return { problem: `Too small: use at least 10${superscript(-RANGE_EXPONENT)}` };
  return { amount };
}

/**
 * How a field holding a comma was read, in plain digits with a point ("1,000"
 * -> "Read as 1000", "1,5" -> "Read as 1.5"), so no comma is applied
 * silently; null for a field without a comma or one that is not a number.
 */
export function commaReading(value, options = {}) {
  const text = String(value ?? "").trim();
  const { amount } = text.includes(",") ? readAmount(text, options) : {};
  return amount ? `Read as ${plainDecimal(amount)}` : null;
}

/** Exact product. */
export function times(a, b) {
  return { n: a.n * b.n, d: a.d * b.d, e: a.e + b.e };
}

/** Exact quotient; `b` must not be zero. */
export function dividedBy(a, b) {
  const sign = b.n < 0n ? -1n : 1n;
  return { n: a.n * b.d * sign, d: a.d * b.n * sign, e: a.e - b.e };
}

/** Exact difference. */
export function minus(a, b) {
  const e = Math.min(a.e, b.e);
  return { n: a.n * pow10(a.e - e) * b.d - b.n * pow10(b.e - e) * a.d, d: a.d * b.d, e };
}

/**
 * Rounds an exact number to SIGNIFICANT_DIGITS significant digits, ties away
 * from zero, as a decimal {n, d: 1n, e} without trailing zeros.
 */
export function roundSignificant({ n, d, e }) {
  if (n === 0n) return { n: 0n, d: 1n, e: 0 };
  const size = n < 0n ? -n : n;
  const scaled = (k) => (k >= 0 ? [size * pow10(k), d] : [size, d * pow10(-k)]);
  // For this s, size × 10^s ÷ d lies between 10^11 and 10^13, so at most one
  // step leaves an integer quotient of exactly SIGNIFICANT_DIGITS digits.
  let s = SIGNIFICANT_DIGITS - String(size).length + String(d).length;
  let [top, bottom] = scaled(s);
  if (top / bottom >= pow10(SIGNIFICANT_DIGITS)) [top, bottom] = scaled(--s);
  let q = top / bottom;
  if (2n * (top % bottom) >= bottom) q += 1n;
  const digits = String(q);
  const kept = digits.replace(/0+$/, "");
  return { n: n < 0n ? -BigInt(kept) : BigInt(kept), d: 1n, e: e - s + digits.length - kept.length };
}

/**
 * Shows an exact number rounded to 12 significant digits. From a millionth up
 * to below a trillion it reads with comma thousands groups ("2,500,000",
 * "0.000025"); otherwise as "2.5 × 10⁻⁷".
 */
export function formatNumber(number) {
  const rounded = roundSignificant(number);
  if (rounded.n === 0n) return "0";
  const sign = rounded.n < 0n ? "-" : "";
  const digits = String(rounded.n < 0n ? -rounded.n : rounded.n);
  const order = orderOf(rounded);
  if (order >= 12 || order < -6) return `${sign}${digits[0]}${digits.length > 1 ? `.${digits.slice(1)}` : ""} × 10${superscript(order)}`;
  const point = digits.length + rounded.e; // digits before the decimal point
  const whole = point <= 0 ? "0" : digits.slice(0, point).padEnd(point, "0");
  const fraction = point >= digits.length ? "" : point <= 0 ? "0".repeat(-point) + digits : digits.slice(point);
  return sign + whole.replace(/\B(?=(\d{3})+$)/g, ",") + (fraction ? `.${fraction}` : "");
}

/** An exact amount re-expressed between units of one group; null when the units differ in kind. */
export function convert(amount, from, to) {
  const a = unitInfo(from);
  const b = unitInfo(to);
  return a && b && a.group === b.group ? { ...amount, e: amount.e + a.exponent - b.exponent } : null;
}

/**
 * The Convert answer for a typed value: {problem} in words, or {result,
 * formula} with the arithmetic and the relation between the units (one line
 * for the same unit). A power-of-ten shift moves the rounded digits
 * unchanged, so each "=" holds for the digits shown.
 */
export function conversion(value, from, to, options = {}) {
  const { amount } = readAmount(value, options);
  const exact = amount && convert(amount, from, to);
  if (!exact) return { problem: "Enter a number" };
  const shown = roundSignificant(exact);
  const side = rangeSide(shown);
  if (side === "above") return { problem: `More than 10${superscript(RANGE_EXPONENT)} ${to}. Choose a larger unit.` };
  if (side === "below") return { problem: `Less than 10${superscript(-RANGE_EXPONENT)} ${to}. Choose a smaller unit.` };
  const result = `${formatNumber(shown)} ${to}`;
  const shift = unitInfo(from).exponent - unitInfo(to).exponent;
  if (shift === 0) return { result, formula: [`${formatNumber(amount)} ${from} = ${result}`, "Same unit, nothing to convert."] };
  const size = Math.abs(shift);
  const factor = size <= 6 ? formatNumber({ n: 1n, d: 1n, e: size }) : `10${superscript(size)}`;
  const [larger, smaller] = shift > 0 ? [from, to] : [to, from];
  return {
    result,
    formula: [`${formatNumber(amount)} ${from} ${shift > 0 ? "×" : "÷"} ${factor} = ${result}`, `1 ${larger} = ${factor} ${smaller}`],
  };
}

/** Re-expresses an amount in the largest unit of its family that keeps it at 1 or above once rounded, else the smallest. */
export function readableUnit(amount, unit) {
  const units = UNIT_GROUPS.find((g) => g.id === unitInfo(unit).group).units.map(([symbol]) => symbol);
  const order = orderOf(roundSignificant(amount));
  const fit = [...units].reverse().find((u) => order + unitInfo(unit).exponent - unitInfo(u).exponent >= 0) ?? units[0];
  return { value: convert(amount, unit, fit), unit: fit };
}

/**
 * The message for each dilution field (stock, final, total), or null:
 * readAmount's, else one for a value not above zero, else one for a final
 * strength above the stock strength.
 */
export function dilutionFieldProblems(stock, final, total, options = {}) {
  const read = [stock, final, total].map((value) => readAmount(value, options));
  const problems = read.map(({ amount, problem }) => problem ?? (amount && amount.n <= 0n ? "Use a number above zero" : null));
  const [s, f] = read.map(({ amount }) => amount);
  if (!problems[0] && !problems[1] && s && f && minus(s, f).n < 0n) problems[1] = "Use at most the stock strength";
  return problems;
}

/**
 * Volume of an N× stock that makes `total` at `final` strength, as display
 * text: {problem} when an input or the answer is unusable, else {result,
 * detail, formula}. The stock volume is total × final ÷ stock and the diluent
 * total × (stock − final) ÷ stock, each exact before its one rounding. A
 * formula line says "=" only when its shown numbers give its shown answer
 * after rounding, else "≈".
 */
export function stockDilution(stock, final, total, unit, options = {}) {
  const [s, f, t] = [stock, final, total].map((value) => readAmount(value, options).amount);
  if (![s, f, t].every((amount) => amount && amount.n > 0n) || unitInfo(unit)?.group !== "volume") {
    return { problem: "Enter a stock strength, a final strength and a total volume above zero." };
  }
  const spare = minus(s, f);
  if (spare.n < 0n) {
    return { problem: `A ${formatNumber(s)}× stock cannot make a ${formatNumber(f)}× solution. The final strength must be at most the stock strength.` };
  }
  const [S, F, T] = [s, f, t].map(roundSignificant);
  const part = roundSignificant(dividedBy(times(t, f), s));
  const diluent = roundSignificant(dividedBy(times(t, spare), s));
  // Both are at most the total, which is in range, so only "below" can happen.
  for (const [what, amount] of [["stock volume", part], ["diluent volume", diluent]]) {
    if (rangeSide(amount)) return { problem: `The ${what} would be less than 10${superscript(-RANGE_EXPONENT)} ${unit}, outside the calculator's range.` };
  }
  const same = (a, b) => a.n === b.n && a.e === b.e;
  const equals = (exact, shown) => (same(roundSignificant(exact), shown) ? "=" : "≈");
  const show = (amount, u) => `${formatNumber(amount)} ${u}`;
  // "÷ 1 × 10¹⁵" would divide by 1 only, so a strength in powers of ten gets parentheses.
  const operand = (amount) => (formatNumber(amount).includes("×") ? `(${formatNumber(amount)})` : formatNumber(amount));
  const best = readableUnit(part, unit);
  const stockText = show(best.value, best.unit);
  return {
    result: `= ${stockText} of ${formatNumber(S)}× stock`,
    detail: `plus ${show(diluent, unit)} diluent, for ${show(T, unit)} at ${formatNumber(F)}×`,
    formula: [
      "stock volume = total volume × final ÷ stock",
      `${show(T, unit)} × ${operand(F)} ÷ ${operand(S)} ${equals(dividedBy(times(T, F), S), part)} ${show(part, unit)}${best.unit === unit ? "" : ` = ${stockText}`}`,
      `diluent = ${show(T, unit)} − ${show(part, unit)} ${equals(minus(T, part), diluent)} ${show(diluent, unit)}`,
    ],
  };
}

/** Picks a useful default target: the next larger unit, else the next smaller. */
export function defaultTargetUnit(unit) {
  const info = unitInfo(unit);
  if (!info) return null;
  const units = UNIT_GROUPS.find((g) => g.id === info.group).units.map(([s]) => s);
  const i = units.indexOf(unit);
  return units[i + 1] ?? units[i - 1] ?? unit;
}

/** Maps written variants (uL, μl, ml) to canonical symbols (µL, mL). */
export function normalizeUnit(raw) {
  let unit = raw.replace(/^[μu]/, "µ");
  if (/^[nµm]?l$/.test(unit)) unit = `${unit.slice(0, -1)}L`;
  return unit;
}

const QUANTITY_RE =
  /(?<![\w.,])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+) ?(nmol|[µμu]mol|mmol|mol|n[Ll]|[µμu][Ll]|m[Ll]|L|ng|[µμu]g|mg|kg|g|nM|[µμu]M|mM|M)(?![\wµμ/])/g;

/** Finds convertible quantities such as "500 µL" or "1.5 ml" in text. */
export function findQuantities(text) {
  const found = [];
  for (const match of text.matchAll(QUANTITY_RE)) {
    found.push({
      start: match.index,
      end: match.index + match[0].length,
      text: match[0],
      value: Number.parseFloat(match[1].replace(/,/g, "")),
      unit: normalizeUnit(match[2]),
    });
  }
  return found;
}

// ------------------------------------------------------------ documents

function asString(value) {
  return typeof value === "string" ? value : "";
}

export const MAX_DEPTH = 6;
const TEXT_ROLES = new Set(["text", "step", "description", "heading", "list", "meta"]);

function depthOf(value) {
  return Number.isInteger(value) ? Math.min(Math.max(value, 0), MAX_DEPTH) : 0;
}

function spanOf(value) {
  return Number.isInteger(value) && value > 1 ? value : 1;
}

/** Benchling's text for a formula whose inputs are missing or unusable. */
export const FORMULA_ERROR = "#VALUE!";

/**
 * Validates one cell. `result` is the locally computed value of a formula
 * without a saved result; a formula the calculator cannot read (#NAME?) keeps
 * showing its source.
 */
function normalizeCell(cell, result) {
  if (cell === null) return null;
  const out = { text: asString(cell?.text), bold: cell?.bold === true, rowSpan: spanOf(cell?.rowSpan), colSpan: spanOf(cell?.colSpan) };
  if (typeof cell?.formula === "string" && cell.formula) out.formula = cell.formula;
  if (cell?.error === true) out.error = true;
  if (!cell?.uncachedFormula || !result) return out;
  if (result.type === "error") return result.code === "#NAME?" ? out : { ...out, text: FORMULA_ERROR, error: true };
  const fixed = result.type === "number" && Number.isInteger(cell.precision) && cell.precision >= 0 && cell.precision <= 20;
  return { ...out, text: fixed ? result.value.toFixed(cell.precision) : result.display };
}

/** Validates one block and records how many flat lines it covers, or returns null. */
function normalizeBlock(block) {
  if (block?.type === "text") {
    const role = TEXT_ROLES.has(block.role) ? block.role : "text";
    const level = role === "heading" && [1, 2, 3].includes(block.level) ? block.level : 0;
    return { type: "text", role, depth: depthOf(block.depth), level, links: block.links, lineCount: 1 };
  }
  if (block?.type !== "table" || !Array.isArray(block.rows)) return null;
  const columns = Array.isArray(block.columns) ? block.columns.map(asString) : null;
  const rawGrid = hasFormulas(block.rawGrid) ? block.rawGrid : null;
  const computed = Boolean(rawGrid) && block.rows.some(row => Array.isArray(row?.cells) && row.cells.some(cell => cell?.uncachedFormula));
  const values = computed ? evaluateGrid(rawGrid) : null;
  const rows = block.rows.map((row, r) => ({
    label: typeof row?.label === "string" ? row.label : null,
    cells: Array.isArray(row?.cells) ? row.cells.map((cell, c) => normalizeCell(cell, values?.[r]?.[c])) : [],
  }));
  return {
    type: "table",
    depth: depthOf(block.depth),
    caption: asString(block.caption),
    columns,
    headerRow: block.headerRow === true,
    headerColumn: block.headerColumn === true,
    rows,
    ...(computed ? { computed } : {}),
    ...(rawGrid && block.calculator !== false ? { rawGrid } : {}),
    lineCount: rows.length + (columns ? 1 : 0),
  };
}

/** Returns the URL when it is an HTTPS Benchling tenant address without credentials, else null. */
export function benchlingUrl(url) {
  try {
    const parsed = new URL(url);
    const ok = parsed.protocol === "https:" && (parsed.hostname === "benchling.com" || parsed.hostname.endsWith(".benchling.com")) && !parsed.port && !parsed.username && !parsed.password;
    return ok ? parsed.href : null;
  } catch {
    return null;
  }
}

const RECORD_ID = /^(prt|etr|seq)_[A-Za-z0-9]+$/;

/** Keeps in-bounds, non-overlapping Benchling links for one line, ordered by start. */
export function normalizeLinks(raw, line) {
  const links = [];
  for (const link of Array.isArray(raw) ? raw : []) {
    const { start, end } = link ?? {};
    const url = benchlingUrl(link?.url);
    if (!url || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > line.length || start >= end) continue;
    links.push({ start, end, url, record: RECORD_ID.test(link.record) ? link.record : null });
  }
  links.sort((a, b) => a.start - b.start);
  const kept = [];
  for (const link of links) if (!kept.length || link.start >= kept.at(-1).end) kept.push(link);
  return kept;
}

/** Returns blocks that cover exactly `lines`; anything else falls back to plain lines. */
export function normalizeBlocks(raw, lines) {
  const blocks = Array.isArray(raw) ? raw.map(normalizeBlock) : null;
  if (!blocks || blocks.includes(null) || blocks.reduce((n, b) => n + b.lineCount, 0) !== lines.length) {
    return lines.map(() => ({ type: "text", role: "text", depth: 0, level: 0, links: [], lineCount: 1 }));
  }
  let li = 0;
  for (const block of blocks) {
    if (block.type === "text") block.links = normalizeLinks(block.links, lines[li]);
    li += block.lineCount;
  }
  return blocks;
}

/** Keeps well-formed {id, title, kind} sources of incoming links. */
function normalizeLinkedFrom(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter((source) => RECORD_ID.test(source?.id))
    .map((source) => ({ id: source.id, title: asString(source.title) || source.id, kind: asString(source.kind) }));
}

/** Validates one document; returns null when it has no usable id. */
export function normalizeDocument(raw) {
  if (!raw || typeof raw.id !== "string" || raw.id === "") return null;
  const sections = Array.isArray(raw.sections)
    ? raw.sections.map((section) => {
        const lines = Array.isArray(section?.lines) ? section.lines.filter((l) => typeof l === "string") : [];
        const intact = Array.isArray(section?.lines) && lines.length === section.lines.length;
        return { title: asString(section?.title), lines, blocks: normalizeBlocks(intact ? section?.blocks : null, lines) };
      })
    : null;
  return {
    id: raw.id,
    title: asString(raw.title) || raw.id,
    kind: asString(raw.kind),
    updated: asString(raw.updated),
    saved: asString(raw.saved),
    url: asString(raw.url),
    sections,
    linkedFrom: normalizeLinkedFrom(raw.linkedFrom),
  };
}

/** Validates the library payload into {documents, index}; throws when documents is missing. */
export function normalizeLibrary(json) {
  if (!json || !Array.isArray(json.documents)) throw new Error("Library response has no documents list.");
  const index = Array.isArray(json.index) ? json.index : [];
  return {
    documents: json.documents.map(normalizeDocument).filter(Boolean),
    index: index
      .map(normalizeDocument)
      .filter(Boolean)
      .map((header) => ({ ...header, sections: null })),
  };
}

/**
 * Builds the search corpus: loaded documents (full text) first, then headers
 * for records not loaded yet (title only). Each id appears once.
 */
export function searchCorpus(loaded, headers) {
  const seen = new Set(loaded.map((doc) => doc.id));
  return [...loaded, ...headers.filter((header) => !seen.has(header.id) && seen.add(header.id))];
}

/** Returns an http(s) URL string, or null for anything else. */
export function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/** Formats an ISO timestamp as local "YYYY-MM-DD HH:MM"; other strings pass through. */
export function formatTimestamp(value) {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Parses location.hash into {type: "home" | "files" | "protocols" | "doc" | "unknown", id?}. */
export function parseRoute(hash) {
  const value = (hash || "").replace(/^#/, "");
  if (value === "") return { type: "home" };
  if (value === "files") return { type: "files" };
  if (`#${value}` === PROTOCOLS_HASH) return { type: "protocols" };
  if (value.startsWith("doc/") && value.length > 4) {
    try {
      return { type: "doc", id: decodeURIComponent(value.slice(4)) };
    } catch {
      return { type: "unknown" };
    }
  }
  return { type: "unknown" };
}

export function docHash(id) {
  return `#doc/${encodeURIComponent(id)}`;
}

/**
 * Whether `id` can name a record in a route: a short string with no control
 * characters or surrounding spaces that docHash and parseRoute round-trip.
 */
export function isRouteId(id) {
  if (typeof id !== "string" || !id || id.trim() !== id || id.length > MAX_ID_LENGTH || /[\u0000-\u001f\u007f-\u009f]/.test(id)) return false;
  try {
    return parseRoute(docHash(id)).id === id;
  } catch {
    return false; // an unpaired surrogate cannot be encoded
  }
}

/** Records a desk tab's Back control remembers; older ones drop off. */
export const MAX_TRAIL = 50;

/**
 * Reads the Back trail a reader keeps in its frame's history entry:
 * [{id, title, scroll}], oldest first, at most MAX_TRAIL; anything malformed is dropped.
 */
export function readTrail(state) {
  const trail = Array.isArray(state?.readerTrail) ? state.readerTrail : [];
  return trail
    .filter((entry) => typeof entry?.id === "string" && entry.id && typeof entry.title === "string")
    .map(({ id, title, scroll }) => ({ id, title, scroll: Number.isFinite(scroll) && scroll > 0 ? scroll : 0 }))
    .slice(-MAX_TRAIL);
}

/**
 * The trail after the reader moves from `from` (the record shown, or null)
 * to record `to` (null for a route that names no record): `from` is added
 * when it is another record, and any entries for `to` at the end are dropped
 * so Back never leads to the record already showing.
 */
export function followTrail(trail, from, to) {
  const next = from && from.id !== to ? [...trail, from].slice(-MAX_TRAIL) : [...trail];
  while (to !== null && next.at(-1)?.id === to) next.pop();
  return next;
}

/** The Back control's accessible name: where it goes when that is known. */
export function backLabel(trail) {
  const last = trail.at(-1);
  return last ? `Back to ${last.title}` : "Back";
}

/** Stable key for a line: position plus a content hash, so edited text drops its check. */
export function lineKey(sectionIndex, lineIndex, text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${sectionIndex}.${lineIndex}.${hash.toString(16)}`;
}

/**
 * Pairs each block with the flat lines it covers. Text items carry the line,
 * its index and progress key. Table items split rows into header rows (no
 * checkbox) and body rows, and mark each cell as a "col" or "row" header or
 * plain data (header: null). Cells hidden under a merge are dropped.
 */
export function layoutSection(section, si) {
  const keyAt = (li) => (section.lines[li].trim() ? lineKey(si, li, section.lines[li]) : null);
  const items = [];
  let li = 0;
  for (const block of section.blocks) {
    if (block.type === "text") {
      items.push({ kind: "line", li, line: section.lines[li], key: keyAt(li), role: block.role, depth: block.depth, level: block.level, links: block.links });
      li += 1;
      continue;
    }
    const labelled = block.rows.some((row) => row.label !== null);
    const head = [];
    const body = [];
    if (block.columns) {
      const corner = labelled ? [{ text: "", bold: false, rowSpan: 1, colSpan: 1, header: null }] : [];
      const cells = block.columns.map((text) => ({ text, bold: false, rowSpan: 1, colSpan: 1, header: "col" }));
      head.push({ li: li++, key: null, cells: [...corner, ...cells] });
    }
    block.rows.forEach((row, r) => {
      const inHead = block.headerRow && r === 0;
      const cells = labelled ? [{ text: row.label ?? "", bold: false, rowSpan: 1, colSpan: 1, header: inHead ? "col" : "row" }] : [];
      row.cells.forEach((cell, c) => {
        if (cell) cells.push({ ...cell, header: inHead ? "col" : block.headerColumn && c === 0 ? "row" : null });
      });
      (inHead ? head : body).push({ li, key: inHead ? null : keyAt(li), cells });
      li += 1;
    });
    const caption = block.computed ? [block.caption, "Calculated from saved inputs"].filter(Boolean).join(" · ") : block.caption;
    items.push({ kind: "table", depth: block.depth, caption, head, body, ...(block.rawGrid ? { rawGrid: block.rawGrid } : {}) });
  }
  return items;
}

/**
 * Case-insensitive search. Every title match comes first and is never cut;
 * section-title and line matches follow, at most `limit` of them. Returns
 * {results, capped}; `capped` means more text matches exist than returned.
 */
export function searchDocuments(docs, query, limit = 50) {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return { results: [], capped: false };
  const hit = (doc, sectionIndex, lineIndex, text) => ({ docId: doc.id, docTitle: doc.title, docKind: doc.kind, sectionIndex, lineIndex, text });
  const titles = docs.filter((doc) => doc.title.toLowerCase().includes(q)).map((doc) => hit(doc, -1, -1, doc.title));
  const texts = [];
  for (const doc of docs) {
    for (const [si, section] of (doc.sections || []).entries()) {
      if (section.title.toLowerCase().includes(q)) texts.push(hit(doc, si, -1, section.title));
      for (const [li, line] of section.lines.entries()) {
        if (line.toLowerCase().includes(q)) texts.push(hit(doc, si, li, snippet(line, q)));
      }
      if (texts.length > limit) return { results: [...titles, ...texts.slice(0, limit)], capped: true };
    }
  }
  return { results: [...titles, ...texts], capped: false };
}

/**
 * Validates a server search answer into {query, terms, hits, total, truncated},
 * or returns null when it does not follow the contract at the top of this file.
 * Only the first SEARCH_MAX_* hits, snippets, parts and characters are read
 * and kept; dropping hits marks the answer truncated.
 */
export function normalizeSearchResults(json) {
  const first = (list, n) => list.slice(0, n);
  const part = (p) => typeof p?.text === "string" && typeof p.match === "boolean";
  const snippet = (s) => Array.isArray(s) && first(s, SEARCH_MAX_PARTS).every(part);
  const hit = (h) => isRouteId(h?.id) && typeof h.title === "string" && typeof h.kind === "string"
    && Array.isArray(h.snippets) && first(h.snippets, SEARCH_MAX_SNIPPETS).every(snippet);
  if (!json || typeof json.query !== "string" || !Array.isArray(json.hits)) return null;
  if (!Number.isInteger(json.total) || json.total < json.hits.length || typeof json.truncated !== "boolean") return null;
  const hits = first(json.hits, SEARCH_MAX_HITS);
  if (!hits.every(hit)) return null;
  return {
    query: json.query,
    terms: searchTerms(json.query),
    hits: hits.map(({ id, title, kind, snippets }) => ({
      id,
      title: title || id,
      kind,
      snippets: first(snippets, SEARCH_MAX_SNIPPETS).map((parts) =>
        first(parts, SEARCH_MAX_PARTS).map(({ text, match }) => ({ text: text.slice(0, SEARCH_MAX_PART_CHARS), match }))),
    })),
    total: json.total,
    truncated: json.truncated || hits.length < json.hits.length,
  };
}

/** What a search answer means: "show" its results, "fail" for a server error, else "fallback" to the reader's own search. */
export function searchOutcome(status, json) {
  if (status >= 500) return { action: "fail" };
  const results = status === 200 ? normalizeSearchResults(json) : null;
  return results ? { action: "show", results } : { action: "fallback" };
}

/** The terms a query searches for, as the server reads them: NFKC, lower case, split on whitespace. */
export function searchTerms(query) {
  return query.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
}

/** Where a record first holds any of `terms`: {sectionIndex, lineIndex (-1 for a section title)}, or null. */
export function firstMatch(doc, terms) {
  const has = (text) => {
    const folded = text.normalize("NFKC").toLowerCase();
    return terms.some((term) => folded.includes(term));
  };
  for (const [sectionIndex, section] of (doc.sections || []).entries()) {
    if (has(section.title)) return { sectionIndex, lineIndex: -1 };
    const lineIndex = section.lines.findIndex(has);
    if (lineIndex >= 0) return { sectionIndex, lineIndex };
  }
  return null;
}

function snippet(line, q, radius = 70) {
  const at = line.toLowerCase().indexOf(q);
  const start = Math.max(0, at - radius);
  const end = Math.min(line.length, at + q.length + radius);
  return `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`;
}

// ------------------------------------------------------- linked entries

/**
 * Saved record headers by id once the library has loaded (`libraryState` is
 * "loaded"), else null. While the library is "pending" or has "failed" no
 * record can be ruled out, so callers treat every record link as saved.
 */
export function savedRecords(libraryState, headers) {
  return libraryState === "loaded" ? new Map(headers.map((header) => [header.id, header])) : null;
}

const KIND_BY_PREFIX = { prt: "Protocol", etr: "Note", seq: "Sequence" };

/**
 * Lists, once each, the records and Benchling pages a document links to and
 * the saved records that link to it. `saved` comes from savedRecords; null
 * (library pending or failed) counts every record link as saved. Saved entries
 * come first, then the rest, each by title.
 * Entry = {key, id, url, title, kind, saved, direction: "from" | "to" | "both"}.
 */
export function linkedEntries(doc, saved) {
  const entries = new Map();
  const add = (entry, direction) => {
    const old = entries.get(entry.key);
    if (!old) entries.set(entry.key, { ...entry, direction });
    // Incoming entries are added last and carry the saved record's own title.
    else if (old.direction !== direction) Object.assign(old, { title: entry.title, kind: entry.kind, saved: true, direction: "both" });
  };
  for (const section of doc.sections || []) {
    let li = 0;
    for (const block of section.blocks) {
      for (const link of block.type === "text" ? block.links : []) {
        if (link.record === doc.id) continue;
        const header = link.record ? saved?.get(link.record) : null;
        const text = section.lines[li].slice(link.start, link.end).trim();
        add({
          key: link.record || link.url,
          id: link.record,
          url: link.url,
          title: header?.title || text || link.url,
          kind: header?.kind || KIND_BY_PREFIX[link.record?.slice(0, 3)] || "Benchling page",
          saved: Boolean(link.record) && (saved === null || Boolean(header)),
        }, "from");
      }
      li += block.lineCount;
    }
  }
  for (const source of doc.linkedFrom || []) add({ key: source.id, id: source.id, url: null, title: source.title, kind: source.kind, saved: true }, "to");
  const byTitle = (a, b) => a.title.localeCompare(b.title, "en", { sensitivity: "base" }) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  return [...entries.values()].sort((a, b) => b.saved - a.saved || byTitle(a, b));
}

/** Reads whether the sidebar group stored under `key` is collapsed on this device; unavailable storage reads as expanded. */
export function readCollapsed(storage, key) {
  try {
    return storage.getItem(key) === "true";
  } catch {
    return false;
  }
}

/** Remembers a sidebar group's state under `key`; returns false when storage is unavailable. */
export function writeCollapsed(storage, key, collapsed) {
  try {
    if (collapsed) storage.setItem(key, "true");
    else storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------- protocols

/** The index's protocols, in the index's title order. */
export function protocolHeaders(index) {
  return index.filter((header) => header.kind === "Protocol");
}

/** What the document pane says while the Protocols group is shown. */
export function protocolsDetail(libraryState, count) {
  if (libraryState !== "loaded") return "The library has not loaded, so the protocols cannot be listed.";
  return count ? "Choose a protocol from the Protocols list." : "No active protocols are saved.";
}

// --------------------------------------------------------------- outline

/** Fewest sections that make an Outline worth showing. */
export const OUTLINE_MIN_ENTRIES = 2;

/**
 * The open record's sections in reading order: each titled section (an
 * entry's dated day, a protocol's Description, Materials, Steps or step
 * heading) at level 0, then its heading lines at their heading level (1-3).
 * Entry = {sectionIndex, lineIndex (-1 for the section title), title, level}.
 */
export function outlineEntries(doc) {
  const entries = [];
  for (const [si, section] of (doc?.sections || []).entries()) {
    if (section.title.trim()) entries.push({ sectionIndex: si, lineIndex: -1, title: section.title.trim(), level: 0 });
    let li = 0;
    for (const block of section.blocks) {
      const title = block.type === "text" && block.role === "heading" ? section.lines[li].trim() : "";
      if (title) entries.push({ sectionIndex: si, lineIndex: li, title, level: block.level || 1 });
      li += block.lineCount;
    }
  }
  return entries;
}

/** Index of the entry being read: the last target whose top is at or above `line`; 0 above the first. */
export function currentOutlineIndex(tops, line) {
  let low = 0;
  let high = tops.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (tops[mid] <= line) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** "Updated <time> · Saved <date>" for whichever fields are present. */
export function metaText(doc) {
  return [doc.updated && `Updated ${formatTimestamp(doc.updated)}`, doc.saved && `Saved ${doc.saved}`].filter(Boolean).join(" · ");
}

// ------------------------------------------------------------- storage

/** Reads {checked: string[], place: string|null} for a document. */
export function readProgress(storage, docId) {
  try {
    const parsed = JSON.parse(storage.getItem(`${STORAGE_PREFIX}progress:${docId}`) || "null");
    if (parsed && Array.isArray(parsed.checked)) {
      return { checked: parsed.checked.filter((k) => typeof k === "string"), place: asString(parsed.place) || null };
    }
  } catch {
    // Unavailable or corrupt storage reads as no progress.
  }
  return { checked: [], place: null };
}

/** Writes progress; returns false when storage is unavailable. */
export function writeProgress(storage, docId, progress) {
  try {
    const key = `${STORAGE_PREFIX}progress:${docId}`;
    if (progress.checked.length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(progress));
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------- offline export

export function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

export function fileNameFor(doc) {
  const slug = doc.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
  return `${slug || "document"}.html`;
}

const OFFLINE_CSS = `
*{box-sizing:border-box}
body{margin:0;background-color:#5d7fa3;background-image:var(--wallpaper,none);background-size:cover;background-position:center;background-repeat:no-repeat;background-attachment:fixed;color:#222;font:15px/1.55 -apple-system,"Segoe UI",Roboto,Arial,sans-serif}
.window{max-width:860px;margin:16px auto;background:#c0c0c0;padding:3px;box-shadow:inset -1px -1px #0a0a0a,inset 1px 1px #dfdfdf,inset -2px -2px #808080,inset 2px 2px #fff}
.title-bar{background:linear-gradient(90deg,#000080,#1084d0);color:#fff;font:700 12px Arial,sans-serif;padding:4px 6px}
.page{background:#fff;margin:6px;padding:16px 20px;box-shadow:inset -1px -1px #fff,inset 1px 1px #808080,inset -2px -2px #dfdfdf,inset 2px 2px #0a0a0a}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:22px 0 6px;border-bottom:1px solid #c0c0c0}
.meta{font-size:13px;color:#444;margin:0;overflow-wrap:anywhere}
ul{list-style:none;margin:0;padding:0}li{display:flex;align-items:flex-start;gap:8px;padding:3px 0}li input{margin-top:5px;flex:none}
.text{white-space:pre-wrap;overflow-wrap:anywhere}.blank{height:10px}
li[data-depth="1"]{padding-left:22px}li[data-depth="2"]{padding-left:44px}li[data-depth="3"]{padding-left:66px}
li[data-depth="4"]{padding-left:88px}li[data-depth="5"]{padding-left:110px}li[data-depth="6"]{padding-left:132px}
.heading .text{font-weight:700}.heading[data-level="1"] .text{font-size:19px}.heading[data-level="2"] .text{font-size:17px}
.description .text,.meta .text{color:#555;font-style:italic}
li.table{display:block;padding-bottom:8px}.scroll{max-width:100%;overflow-x:auto}
table{border-collapse:collapse;font-size:14px;line-height:1.4}caption{text-align:left;font-weight:700;padding:2px 0 4px}
th,td{border:1px solid #c0c0c0;padding:3px 8px;text-align:left;vertical-align:top;white-space:pre-wrap;overflow-wrap:break-word;min-width:10ch;max-width:30ch}
th{background:#efefef}.bold{font-weight:700}.formula{cursor:help}tr>.error{background:#ffe4e4}td.mark{min-width:0;padding:3px 4px;border-color:transparent #c0c0c0 transparent transparent}td.mark input{margin:2px 0 0}
.mono .text{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px}
fieldset{margin:6px;border:1px solid #808080;font:12px Arial,sans-serif}
fieldset input,fieldset select,fieldset button{font:inherit;min-height:28px}
[hidden]{display:none!important}.calculator{max-width:420px}
.calc-tabs{display:flex;gap:2px;margin-bottom:-1px}.calc-tab{position:relative;padding:0 10px;border:1px solid #808080;background:#dfdfdf}
.calc-tab[aria-selected="true"]{background:#fff;border-bottom-color:#fff;font-weight:700}.calc-panel{padding:8px;border:1px solid #808080;background:#fff}
.calc-grid,.stock-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:start;gap:6px}
.calc-grid{grid-template-columns:minmax(0,1fr) auto minmax(0,1fr)}#unit-swap{align-self:end}.stock-grid .wide{grid-column:1/-1}
.calc-panel label{display:flex;flex-direction:column;gap:3px;min-width:0}.calc-panel input,.calc-panel select{width:100%}
.pair{display:flex;align-items:center;gap:4px}.pair input{flex:1 1 auto;min-width:0}.pair .pick{flex:0 0 76px}.times{flex:none;font-weight:700}
.pick{position:relative;display:block;min-width:0}.pick option{color:#222}
.pick select{-webkit-appearance:none;appearance:none;padding:3px 20px 3px 6px;border:1px solid #767676;border-radius:2px;color:transparent;background:linear-gradient(45deg,transparent 50%,#000 50%) right 10px top 50%/4px 4px no-repeat,linear-gradient(135deg,#000 50%,transparent 50%) right 6px top 50%/4px 4px no-repeat,#fff}
.pick-face{position:absolute;top:50%;left:6px;max-width:calc(100% - 28px);overflow:hidden;transform:translateY(-50%);white-space:nowrap;pointer-events:none}
.calc-answer{margin-top:8px}.calc-answer p{margin:0}.calc-result{font-size:15px;font-weight:700}.calc-answer .calc-detail{margin-top:2px;font-size:13px}
.calc-answer .calc-formula{margin-top:6px;padding-top:5px;border-top:1px solid #c0c0c0;color:#333;font-size:12px;line-height:1.45}
.calc-formula:empty{display:none}.calc-problem,.calc-hint{color:#a00000;font-size:13px}.calc-hint.calc-note{color:#333}
.calc-status{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media (forced-colors:active){.pair .pick{flex:none}.pick select{-webkit-appearance:auto;appearance:auto;background:Field;color:FieldText}.pick-face{display:none}}
output{font-weight:700}
@media (max-width:600px){.window{margin:6px}.page{padding:12px 14px}}
@media print{body{background:#fff}.window{box-shadow:none;margin:0}fieldset{display:none}}
`;

// ------------------------------------------------------------ calculator

/** Prepare a final volume from dry solute, or add liquid to a fixed starting volume.
 * Keep all conversions and comparisons exact until displaying the result.
 * `formula` is a list of lines; the first shows every input as it was read.
 */
export function prepareSolution(input, options = {}) {
  const scales = {...MASS_CONCENTRATION, ...MOLAR_CONCENTRATION};
  const zero = {n: 0n, d: 1n, e: 0};
  const scaled = (value, exponent) => ({...value, e: value.e + exponent});
  const positive = (raw, label, allowZero = false) => {
    const {amount, problem} = readAmount(raw, options);
    if (problem || !amount || amount.n < 0n || (!allowZero && amount.n === 0n)) {
      throw new RangeError(problem || `Enter a ${allowZero ? "non-negative" : "positive"} value for ${label}.`);
    }
    return amount;
  };
  const unitExponent = (unit, group) => {
    const info = unitInfo(unit);
    if (info?.group !== group) throw new RangeError("Choose compatible units.");
    return info.exponent;
  };
  const concentration = (raw, unit, label, allowZero) => {
    if (!Object.hasOwn(scales, unit)) throw new RangeError("Choose a concentration unit.");
    return scaled(positive(raw, label, allowZero), scales[unit]);
  };
  const targetIsMolar = Object.hasOwn(MOLAR_CONCENTRATION, input.targetUnit);
  const read = (name, raw, unit) => `${name} ${formatNumber(readAmount(raw, options).amount)} ${unit}`;
  const volumeText = (value, unit) => {
    const rounded = roundSignificant(value);
    if (rangeSide(rounded)) throw new RangeError("The resulting volume is outside the calculator’s supported range.");
    return formatNumber(rounded) + " " + unit;
  };
  try {
    const target = concentration(input.target, input.targetUnit, "target concentration", false);
    if (input.dry) {
      const info = unitInfo(input.soluteUnit);
      if (!info || !["mass", "amount"].includes(info.group)) throw new RangeError("Choose a mass or amount unit.");
      let amount = scaled(positive(input.solute, "solute amount"), info.exponent);
      if ((info.group === "amount") !== targetIsMolar) {
        const mw = positive(input.mw, "molecular weight");
        amount = targetIsMolar ? dividedBy(amount, mw) : times(amount, mw);
      }
      const litres = dividedBy(amount, target);
      const order = orderOf(roundSignificant(litres));
      const unit = order >= 0 ? "L" : order >= -3 ? "mL" : "µL";
      const volume = volumeText(scaled(litres, -unitExponent(unit, "volume")), unit);
      const base = targetIsMolar ? "mol" : "g";
      const inputs = [read("solute", input.solute, input.soluteUnit), read("target", input.target, input.targetUnit)];
      if ((info.group === "amount") !== targetIsMolar) inputs.push(read("molecular weight", input.mw, "g/mol"));
      return {volume, detail: "Dissolve the solute, then bring the solution to this volume.",
        formula: [`Read: ${inputs.join(", ")}`, `${formatNumber(amount)} ${base} ÷ ${formatNumber(target)} ${base}/L = ${volume}`]};
    }
    const startVolume = positive(input.volume, "starting volume");
    unitExponent(input.volumeUnit, "volume");
    const start = concentration(input.start, input.startUnit, "starting concentration", true);
    const added = input.mix ? concentration(input.added, input.addedUnit, "added liquid concentration", true) : zero;
    if ([input.startUnit, ...(input.mix ? [input.addedUnit] : [])].some(unit => Object.hasOwn(MOLAR_CONCENTRATION, unit) !== targetIsMolar)) {
      throw new RangeError("Choose compatible concentration units.");
    }
    const diff = minus(start, target);
    const gap = minus(target, added);
    if (diff.n !== 0n && diff.n * gap.n <= 0n) {
      throw new RangeError(input.mix ? "Choose a target between the two concentrations." : "The target exceeds the starting concentration. Adding solvent cannot reach it.");
    }
    const extra = diff.n === 0n ? zero : times(startVolume, dividedBy(diff, gap));
    const volume = volumeText(extra, input.volumeUnit);
    const finalVolume = volumeText(minus(startVolume, {...extra, n: -extra.n}), input.volumeUnit);
    const term = value => formatNumber(scaled(value, -scales[input.targetUnit]));
    // Near-equal concentrations can round to the same display value while their exact difference is nonzero.
    const differenceText = (left, right, difference) => {
      const a = term(left);
      const b = term(right);
      return a === b ? `(${term(difference)})` : `(${a} − ${b})`;
    };
    const note = !extra.n ? "Target already reached." : input.mix ? "Volumes assumed additive." : "Add solute-free solvent.";
    const inputs = [read("starting", input.start, input.startUnit), read("volume", input.volume, input.volumeUnit), read("target", input.target, input.targetUnit)];
    if (input.mix) inputs.push(read("added liquid", input.added, input.addedUnit));
    return {volume, detail: `Final volume ${finalVolume} · ${note}`,
      formula: [`Read: ${inputs.join(", ")}`, !extra.n ? "The starting solution already has the target concentration." :
        `${formatNumber(startVolume)} ${input.volumeUnit} × ${differenceText(start, target, diff)} ÷ ${differenceText(target, added, gap)} = ${volume}`]};
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return {problem: error.message};
  }
}

/** The Unit Calculator's tabs and panels; the reader window and saved files share it. */
export const CALCULATOR_HTML = `<div class="calc-tabs" role="tablist" aria-label="Calculator mode">
<button type="button" class="calc-tab" role="tab" id="calc-tab-convert" aria-controls="calc-convert" aria-selected="false" tabindex="-1">Convert units</button>
<button type="button" class="calc-tab" role="tab" id="calc-tab-stock" aria-controls="calc-stock" aria-selected="false" tabindex="-1">Stock dilution</button>
<button type="button" class="calc-tab" role="tab" id="calc-tab-solutions" aria-controls="calc-solutions" aria-selected="true">Make solution</button>
</div>
<div class="calc-panel" role="tabpanel" id="calc-convert" aria-labelledby="calc-tab-convert" hidden>
<div class="calc-grid">
<label>Unit family<span class="pick"><select id="unit-family"></select><span class="pick-face" aria-hidden="true"></span></span></label>
<span></span>
<label>Value<input id="unit-value" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" value="500" aria-describedby="unit-value-hint"><span class="calc-hint" id="unit-value-hint" aria-hidden="true" hidden></span></label>
<label>From<span class="pick"><select id="unit-from"></select><span class="pick-face" aria-hidden="true"></span></span></label>
<button type="button" id="unit-swap" aria-label="Swap units">⇄</button>
<label>To<span class="pick"><select id="unit-to"></select><span class="pick-face" aria-hidden="true"></span></span></label>
</div>
<div class="field calc-answer">
<p class="calc-result">= <output id="unit-result" for="unit-value unit-family unit-from unit-to" aria-live="polite"></output></p>
<p class="calc-formula" id="unit-formula"></p>
</div>
</div>
<div class="calc-panel" role="tabpanel" id="calc-stock" aria-labelledby="calc-tab-stock" hidden>
<div class="stock-grid">
<label>Stock strength<span class="pair"><input id="stock-strength" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" value="50" aria-describedby="stock-strength-hint"><span class="times" aria-hidden="true">×</span></span><span class="calc-hint" id="stock-strength-hint" aria-hidden="true" hidden></span></label>
<label>Final strength<span class="pair"><input id="final-strength" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" value="1" aria-describedby="final-strength-hint"><span class="times" aria-hidden="true">×</span></span><span class="calc-hint" id="final-strength-hint" aria-hidden="true" hidden></span></label>
<label class="wide">Total volume<span class="pair"><input id="total-volume" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" value="500" aria-describedby="total-volume-hint"><span class="pick"><select id="total-unit" aria-label="Total volume unit"></select><span class="pick-face" aria-hidden="true"></span></span></span><span class="calc-hint" id="total-volume-hint" aria-hidden="true" hidden></span></label>
</div>
<div class="field calc-answer" id="stock-output" aria-live="polite"></div>
</div>
${SOLUTION_HTML}
<p class="calc-status" id="calc-status" role="status"></p>`;

/** Script for saved files: the unit helpers and bindCalculator, scoped so nothing leaks. */
function calculatorScript() {
  const helpers = [
    unitInfo, familyLabel, scaleLabel, pow10, parseDecimal, localeDecimalComma, plainDecimal, superscript, orderOf, rangeSide, readAmount, commaReading,
    times, dividedBy, minus, roundSignificant, formatNumber, convert, conversion, readableUnit, dilutionFieldProblems,
    stockDilution, defaultTargetUnit, prepareSolution, bindSolution, selectOnFocus,
  ];
  return [
    "(() => {",
    `const UNIT_GROUPS = ${JSON.stringify(UNIT_GROUPS)};`,
    `const PREFIX_NAMES = ${JSON.stringify(PREFIX_NAMES)};`,
    `const SIGNIFICANT_DIGITS = ${SIGNIFICANT_DIGITS};`,
    `const RANGE_EXPONENT = ${RANGE_EXPONENT};`,
    `const MAX_ENTRY_LENGTH = ${MAX_ENTRY_LENGTH};`,
    `const MASS_CONCENTRATION = ${JSON.stringify(MASS_CONCENTRATION)};`,
    `const MOLAR_CONCENTRATION = ${JSON.stringify(MOLAR_CONCENTRATION)};`,
    ...helpers.map(String),
    `(${bindCalculator})(document);`,
    "})();",
  ].join("\n").replace(/<\/script/gi, "<\\/script");
}

/**
 * Selects a number field's whole text when it gains focus, by Tab, click or
 * tap, so typing replaces it. WebKit moves the caret after the click that
 * focused the field, so that click selects again once the event is over,
 * unless the value changed or a key, press or blur reached the field first; a
 * partial selection dragged by that press is kept, and a later press places
 * the caret as usual.
 */
export function selectOnFocus(input) {
  const selectAll = () => input.setSelectionRange(0, input.value.length);
  const collapsedOrWhole = () => input.selectionStart === input.selectionEnd || input.selectionEnd - input.selectionStart === input.value.length;
  let focusing = false;
  let later = null; // the deferred select, dropped once a key, an edit, a press or a blur reaches the field
  const cancel = () => {
    clearTimeout(later);
    later = null;
  };
  input.addEventListener("pointerdown", () => {
    cancel();
    focusing = input.ownerDocument.activeElement !== input;
  });
  for (const type of ["keydown", "input", "blur"]) input.addEventListener(type, cancel);
  input.addEventListener("focus", selectAll);
  input.addEventListener("click", () => {
    if (focusing && collapsedOrWhole()) {
      selectAll();
      const value = input.value;
      later = setTimeout(() => {
        later = null;
        if (input.value === value && input.ownerDocument.activeElement === input && collapsedOrWhole()) selectAll();
      });
    }
    focusing = false;
  });
}

/**
 * Wires CALCULATOR_HTML inside `doc`. It runs in the reader and inside saved
 * files, so it uses only the unit helpers that calculatorScript serializes.
 * Each picker is a native select whose closed face shows the short unit
 * ("mL") over its transparent text, while its menu lists full names.
 * `onTab` runs after the visible tab changes. Returns {prefill(amount, unit), focus()}.
 */
function bindCalculator(doc, { onTab } = {}) {
  const $ = (id) => doc.getElementById(id);
  const [family, value, from, to, totalUnit] = ["unit-family", "unit-value", "unit-from", "unit-to", "total-unit"].map($);
  const tabs = [$("calc-tab-convert"), $("calc-tab-stock"), $("calc-tab-solutions")];
  const numberFields = [...doc.querySelectorAll(".calc-panel input[inputmode=decimal]")];
  // The field's own words: a label's leading text, before its controls and hint.
  const fieldName = (input) => input.labels[0].firstChild.textContent.trim();
  // How this viewer writes decimals decides an entry like "1,234"; see parseDecimal.
  const options = { decimalComma: localeDecimalComma() };
  bindSolution(doc, (input) => prepareSolution(input, options));
  const unitsOf = (id) => UNIT_GROUPS.find((g) => g.id === id).units;
  const fill = (select, items) => select.replaceChildren(...items.map(([v, text]) => new Option(text, v)));
  const para = (className, text) => Object.assign(doc.createElement("p"), { className, textContent: text });
  const writeLines = (node, lines, boldFirst) => {
    node.replaceChildren();
    lines.forEach((text, i) => {
      if (i) node.append(doc.createElement("br"));
      node.append(boldFirst && !i ? Object.assign(doc.createElement("b"), { textContent: text }) : text);
    });
  };
  const setScales = (unit) => {
    for (const select of [from, to]) fill(select, unitsOf(unitInfo(unit).group).map(([u]) => [u, scaleLabel(u)]));
    from.value = unit;
    to.value = defaultTargetUnit(unit);
  };
  const showTab = (tab, focus) => {
    for (const t of tabs) {
      t.setAttribute("aria-selected", String(t === tab));
      t.tabIndex = t === tab ? 0 : -1;
      $(t.getAttribute("aria-controls")).hidden = t !== tab;
    }
    if (focus) tab.focus();
    onTab?.();
  };
  const update = () => {
    const converted = conversion(value.value, from.value, to.value, options);
    $("unit-result").textContent = converted.problem ?? converted.result;
    writeLines($("unit-formula"), converted.formula ?? []);
    const strengths = [$("stock-strength"), $("final-strength"), $("total-volume")];
    const answer = stockDilution(...strengths.map((input) => input.value), totalUnit.value, options);
    if (answer.problem) {
      $("stock-output").replaceChildren(para("calc-problem", answer.problem));
    } else {
      const formula = para("calc-formula", "");
      writeLines(formula, answer.formula, true);
      $("stock-output").replaceChildren(para("calc-result", answer.result), para("calc-detail", answer.detail), formula);
    }
    // Every rejected entry gets its message beside the field and aria-invalid;
    // an entry holding a comma that reads as a number also says how it was read.
    const strengthProblems = dilutionFieldProblems(...strengths.map((input) => input.value), options);
    const problems = new Map([[value, readAmount(value.value, options).problem], ...strengths.map((input, i) => [input, strengthProblems[i]])]);
    const readings = [];
    for (const input of numberFields) {
      const problem = problems.get(input);
      const note = commaReading(input.value, options);
      const hint = $(`${input.id}-hint`);
      hint.textContent = problem && note ? `${problem}. ${note}` : problem ?? note ?? "";
      hint.hidden = !problem && !note;
      hint.classList.toggle("calc-note", !problem && Boolean(note));
      if (problems.has(input)) input.setAttribute("aria-invalid", String(Boolean(problem)));
      if (note) readings.push(`${fieldName(input)}: ${note}`);
    }
    const status = readings.join(". ");
    if ($("calc-status").textContent !== status) $("calc-status").textContent = status;
    family.nextElementSibling.textContent = UNIT_GROUPS.find((g) => g.id === family.value).symbol;
    for (const select of [from, to, totalUnit]) select.nextElementSibling.textContent = select.value;
  };

  fill(family, UNIT_GROUPS.map((g) => [g.id, familyLabel(g)]));
  fill(totalUnit, unitsOf("volume").map(([u]) => [u, scaleLabel(u)]));
  family.value = "volume";
  totalUnit.value = "mL";
  setScales("mL");
  family.addEventListener("input", () => {
    setScales(unitsOf(family.value).find(([, exponent]) => exponent === -3)[0]);
    update();
  });
  $("unit-swap").addEventListener("click", () => {
    [from.value, to.value] = [to.value, from.value];
    update();
  });
  for (const input of new Set([...numberFields, from, to, totalUnit])) input.addEventListener("input", update);
  numberFields.forEach(selectOnFocus);
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => showTab(tab, false));
    tab.addEventListener("keydown", (event) => {
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      showTab(tabs[(next + tabs.length) % tabs.length], true);
    });
  });
  update();

  return {
    /** Prefills Convert from a document quantity; a volume also becomes the dilution total. */
    prefill(amount, unit) {
      const info = unitInfo(unit);
      if (!info) return;
      family.value = info.group;
      setScales(unit);
      value.value = String(amount);
      if (info.group === "volume") {
        $("total-volume").value = String(amount);
        totalUnit.value = unit;
      }
      if (info.group !== "volume" || tabs[1].getAttribute("aria-selected") !== "true") {
        showTab(tabs[0], false);
      }
      update();
    },
    /** Focuses and selects the main field of the visible tab. */
    focus() {
      const panel = $(tabs.find(tab => tab.getAttribute("aria-selected") === "true").getAttribute("aria-controls"));
      const field = panel.id === "calc-solutions"
        ? $(doc.querySelector('#calc-solutions input[value="dry"]').checked ? "solute" : "starting")
        : panel.id === "calc-stock" ? $("total-volume") : value;
      field.focus();
      field.select();
    },
  };
}

const OFFLINE_FALLBACK = "linear-gradient(180deg,#45699a 0%,#8ea9c6 58%,#6d8f58 70%,#557a42 100%)";

/** CSS value for the offline background: embedded photo over the photographic fallback. */
export function offlineBackground(wallpaperDataUrl) {
  const ok = typeof wallpaperDataUrl === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(wallpaperDataUrl);
  return ok ? `url("${wallpaperDataUrl}"),${OFFLINE_FALLBACK}` : OFFLINE_FALLBACK;
}

/**
 * Builds a self-contained HTML file for offline reading, with a working
 * Unit Calculator. `wallpaper` is an optional base64 image data URL.
 */
export function buildOfflineHtml(doc, checkedKeys = new Set(), { wallpaper = null, sheetCss = "", calculatorCss = "" } = {}) {
  const source = safeUrl(doc.url);
  const meta = [doc.kind, metaText(doc)].filter(Boolean);
  const box = (key, label) => `<input type="checkbox" aria-label="${escapeHtml(label)}"${checkedKeys.has(key) ? " checked" : ""}>`;
  const cell = (c) => {
    const tag = c.header ? "th" : "td";
    const classes = [c.bold && "bold", c.formula && "formula", c.error && "error"].filter(Boolean).join(" ");
    const attrs = [c.header && ` scope="${c.header}"`, c.rowSpan > 1 && ` rowspan="${c.rowSpan}"`, c.colSpan > 1 && ` colspan="${c.colSpan}"`, classes && ` class="${classes}"`, c.formula && ` title="${escapeHtml(c.formula)}"`];
    return `<${tag}${attrs.filter(Boolean).join("")}>${escapeHtml(c.text)}</${tag}>`;
  };
  const row = (entry) => `<tr><td class="mark">${entry.key ? box(entry.key, "Mark row") : ""}</td>${entry.cells.map(cell).join("")}</tr>`;
  const item = (it) => {
    if (it.kind === "table") {
      const caption = it.caption ? `<caption>${escapeHtml(it.caption)}</caption>` : "";
      const head = it.head.length ? `<thead>${it.head.map(row).join("")}</thead>` : "";
      const calculator = it.rawGrid ? `<div data-sheet-grid="${sheetGridAttribute(it.rawGrid)}"></div>` : "";
      return `<li class="table" data-depth="${it.depth}">${calculator}<div class="scroll"><table>${caption}${head}<tbody>${it.body.map(row).join("")}</tbody></table></div></li>`;
    }
    if (!it.key) return `<li class="blank" data-depth="${it.depth}" aria-hidden="true"></li>`;
    const level = it.level ? ` data-level="${it.level}"` : "";
    let text = "";
    let at = 0;
    for (const link of it.links) {
      text += `${escapeHtml(it.line.slice(at, link.start))}<a href="${escapeHtml(link.url)}">${escapeHtml(it.line.slice(link.start, link.end))}</a>`;
      at = link.end;
    }
    text += escapeHtml(it.line.slice(at));
    return `<li class="${it.role}" data-depth="${it.depth}"${level}>${box(it.key, "Mark line")}<span class="text">${text}</span></li>`;
  };
  const sections = (doc.sections || [])
    .map((section, si) => {
      const heading = section.title ? `<h2>${escapeHtml(section.title)}</h2>\n` : "";
      return `<section>${heading}<ul>\n${layoutSection(section, si).map(item).join("\n")}\n</ul></section>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(doc.title)}</title>
<style>:root{--wallpaper:${offlineBackground(wallpaper)}}${OFFLINE_CSS}
${calculatorCss}
${sheetCss}</style>
</head>
<body>
<main class="window${doc.kind === "Sequence" ? " mono" : ""}">
<div class="title-bar">${escapeHtml(doc.title)}</div>
<fieldset class="calculator"><legend>Unit Calculator</legend>
${CALCULATOR_HTML}
</fieldset>
<article class="page">
<h1>${escapeHtml(doc.title)}</h1>
<p class="meta">${meta.map(escapeHtml).join(" · ")}</p>
${source ? `<p class="meta">Source: <a href="${escapeHtml(source)}">${escapeHtml(source)}</a></p>` : ""}
${sections}
</article>
</main>
<script>
${calculatorScript()}
${doc.sections?.some(section => section.blocks?.some(block => block.rawGrid)) ? offlineSheetScript() : ""}
</script>
</body>
</html>
`;
}

// ------------------------------------------------------------------ UI

class NotFoundError extends Error {}

/**
 * A search result link to record `docId`. Choosing it calls `open(event,
 * target)` with the link's `resultTarget`, which starts as `target` and
 * which showResults may replace.
 */
export function resultLink(docId, target, open, ...children) {
  const link = el("a", { href: docHash(docId), className: "result-link", "data-doc": docId }, ...children);
  link.resultTarget = target;
  link.addEventListener("click", (event) => open(event, link.resultTarget));
  return link;
}

/**
 * Shows `heading` and resultLink `links` in `view` ({heading, list, search}
 * elements). A list that would look the same keeps its nodes, so focus stays
 * and nothing is announced again, and its links take the new targets. A new
 * list keeps keyboard focus on the result for the same record, else on the
 * first result, else on the search field.
 */
export function showResults(view, heading, links) {
  const rows = links.map((link) => el("li", {}, link));
  if (view.heading.textContent === heading && view.list.innerHTML === rows.map((row) => row.outerHTML).join("")) {
    [...view.list.children].forEach((row, i) => (row.firstElementChild.resultTarget = links[i].resultTarget));
    return;
  }
  const focused = view.list.contains(document.activeElement) ? document.activeElement.closest(".result-link") : null;
  view.heading.textContent = heading;
  const list = document.createDocumentFragment();
  for (const row of rows) list.append(row);
  view.list.replaceChildren(list);
  if (!focused) return;
  const same = links.find((link) => link.dataset.doc === focused.dataset.doc);
  (same ?? links[0] ?? view.search).focus();
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key in node && typeof value !== "string") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

/** Appends text with query matches wrapped in <mark>, built from text nodes only. */
function appendHighlighted(parent, text, query) {
  const q = query.trim().toLowerCase();
  if (q.length < 2) {
    parent.append(text);
    return;
  }
  const lower = text.toLowerCase();
  let from = 0;
  for (let at = lower.indexOf(q); at !== -1; at = lower.indexOf(q, from)) {
    parent.append(text.slice(from, at), el("mark", { text: text.slice(at, at + q.length) }));
    from = at + q.length;
  }
  parent.append(text.slice(from));
}

export function createReader(root = document, { fetchImpl = fetch.bind(globalThis), storage = localStorage } = {}) {
  const $ = (id) => root.getElementById(id);
  const ui = {
    reader: $("reader"),
    windowTitle: $("window-title"),
    back: $("back"),
    libraryToggle: $("library-toggle"),
    library: $("library"),
    protocols: $("protocol-group"),
    protocolsToggle: $("protocols-toggle"),
    protocolList: $("protocol-list"),
    linked: $("linked"),
    linkedToggle: $("linked-toggle"),
    linkedList: $("linked-list"),
    outline: $("outline"),
    outlineToggle: $("outline-toggle"),
    outlineList: $("outline-list"),
    docList: $("doc-list"),
    libraryMessage: $("library-message"),
    search: $("search"),
    results: $("results"),
    resultsHeading: $("results-heading"),
    resultList: $("result-list"),
    doc: $("doc"),
    unitsToggle: $("units-toggle"),
    units: $("units"),
    unitsClose: $("units-close"),
    calculator: $("calculator"),
    download: $("download"),
    source: $("source-link"),
    statusKind: $("status-kind"),
    statusUpdated: $("status-updated"),
    statusProgress: $("status-progress"),
  };

  const state = {
    library: [],
    headers: [],
    protocols: [], // the index's protocol headers, by title
    cache: new Map(),
    current: null,
    progress: { checked: [], place: null },
    storageOk: true,
    nav: 0,
    abort: null,
    query: "",
    target: null,
    libraryState: "pending", // "pending" | "loaded" | "failed"; see savedRecords.
    sheets: new Map(),
    serverSearch: true, // false once the server answers that it has no search route
    searchTimer: 0,
    searchAbort: null,
    found: null, // {query, action, results?}: the server's answer for `query`
    unitsOpener: null,
    calculator: null,
    trail: readTrail(history.state), // Back, inside a desk tab; see followTrail.
    outline: [], // [{entry, button, target}] for the open record
    outlinePinned: null, // the chosen outline item, current while its section is in view
    returning: null, // the trail entry Back is returning to
  };

  // ---- data

  async function fetchJson(url, signal) {
    const response = await fetchImpl(url, { signal, headers: { Accept: "application/json" } });
    if (response.status === 404) throw new NotFoundError(`Not found: ${url}`);
    if (!response.ok) throw new Error(`Server returned ${response.status} for ${url}`);
    return response.json();
  }

  async function loadLibrary() {
    state.libraryState = "pending";
    ui.libraryMessage.hidden = false;
    ui.libraryMessage.replaceChildren("Loading library…");
    try {
      const { documents, index } = normalizeLibrary(await fetchJson(API.library));
      state.library = documents;
      state.headers = [...documents.map((doc) => ({ ...doc, sections: null })), ...index];
      state.protocols = protocolHeaders(index);
      for (const doc of state.library) if (doc.sections) state.cache.set(doc.id, doc);
      state.libraryState = "loaded";
      ui.libraryMessage.hidden = state.library.length > 0;
      ui.libraryMessage.replaceChildren("The library is empty.");
    } catch (error) {
      state.library = [];
      state.headers = [];
      state.protocols = [];
      state.libraryState = "failed";
      ui.libraryMessage.replaceChildren(
        `Could not load the library. ${error.message} `,
        el("button", { type: "button", text: "Retry", onclick: () => loadLibrary().then(route) }),
      );
    }
    renderLibrary();
  }

  async function getDocument(id, signal) {
    if (state.cache.has(id)) return state.cache.get(id);
    const doc = normalizeDocument(await fetchJson(API.document(id), signal));
    if (!doc) throw new Error("The server returned an invalid document.");
    doc.sections ??= [];
    state.cache.set(id, doc);
    return doc;
  }

  // ---- routing

  async function route() {
    const token = ++state.nav;
    state.abort?.abort();
    state.abort = new AbortController();
    const { signal } = state.abort;
    closeLibraryDrawer();
    let r = parseRoute(location.hash);
    const returning = state.returning;
    state.returning = null;
    if (r.type === "files") {
      location.replace(EXPLORER_URL);
      return;
    }
    if (r.type === "home") {
      const first = state.library[0];
      if (!first) {
        showMessage("No document selected", "Pick a document from the library, or open Files.");
        return;
      }
      history.replaceState(history.state, "", docHash(first.id));
      r = { type: "doc", id: first.id };
    }
    const from = state.current && returning?.id !== r.id ? { id: state.current.id, title: state.current.title, scroll: ui.doc.scrollTop } : null;
    setTrail(followTrail(state.trail, from, r.type === "doc" ? r.id : null));
    if (r.type === "unknown") {
      showNotFound(location.hash);
      return;
    }
    if (r.type === "protocols") {
      showProtocols();
      return;
    }
    showMessage("Loading…", "", true);
    try {
      const doc = await getDocument(r.id, signal);
      if (token !== state.nav) return;
      renderDocument(doc);
      if (returning) ui.doc.scrollTop = returning.scroll;
    } catch (error) {
      if (token !== state.nav || error.name === "AbortError") return;
      if (error instanceof NotFoundError) showNotFound(r.id);
      else showMessage("Could not open this document", error.message, false, () => route());
    }
  }

  // ---- back

  /** Stores the trail in this frame's history entry and updates the Back control. */
  function setTrail(trail) {
    state.trail = trail;
    history.replaceState({ ...history.state, readerTrail: trail }, "", location.href);
    const label = backLabel(trail);
    ui.back.disabled = trail.length === 0;
    ui.back.setAttribute("aria-label", label);
    ui.back.title = label;
  }

  /** Returns this tab to the record it showed before, at the place it was left. */
  function goBack() {
    const entry = state.trail.at(-1);
    if (!entry) return;
    state.returning = entry;
    setTrail(state.trail.slice(0, -1));
    if (ui.back.disabled) ui.doc.focus({ preventScroll: true });
    location.replace(docHash(entry.id));
  }

  // ---- library + search

  /** A library row; `withMeta` adds the kind and saved date under the title. */
  function libraryRow(doc, withMeta) {
    const meta = [doc.kind, doc.saved && `saved ${doc.saved}`].filter(Boolean).join(" · ");
    return el(
      "li",
      {},
      el(
        "a",
        {
          href: docHash(doc.id),
          className: "doc-link",
          "aria-current": state.current?.id === doc.id ? "page" : "false",
        },
        iconImage(document, { name: doc.title, kind: doc.kind, type: "document" }, { className: "icon" }),
        el("span", { className: "doc-link-text" }, el("span", { className: "doc-link-title", text: doc.title }), withMeta ? el("span", { className: "doc-link-meta", text: meta }) : null),
      ),
    );
  }

  function renderLibrary() {
    ui.docList.replaceChildren(...state.library.map((doc) => libraryRow(doc, true)));
    ui.protocolsToggle.textContent = `Protocols (${state.protocols.length})`;
    ui.protocolList.replaceChildren(
      ...(state.protocols.length ? state.protocols.map((doc) => libraryRow(doc, false)) : [el("li", { className: "linked-empty", text: "No saved protocols." })]),
    );
    showProtocolGroup();
  }

  /** The Protocols group shows once the library has loaded, and gives way to search results. */
  function showProtocolGroup() {
    ui.protocols.hidden = state.libraryState !== "loaded" || !ui.results.hidden;
  }

  /** The #protocols route: no record open, the group expanded and in reach, the phone drawer open. */
  function showProtocols() {
    if (state.query) {
      ui.search.value = "";
      onSearch();
    }
    showMessage("Protocols", protocolsDetail(state.libraryState, state.protocols.length));
    setProtocolsCollapsed(false);
    writeCollapsed(storage, PROTOCOLS_COLLAPSED_KEY, false);
    ui.library.scrollTop = 0;
    openLibraryDrawer(true);
  }

  function setProtocolsCollapsed(collapsed) {
    ui.protocolsToggle.setAttribute("aria-expanded", String(!collapsed));
    ui.protocolList.hidden = collapsed;
  }

  function renderResults() {
    const q = state.query.trim();
    ui.results.hidden = q.length < 2;
    showProtocolGroup();
    if (ui.results.hidden) return;
    const answer = state.found?.query === q ? state.found : null;
    if (answer?.action === "show") renderServerResults(answer.results);
    else renderLocalResults(q, answer?.action === "fail");
  }

  const resultsView = { heading: ui.resultsHeading, list: ui.resultList, search: ui.search };

  /** Every saved record's hits from the server: title, kind and snippets with their matches marked. */
  function renderServerResults({ hits, total, truncated, terms }) {
    const count = (n) => (n === 1 ? "1 match" : `${n} matches`);
    const heading = !total ? "No matches" : truncated ? `${count(total)}, first ${hits.length} shown` : count(total);
    showResults(resultsView, heading, hits.map((hit) => {
      const title = el("span", { className: "result-where" });
      appendHighlighted(title, hit.title, state.query);
      const snippets = hit.snippets.map((parts) =>
        el("span", { className: "result-text" }, ...parts.map(({ text, match }) => (match ? el("mark", { text }) : text))));
      const target = { docId: hit.id, sectionIndex: -1, lineIndex: -1, terms };
      return resultLink(hit.id, target, openResult, title, el("span", { className: "result-kind", text: hit.kind || "Document" }), ...snippets);
    }));
  }

  /** Titles and the text of loaded records; `failed` says the server's search failed. */
  function renderLocalResults(q, failed) {
    const { results, capped } = searchDocuments(searchCorpus([...state.cache.values()], state.headers), q);
    const heading = !results.length ? "No matches" : results.length === 1 ? "1 match" : `${results.length}${capped ? "+" : ""} matches`;
    const shown = failed ? `Search of all records failed. ${results.length ? `${heading} in titles and opened records` : "Titles and opened records: no matches"}` : heading;
    showResults(resultsView, shown, results.map((result) => {
      // Title hits show the highlighted title and kind; text hits show where they are.
      const isTitle = result.sectionIndex < 0;
      const section = isTitle ? "" : state.cache.get(result.docId).sections[result.sectionIndex].title;
      const text = el("span", { className: isTitle ? "result-where" : "result-text" });
      appendHighlighted(text, result.text, q);
      const label = isTitle ? result.docKind || "Document" : [result.docTitle, section].filter(Boolean).join(" › ");
      return resultLink(
        result.docId,
        result,
        openResult,
        isTitle ? text : el("span", { className: "result-where", text: label }),
        isTitle ? el("span", { className: "result-kind", text: label }) : text,
      );
    }));
  }

  /** Opens a result at its place; one in the open record is revealed without navigating. */
  function openResult(event, target) {
    state.target = target;
    if (state.current?.id === target.docId) {
      event.preventDefault();
      closeLibraryDrawer();
      revealTarget();
    }
  }

  /** Asks the server to search every record after a pause, superseding any earlier request. */
  function queueServerSearch() {
    clearTimeout(state.searchTimer);
    state.searchAbort?.abort();
    state.searchAbort = null;
    const q = state.query.trim();
    if (!state.serverSearch || q.length < 2 || state.found?.query === q) return;
    state.searchTimer = setTimeout(() => serverSearch(q), SEARCH_DELAY_MS);
  }

  async function serverSearch(q) {
    const controller = new AbortController();
    state.searchAbort = controller;
    let outcome;
    try {
      const response = await fetchImpl(API.search(q), { signal: controller.signal, headers: { Accept: "application/json" } });
      if (response.status === 404) state.serverSearch = false; // an older server without the route
      outcome = searchOutcome(response.status, response.status === 200 ? await response.json() : null);
    } catch {
      outcome = { action: "fallback" }; // offline, aborted or not JSON
    }
    if (controller !== state.searchAbort || state.query.trim() !== q) return; // a later query superseded this one
    state.searchAbort = null;
    state.found = { query: q, ...outcome };
    try {
      renderResults();
    } catch {
      state.found = { query: q, action: "fallback" }; // an answer that cannot be shown is treated as no answer
      renderResults();
    }
  }

  function onSearch() {
    state.query = ui.search.value;
    queueServerSearch();
    renderResults();
    if (state.query.trim().length >= 2) openLibraryDrawer(false);
    if (state.current) renderBody(state.current);
  }

  // ---- linked entries

  const DIRECTIONS = { from: "links from here", to: "links to here", both: "links both ways" };

  /** Shows Linked Entries for the open document and hides it when none is open. */
  function renderLinked(doc) {
    ui.linked.hidden = !doc;
    if (!doc) return;
    const entries = linkedEntries(doc, savedRecords(state.libraryState, state.headers));
    ui.linkedToggle.textContent = `Linked Entries (${entries.length})`;
    ui.linkedList.replaceChildren(
      ...(entries.length ? entries.map(linkedRow) : [el("li", { className: "linked-empty", text: "No linked entries." })]),
    );
  }

  /** A Library-style row: saved records open here, anything else opens Benchling in a new tab. */
  function linkedRow(entry) {
    const meta = [entry.kind, DIRECTIONS[entry.direction], !entry.saved && "opens Benchling"].filter(Boolean).join(" · ");
    const icon = entry.saved
      ? iconImage(document, { name: entry.title, kind: entry.kind, type: "document" }, { className: "icon" })
      : el("img", { className: "icon", src: "assets/icons/world.ico", alt: "" });
    const target = entry.saved
      ? { href: docHash(entry.id) }
      : { href: entry.url, target: "_blank", rel: "noopener noreferrer", title: entry.url };
    return el(
      "li",
      {},
      el(
        "a",
        { className: "doc-link", ...target },
        icon,
        el("span", { className: "doc-link-text" }, el("span", { className: "doc-link-title", text: entry.title }), el("span", { className: "doc-link-meta", text: meta })),
      ),
    );
  }

  function setLinkedCollapsed(collapsed) {
    ui.linkedToggle.setAttribute("aria-expanded", String(!collapsed));
    ui.linkedList.hidden = collapsed;
  }

  // ---- outline

  /** Lists the open record's sections, or hides the Outline when it has fewer than two. */
  function renderOutline(doc) {
    const entries = doc ? outlineEntries(doc) : [];
    ui.outline.hidden = entries.length < OUTLINE_MIN_ENTRIES;
    state.outline = ui.outline.hidden ? [] : entries.map((entry, i) => {
      const button = el("button", { type: "button", className: "outline-link", "data-level": String(entry.level), title: entry.title },
        el("span", { className: "outline-text", text: entry.title }));
      button.addEventListener("click", () => goToOutline(i));
      return { entry, button, target: null };
    });
    state.outlinePinned = null;
    ui.outlineList.replaceChildren(...state.outline.map(({ button }) => el("li", {}, button)));
  }

  /** Finds each outline item's place in the rendered document; runs after every body render. */
  function placeOutline() {
    const sections = ui.doc.querySelectorAll(".doc-section");
    for (const item of state.outline) {
      const section = sections[item.entry.sectionIndex];
      item.target = item.entry.lineIndex < 0 ? section?.querySelector(".section-title") : section?.querySelector(`[data-line="${item.entry.lineIndex}"]`);
    }
    markOutline();
  }

  /** Scrolls a section into view and focuses it; the phone drawer closes first. */
  function goToOutline(i) {
    const { target } = state.outline[i];
    if (!target) return;
    closeLibraryDrawer();
    target.tabIndex = -1;
    target.scrollIntoView({ block: "start" });
    target.focus({ preventScroll: true });
    state.outlinePinned = i;
    markOutline();
  }

  /** Marks the item for the section being read, and keeps it in view inside the list. */
  function markOutline() {
    if (!state.outline.length) return;
    const top = ui.doc.getBoundingClientRect().top;
    const pinned = state.outline[state.outlinePinned]?.target?.getBoundingClientRect();
    if (!pinned || pinned.bottom < top || pinned.top > top + ui.doc.clientHeight) state.outlinePinned = null;
    // The section at the reading line near the top; at the very end, the last one in view.
    const atEnd = ui.doc.scrollTop + ui.doc.clientHeight >= ui.doc.scrollHeight - 1;
    const line = atEnd ? ui.doc.clientHeight - 1 : 48;
    const placed = state.outline.filter((item) => item.target);
    const index = state.outlinePinned ?? state.outline.indexOf(placed[currentOutlineIndex(placed.map((item) => item.target.getBoundingClientRect().top - top), line)]);
    state.outline.forEach(({ button }, i) => {
      if (i === index) button.setAttribute("aria-current", "location");
      else button.removeAttribute("aria-current");
    });
    const button = state.outline[index]?.button;
    const list = ui.outlineList;
    if (!button || list.hidden) return;
    if (button.offsetTop < list.scrollTop) list.scrollTop = button.offsetTop;
    else if (button.offsetTop + button.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = button.offsetTop + button.offsetHeight - list.clientHeight;
  }

  function setOutlineCollapsed(collapsed) {
    ui.outlineToggle.setAttribute("aria-expanded", String(!collapsed));
    ui.outlineList.hidden = collapsed;
  }

  // ---- document view

  function showMessage(title, detail, busy = false, retry = null) {
    state.current = null;
    setChrome(null);
    if (busy) ui.statusKind.textContent = "Loading";
    ui.doc.setAttribute("aria-busy", String(busy));
    ui.doc.replaceChildren(
      el(
        "div",
        { className: "message" },
        el("h2", { text: title }),
        detail ? el("p", { text: detail }) : null,
        retry ? el("button", { type: "button", text: "Retry", onclick: retry }) : null,
      ),
    );
  }

  function showNotFound(what) {
    state.current = null;
    setChrome(null);
    ui.doc.setAttribute("aria-busy", "false");
    const first = state.library[0];
    ui.doc.replaceChildren(
      el(
        "div",
        { className: "message" },
        el("h2", { text: "Document not found" }),
        el("p", { text: `Nothing matches “${what}”. It may have been renamed or not saved locally yet.` }),
        el(
          "p",
          { className: "message-actions" },
          first ? el("a", { className: "button", href: docHash(first.id), text: `Open ${first.title}` }) : null,
          el("a", { className: "button", href: EXPLORER_URL, text: "Browse files" }),
        ),
      ),
    );
  }

  function setChrome(doc) {
    const title = doc ? `${doc.title} - Notebook Reader` : "Notebook Reader";
    ui.windowTitle.textContent = title;
    root.title = title;
    ui.download.disabled = !doc;
    const source = doc && safeUrl(doc.url);
    ui.source.hidden = !source;
    if (source) ui.source.href = source;
    else ui.source.removeAttribute("href");
    ui.statusKind.textContent = doc ? doc.kind || "Document" : "Ready";
    ui.statusUpdated.textContent = doc ? metaText(doc) : "";
    renderLibrary();
    renderLinked(doc);
    renderOutline(doc);
  }

  function renderDocument(doc) {
    state.current = doc;
    state.progress = readProgress(storage, doc.id);
    state.storageOk = true;
    state.sheets = new Map();
    setChrome(doc);
    ui.doc.setAttribute("aria-busy", "false");
    ui.doc.dataset.kind = doc.kind;
    renderBody(doc);
    ui.doc.scrollTop = 0;
    if (state.target?.docId === doc.id) revealTarget();
    else if (state.progress.place) revealLine(state.progress.place, false);
    state.target = null;
  }

  function renderBody(doc) {
    const checked = new Set(state.progress.checked);
    const header = el(
      "header",
      { className: "doc-header" },
      doc.kind ? el("p", { className: "doc-kind", text: doc.kind }) : null,
      el("h2", { className: "doc-title", id: "doc-title" }),
      metaText(doc) ? el("p", { className: "doc-meta", text: metaText(doc) }) : null,
      el(
        "div",
        { className: "doc-actions" },
        el("button", { type: "button", id: "jump-place", text: "Go to my place", disabled: !state.progress.place, onclick: () => revealLine(state.progress.place, true) }),
        el("button", { type: "button", id: "clear-checks", text: "Clear checks", disabled: checked.size === 0, onclick: clearChecks }),
      ),
    );
    appendHighlighted(header.querySelector(".doc-title"), doc.title, state.query);
    const sections = doc.sections.map((section, si) => {
      const heading = section.title ? el("h3", { className: "section-title" }) : null;
      if (heading) appendHighlighted(heading, section.title, state.query);
      const items = layoutSection(section, si).map((item) => (item.kind === "table" ? renderTable(item, checked) : renderLine(item, checked)));
      return el("section", { className: "doc-section" }, heading, el("ul", { className: "lines" }, ...items));
    });
    const empty = doc.sections.length === 0 ? el("p", { className: "message", text: "This document has no saved text." }) : null;
    ui.doc.replaceChildren(...[header, ...sections, empty].filter(Boolean));
    updateProgressStatus();
    placeOutline();
  }

  /**
   * Appends a line with its Benchling links, convertible quantities and query
   * matches. Links to locally saved records open here; others open Benchling.
   * Without a library to check against, every record link opens here.
   */
  function appendRichText(parent, line, links = []) {
    const saved = savedRecords(state.libraryState, state.headers);
    let at = 0;
    for (const link of links) {
      appendQuantities(parent, line.slice(at, link.start));
      const local = link.record && (!saved || saved.has(link.record));
      const anchor = el(
        "a",
        local
          ? { className: "doc-ref", href: docHash(link.record), title: `Open saved copy · Benchling: ${link.url}` }
          : { className: "doc-ref", href: link.url, target: "_blank", rel: "noopener noreferrer", title: link.url },
      );
      appendHighlighted(anchor, line.slice(link.start, link.end), state.query);
      parent.append(anchor);
      at = link.end;
    }
    appendQuantities(parent, line.slice(at));
  }

  /** Appends text with convertible quantities as buttons and query matches highlighted. */
  function appendQuantities(parent, line) {
    let from = 0;
    for (const q of findQuantities(line)) {
      appendHighlighted(parent, line.slice(from, q.start), state.query);
      const button = el("button", { type: "button", className: "qty", title: `Convert ${q.text}` });
      appendHighlighted(button, q.text, state.query);
      button.addEventListener("click", () => openUnits(button, q.value, q.unit));
      parent.append(button);
      from = q.end;
    }
    appendHighlighted(parent, line.slice(from), state.query);
  }

  function checkBox(key, label, checked) {
    const box = el("input", { type: "checkbox", checked: checked.has(key), "aria-label": label });
    box.addEventListener("change", () => toggleCheck(key, box.checked));
    return box;
  }

  function progressAttrs(key) {
    return key ? { "data-key": key, "data-place": String(state.progress.place === key) } : {};
  }

  function renderLine({ li, line, key, role, depth, level, links }, checked) {
    const layout = { "data-line": String(li), "data-depth": String(depth) };
    if (!key) return el("li", { className: "line line--blank", "aria-hidden": "true", ...layout });
    const box = checkBox(key, `Mark line ${li + 1}`, checked);
    const text = el("span", { className: "line-text" });
    appendRichText(text, line, links);
    const item = el("li", { className: `line line--${role}`, ...layout, ...(level ? { "data-level": String(level) } : {}), ...progressAttrs(key) }, box, text);
    text.addEventListener("click", (event) => {
      if (event.target === text) box.click();
    });
    return item;
  }

  function renderTable({ depth, caption, head, body, rawGrid }, checked) {
    const cell = ({ text, bold, rowSpan, colSpan, header, formula, error }) => {
      const className = [bold && "cell--bold", formula && "cell--formula", error && "cell--error"].filter(Boolean).join(" ");
      const node = el(header ? "th" : "td", { rowSpan, colSpan, ...(header ? { scope: header } : {}), ...(className ? { className } : {}), ...(formula ? { title: formula } : {}) });
      appendRichText(node, text);
      return node;
    };
    const row = ({ li, key, cells }) =>
      el(
        "tr",
        { "data-line": String(li), ...progressAttrs(key) },
        el("td", { className: "mark" }, key ? checkBox(key, `Mark row ${li + 1}`, checked) : null),
        ...cells.map(cell),
      );
    const captionNode = caption ? el("caption") : null;
    if (captionNode) appendHighlighted(captionNode, caption, state.query);
    const table = el(
      "table",
      { className: "doc-table" },
      captionNode,
      head.length ? el("thead", {}, ...head.map(row)) : null,
      el("tbody", {}, ...body.map(row)),
    );
    const scroller = el("div", { className: "table-scroll", tabIndex: 0, role: "region", "aria-label": caption || "Table" }, table);
    const item = el("li", { className: "line-table", "data-depth": String(depth) }, scroller);
    if (rawGrid) item.prepend(calculatorFor(rawGrid));
    return item;
  }

  /** One calculator per table for the open document, so re-renders keep its state and values. */
  function calculatorFor(rawGrid) {
    if (!state.sheets.has(rawGrid)) {
      const calculator = el("div");
      mountSheet(calculator, rawGrid);
      state.sheets.set(rawGrid, calculator);
    }
    return state.sheets.get(rawGrid);
  }

  function toggleCheck(key, isChecked) {
    const doc = state.current;
    const set = new Set(state.progress.checked);
    if (isChecked) {
      set.add(key);
      state.progress.place = key;
    } else {
      set.delete(key);
      if (state.progress.place === key) {
        const remaining = [...ui.doc.querySelectorAll("[data-key]")].map((n) => n.dataset.key).filter((k) => set.has(k));
        state.progress.place = remaining.at(-1) ?? null;
      }
    }
    state.progress.checked = [...set];
    state.storageOk = writeProgress(storage, doc.id, state.progress);
    for (const node of ui.doc.querySelectorAll("[data-key]")) node.dataset.place = String(node.dataset.key === state.progress.place);
    root.getElementById("jump-place").disabled = !state.progress.place;
    root.getElementById("clear-checks").disabled = set.size === 0;
    updateProgressStatus();
  }

  function clearChecks() {
    if (!confirm("Clear all checks in this document?")) return;
    state.progress = { checked: [], place: null };
    state.storageOk = writeProgress(storage, state.current.id, state.progress);
    renderBody(state.current);
  }

  function updateProgressStatus() {
    const total = ui.doc.querySelectorAll("[data-key]").length;
    const done = ui.doc.querySelectorAll("[data-key] input:checked").length;
    ui.statusProgress.textContent = state.storageOk ? `${done} of ${total} checked` : `${done} of ${total} checked (not saved: storage unavailable)`;
  }

  function revealLine(key, focus) {
    const node = key && ui.doc.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (!node) return;
    node.scrollIntoView({ block: "center" });
    if (focus) node.querySelector("input").focus({ preventScroll: true });
  }

  function revealTarget() {
    const t = state.target;
    state.target = null;
    if (!t || !state.current) return;
    let node = null;
    if (t.terms) Object.assign(t, firstMatch(state.current, t.terms) ?? {});
    if (t.sectionIndex >= 0) {
      const section = ui.doc.querySelectorAll(".doc-section")[t.sectionIndex];
      node = t.lineIndex >= 0 ? section?.querySelector(`[data-line="${t.lineIndex}"]`) : section;
    }
    node ??= ui.doc.querySelector(".doc-header");
    if (!node) return;
    node.scrollIntoView({ block: "center" });
    node.classList.remove("flash");
    void node.offsetWidth;
    node.classList.add("flash");
    (node.querySelector("input") || ui.doc).focus({ preventScroll: true });
  }

  // ---- drawers and calculator

  function openLibraryDrawer(focus) {
    ui.reader.classList.add("library-open");
    ui.libraryToggle.setAttribute("aria-expanded", "true");
    if (focus) [...ui.library.querySelectorAll("a, button")].find((node) => node.getClientRects().length)?.focus();
  }

  function closeLibraryDrawer() {
    ui.reader.classList.remove("library-open");
    ui.libraryToggle.setAttribute("aria-expanded", "false");
  }

  /** Opens the calculator, prefilled from a document quantity when given; closing it returns focus to `opener`. */
  function openUnits(opener, value, unit) {
    state.unitsOpener = opener;
    if (unit) state.calculator.prefill(value, unit);
    ui.units.hidden = false;
    ui.unitsToggle.setAttribute("aria-expanded", "true");
    revealOpener(opener);
    state.calculator.focus();
  }

  /**
   * Keeps the quantity that opened the calculator visible: scrolls the
   * document clear of the window, and if it cannot scroll that far, moves
   * the window to the top of the screen.
   */
  function revealOpener(opener) {
    ui.units.classList.remove("units-top");
    if (!ui.doc.contains(opener)) return;
    const covered = () => {
      const o = opener.getBoundingClientRect();
      const w = ui.units.getBoundingClientRect();
      return o.right > w.left && o.left < w.right && o.bottom > w.top && o.top < w.bottom ? o.bottom - w.top : 0;
    };
    if (covered()) ui.doc.scrollBy(0, covered() + 8);
    if (covered()) ui.units.classList.add("units-top");
  }

  function closeUnits() {
    ui.units.hidden = true;
    ui.unitsToggle.setAttribute("aria-expanded", "false");
    (state.unitsOpener?.isConnected ? state.unitsOpener : ui.unitsToggle).focus();
  }

  async function wallpaperDataUrl() {
    try {
      const response = await fetchImpl(WALLPAPER_URL);
      if (!response.ok) return null;
      const blob = await response.blob();
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null; // The export falls back to the photographic gradient.
    }
  }

  async function download() {
    const doc = state.current;
    if (!doc) return;
    ui.download.disabled = true;
    const checked = new Set(state.progress.checked);
    const hasSheet = doc.sections.some(section => section.blocks?.some(block => block.rawGrid));
    const [wallpaper, sheetCss] = await Promise.all([
      wallpaperDataUrl(),
      hasSheet ? fetchImpl("sheet.css").then(response => response.ok ? response.text() : "").catch(() => "") : "",
    ]);
    ui.download.disabled = !state.current;
    const calculatorSheet = root.querySelector('link[href="calculator.css"]').sheet;
    const calculatorCss = Array.from(calculatorSheet?.cssRules ?? [], rule => rule.cssText).join("\n");
    const html = buildOfflineHtml(doc, checked, { wallpaper, sheetCss, calculatorCss });
    downloadBlob(root, new Blob([html], { type: "text/html;charset=utf-8" }), fileNameFor(doc));
  }

  // ---- wiring

  function bind() {
    // The desk tab's own Back; on its own page the browser's Back serves.
    ui.back.hidden = !root.documentElement.classList.contains("desk-embedded");
    ui.back.addEventListener("click", goBack);
    setTrail(state.trail);
    ui.calculator.innerHTML = CALCULATOR_HTML; // A constant: no document text is parsed as HTML.
    state.calculator = bindCalculator(root, { onTab: () => !ui.units.hidden && revealOpener(state.unitsOpener) });
    ui.unitsToggle.addEventListener("click", () => (ui.units.hidden ? openUnits(ui.unitsToggle) : closeUnits()));
    ui.unitsClose.addEventListener("click", closeUnits);
    setProtocolsCollapsed(readCollapsed(storage, PROTOCOLS_COLLAPSED_KEY));
    ui.protocolsToggle.addEventListener("click", () => {
      const collapsed = ui.protocolsToggle.getAttribute("aria-expanded") === "true";
      setProtocolsCollapsed(collapsed);
      writeCollapsed(storage, PROTOCOLS_COLLAPSED_KEY, collapsed);
    });
    setLinkedCollapsed(readCollapsed(storage, LINKED_COLLAPSED_KEY));
    ui.linkedToggle.addEventListener("click", () => {
      const collapsed = ui.linkedToggle.getAttribute("aria-expanded") === "true";
      setLinkedCollapsed(collapsed);
      writeCollapsed(storage, LINKED_COLLAPSED_KEY, collapsed);
    });
    setOutlineCollapsed(readCollapsed(storage, OUTLINE_COLLAPSED_KEY));
    ui.outlineToggle.addEventListener("click", () => {
      const collapsed = ui.outlineToggle.getAttribute("aria-expanded") === "true";
      setOutlineCollapsed(collapsed);
      writeCollapsed(storage, OUTLINE_COLLAPSED_KEY, collapsed);
      markOutline();
    });
    let marking = false;
    ui.doc.addEventListener("scroll", () => {
      if (marking) return;
      marking = true;
      requestAnimationFrame(() => {
        marking = false;
        markOutline();
      });
    }, { passive: true });
    ui.libraryToggle.addEventListener("click", () =>
      ui.reader.classList.contains("library-open") ? closeLibraryDrawer() : openLibraryDrawer(true),
    );
    ui.library.addEventListener("click", (event) => {
      if (event.target.closest("a")) closeLibraryDrawer();
    });
    ui.search.addEventListener("input", onSearch);
    ui.download.addEventListener("click", download);
    root.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (!ui.units.hidden) closeUnits();
      else if (ui.reader.classList.contains("library-open")) {
        closeLibraryDrawer();
        ui.libraryToggle.focus();
      }
    });
    window.addEventListener("hashchange", route);
  }

  async function start() {
    bind();
    showMessage("Loading…", "", true);
    await loadLibrary();
    await route();
  }

  return { start, route, state };
}

if (typeof document !== "undefined" && document.getElementById("reader")) {
  const reader = createReader();
  globalThis.notebookReader = reader; // The desk shell calls route() when its Protocols link reopens this tab.
  reader.start();
}
