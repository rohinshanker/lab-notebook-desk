// Notebook Reader: library + document view for saved notebook entries.
//
// Data contract (served from the site root):
//   GET api/library            -> {"documents": [Document, ...], "index"?: [Header, ...]}
//   GET api/document?id=<id>   -> Document (404 when unknown)
//   Document = {id, title, kind, updated, saved, url, sections: [Section]}
//   Section = {title, lines: [string], blocks?: [Block]}
//   `lines` is the flat text used for search, progress keys and the CLI.
//   Optional `blocks` describe layout and cover `lines` in order:
//     {type: "text", role, depth, level?, links?} covers one line. Roles: text,
//       step, description, heading (level 1-3), list, meta. Depth is 0-6.
//       links = [{start, end, url, record?}] in UTF-16 offsets of the line;
//       only HTTPS Benchling tenant URLs are linked. `record` is the Benchling
//       id in the URL; locally saved records open in this reader.
//     {type: "table", depth, caption, columns: [string]|null, headerRow,
//      headerColumn, rows: [{label: string|null, cells: [Cell|null]}]} covers
//       one line for `columns` (when present) plus one per row. Cell =
//       {text, bold?, rowSpan?, colSpan?}; null marks a cell under a merge.
//   Sections without valid blocks render each line as plain text.
//   Header = Document metadata without sections. `documents` are the featured
//   library entries; the optional `index` lists every record for title search.
// A library entry without `sections` is a summary; its body is fetched on open.
//
// Routes: #doc/<encoded id> shows a document, #files opens the Explorer page,
// an empty hash shows the first library document.
//
// All supplied wording is rendered through textContent; nothing from the
// data is parsed as HTML.

import { downloadBlob } from "./downloads.js";
import { iconImage } from "./file-types.js";
import { evaluateGrid, hasFormulas, mountSheet, offlineSheetScript, sheetGridAttribute } from "./sheet.js";

export const API = {
  library: "api/library",
  document: (id) => `api/document?id=${encodeURIComponent(id)}`,
};
export const EXPLORER_URL = "explorer.html";
import { workspaceStorageKey } from "./workspace-storage.js";

export const STORAGE_PREFIX = workspaceStorageKey("notebook-reader:");
export const WALLPAPER_URL = "assets/wallpaper/background-2200.jpg";

// ---------------------------------------------------------------- units

// Exponents of ten relative to the group's base unit (L, g, mol, M).
export const UNIT_GROUPS = [
  { id: "volume", label: "Volume", units: [["nL", -9], ["µL", -6], ["mL", -3], ["L", 0]] },
  { id: "mass", label: "Mass", units: [["ng", -9], ["µg", -6], ["mg", -3], ["g", 0], ["kg", 3]] },
  { id: "amount", label: "Amount", units: [["nmol", -9], ["µmol", -6], ["mmol", -3], ["mol", 0]] },
  { id: "concentration", label: "Molarity", units: [["nM", -9], ["µM", -6], ["mM", -3], ["M", 0]] },
];

/** Returns {group, exponent} for a canonical unit symbol, or null. */
export function unitInfo(unit) {
  for (const group of UNIT_GROUPS) {
    for (const [symbol, exponent] of group.units) {
      if (symbol === unit) return { group: group.id, exponent };
    }
  }
  return null;
}

/** Converts value between units of one group; null when invalid or incompatible. */
export function convert(value, from, to) {
  const a = unitInfo(from);
  const b = unitInfo(to);
  const n = typeof value === "number" ? value : Number.parseFloat(String(value).replace(/,/g, ""));
  if (!a || !b || a.group !== b.group || !Number.isFinite(n)) return null;
  const shift = a.exponent - b.exponent;
  return shift >= 0 ? n * 10 ** shift : n / 10 ** -shift;
}

/** Formats a converted value with up to 10 significant digits. */
export function formatNumber(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  return String(Number(n.toPrecision(10)));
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

function normalizeCell(cell, result) {
  if (cell === null) return null;
  return { text: (cell?.uncachedFormula && result && result.type !== "error") ? result.display : asString(cell?.text), bold: cell?.bold === true, rowSpan: spanOf(cell?.rowSpan), colSpan: spanOf(cell?.colSpan) };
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
  const needsValues = rawGrid && block.rows.some(row => Array.isArray(row?.cells) && row.cells.some(cell => cell?.uncachedFormula));
  const values = needsValues ? evaluateGrid(rawGrid) : null;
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
    ...(rawGrid ? { rawGrid } : {}),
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

/** Parses location.hash into {type: "home" | "files" | "doc" | "unknown", id?}. */
export function parseRoute(hash) {
  const value = (hash || "").replace(/^#/, "");
  if (value === "") return { type: "home" };
  if (value === "files") return { type: "files" };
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
    const caption = block.rawGrid ? [block.caption, "Calculated from saved inputs"].filter(Boolean).join(" · ") : block.caption;
    items.push({ kind: "table", depth: block.depth, caption, head, body, ...(block.rawGrid ? { rawGrid: block.rawGrid } : {}) });
  }
  return items;
}

/** Case-insensitive search over titles, section titles and lines. */
export function searchDocuments(docs, query, limit = 50) {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const results = [];
  for (const doc of docs) {
    if (doc.title.toLowerCase().includes(q)) {
      results.push({ docId: doc.id, docTitle: doc.title, docKind: doc.kind, sectionIndex: -1, lineIndex: -1, text: doc.title });
    }
    (doc.sections || []).forEach((section, si) => {
      if (section.title.toLowerCase().includes(q)) {
        results.push({ docId: doc.id, docTitle: doc.title, docKind: doc.kind, sectionIndex: si, lineIndex: -1, text: section.title });
      }
      section.lines.forEach((line, li) => {
        if (line.toLowerCase().includes(q)) {
          results.push({ docId: doc.id, docTitle: doc.title, docKind: doc.kind, sectionIndex: si, lineIndex: li, text: snippet(line, q) });
        }
      });
    });
    if (results.length >= limit) break;
  }
  return results.slice(0, limit);
}

function snippet(line, q, radius = 70) {
  const at = line.toLowerCase().indexOf(q);
  const start = Math.max(0, at - radius);
  const end = Math.min(line.length, at + q.length + radius);
  return `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`;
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
th{background:#efefef}.bold{font-weight:700}td.mark{min-width:0;padding:3px 4px;border-color:transparent #c0c0c0 transparent transparent}td.mark input{margin:2px 0 0}
.mono .text{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px}
fieldset{margin:6px;border:1px solid #808080;font:12px Arial,sans-serif}
fieldset input,fieldset select,fieldset button{font:inherit;min-height:28px}
output{font-weight:700}
@media (max-width:600px){.window{margin:6px}.page{padding:12px 14px}}
@media print{body{background:#fff}.window{box-shadow:none;margin:0}fieldset{display:none}}
`;

function offlineConverterScript() {
  const parts = [
    `const UNIT_GROUPS = ${JSON.stringify(UNIT_GROUPS)};`,
    unitInfo.toString(),
    convert.toString(),
    formatNumber.toString(),
    `(${bindOfflineConverter.toString()})(document);`,
  ];
  return parts.join("\n").replace(/<\/script/gi, "<\\/script");
}

// Runs inside the exported file; uses only the helpers serialized beside it.
function bindOfflineConverter(doc) {
  const value = doc.getElementById("cv");
  const from = doc.getElementById("cf");
  const to = doc.getElementById("ct");
  const out = doc.getElementById("co");
  const fill = (select, units) => {
    select.replaceChildren(...units.map(([symbol]) => new Option(symbol, symbol)));
  };
  const groupOf = (unit) => UNIT_GROUPS.find((g) => g.units.some(([s]) => s === unit));
  for (const g of UNIT_GROUPS) {
    const og = doc.createElement("optgroup");
    og.label = g.label;
    og.append(...g.units.map(([symbol]) => new Option(symbol, symbol)));
    from.append(og);
  }
  from.value = "µL";
  const sync = () => {
    const keep = to.value;
    fill(to, groupOf(from.value).units);
    if (unitInfo(keep) && unitInfo(keep).group === unitInfo(from.value).group) to.value = keep;
  };
  const update = () => {
    const result = convert(value.value, from.value, to.value);
    out.textContent = result === null ? "—" : `${formatNumber(result)} ${to.value}`;
  };
  sync();
  to.value = "mL";
  from.addEventListener("change", () => {
    sync();
    update();
  });
  to.addEventListener("change", update);
  value.addEventListener("input", update);
  update();
}

const OFFLINE_FALLBACK = "linear-gradient(180deg,#45699a 0%,#8ea9c6 58%,#6d8f58 70%,#557a42 100%)";

/** CSS value for the offline background: embedded photo over the photographic fallback. */
export function offlineBackground(wallpaperDataUrl) {
  const ok = typeof wallpaperDataUrl === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(wallpaperDataUrl);
  return ok ? `url("${wallpaperDataUrl}"),${OFFLINE_FALLBACK}` : OFFLINE_FALLBACK;
}

/**
 * Builds a self-contained HTML file for offline reading, with a working
 * converter. `wallpaper` is an optional base64 image data URL.
 */
export function buildOfflineHtml(doc, checkedKeys = new Set(), { wallpaper = null, sheetCss = "" } = {}) {
  const source = safeUrl(doc.url);
  const meta = [doc.kind, metaText(doc)].filter(Boolean);
  const box = (key, label) => `<input type="checkbox" aria-label="${escapeHtml(label)}"${checkedKeys.has(key) ? " checked" : ""}>`;
  const cell = (c) => {
    const tag = c.header ? "th" : "td";
    const attrs = [c.header && ` scope="${c.header}"`, c.rowSpan > 1 && ` rowspan="${c.rowSpan}"`, c.colSpan > 1 && ` colspan="${c.colSpan}"`, c.bold && ' class="bold"'];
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
${sheetCss}</style>
</head>
<body>
<main class="window${doc.kind === "Sequence" ? " mono" : ""}">
<div class="title-bar">${escapeHtml(doc.title)}</div>
<fieldset><legend>Unit converter</legend>
<label>Value <input id="cv" type="number" step="any" value="1" inputmode="decimal"></label>
<label>From <select id="cf"></select></label>
<label>To <select id="ct"></select></label>
= <output id="co" aria-live="polite"></output>
</fieldset>
<article class="page">
<h1>${escapeHtml(doc.title)}</h1>
<p class="meta">${meta.map(escapeHtml).join(" · ")}</p>
${source ? `<p class="meta">Source: <a href="${escapeHtml(source)}">${escapeHtml(source)}</a></p>` : ""}
${sections}
</article>
</main>
<script>
${offlineConverterScript()}
${doc.sections?.some(section => section.blocks?.some(block => block.rawGrid)) ? offlineSheetScript() : ""}
</script>
</body>
</html>
`;
}

// ------------------------------------------------------------------ UI

class NotFoundError extends Error {}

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
    libraryToggle: $("library-toggle"),
    library: $("library"),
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
    unitValue: $("unit-value"),
    unitFrom: $("unit-from"),
    unitTo: $("unit-to"),
    unitSwap: $("unit-swap"),
    unitResult: $("unit-result"),
    download: $("download"),
    source: $("source-link"),
    statusKind: $("status-kind"),
    statusUpdated: $("status-updated"),
    statusProgress: $("status-progress"),
  };

  const state = {
    library: [],
    headers: [],
    cache: new Map(),
    current: null,
    progress: { checked: [], place: null },
    storageOk: true,
    nav: 0,
    abort: null,
    query: "",
    target: null,
  };

  // ---- data

  async function fetchJson(url, signal) {
    const response = await fetchImpl(url, { signal, headers: { Accept: "application/json" } });
    if (response.status === 404) throw new NotFoundError(`Not found: ${url}`);
    if (!response.ok) throw new Error(`Server returned ${response.status} for ${url}`);
    return response.json();
  }

  async function loadLibrary() {
    ui.libraryMessage.hidden = false;
    ui.libraryMessage.replaceChildren("Loading library…");
    try {
      const { documents, index } = normalizeLibrary(await fetchJson(API.library));
      state.library = documents;
      state.headers = [...documents.map((doc) => ({ ...doc, sections: null })), ...index];
      for (const doc of state.library) if (doc.sections) state.cache.set(doc.id, doc);
      ui.libraryMessage.hidden = state.library.length > 0;
      ui.libraryMessage.replaceChildren("The library is empty.");
    } catch (error) {
      state.library = [];
      state.headers = [];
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
      history.replaceState(null, "", docHash(first.id));
      r = { type: "doc", id: first.id };
    }
    if (r.type === "unknown") {
      showNotFound(location.hash);
      return;
    }
    showMessage("Loading…", "", true);
    try {
      const doc = await getDocument(r.id, signal);
      if (token !== state.nav) return;
      renderDocument(doc);
    } catch (error) {
      if (token !== state.nav || error.name === "AbortError") return;
      if (error instanceof NotFoundError) showNotFound(r.id);
      else showMessage("Could not open this document", error.message, false, () => route());
    }
  }

  // ---- library + search

  function renderLibrary() {
    ui.docList.replaceChildren(
      ...state.library.map((doc) => {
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
            el("span", { className: "doc-link-text" }, el("span", { className: "doc-link-title", text: doc.title }), el("span", { className: "doc-link-meta", text: meta })),
          ),
        );
      }),
    );
  }

  function renderResults() {
    const q = state.query.trim();
    ui.results.hidden = q.length < 2;
    if (ui.results.hidden) return;
    const results = searchDocuments(searchCorpus([...state.cache.values()], state.headers), q);
    ui.resultsHeading.textContent = results.length ? `${results.length} match${results.length === 1 ? "" : "es"}` : "No matches";
    ui.resultList.replaceChildren(
      ...results.map((result) => {
        // Title hits show the highlighted title and kind; text hits show where they are.
        const isTitle = result.sectionIndex < 0;
        const section = isTitle ? "" : state.cache.get(result.docId).sections[result.sectionIndex].title;
        const text = el("span", { className: isTitle ? "result-where" : "result-text" });
        appendHighlighted(text, result.text, q);
        const label = isTitle ? result.docKind || "Document" : [result.docTitle, section].filter(Boolean).join(" › ");
        const link = el(
          "a",
          { href: docHash(result.docId), className: "result-link" },
          isTitle ? text : el("span", { className: "result-where", text: label }),
          isTitle ? el("span", { className: "result-kind", text: label }) : text,
        );
        link.addEventListener("click", (event) => {
          state.target = result;
          if (state.current?.id === result.docId) {
            event.preventDefault();
            closeLibraryDrawer();
            revealTarget();
          }
        });
        return el("li", {}, link);
      }),
    );
  }

  function onSearch() {
    state.query = ui.search.value;
    renderResults();
    if (state.query.trim().length >= 2) openLibraryDrawer(false);
    if (state.current) renderBody(state.current);
  }

  // ---- document view

  function showMessage(title, detail, busy = false, retry = null) {
    state.current = null;
    setChrome(null);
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
  }

  function renderDocument(doc) {
    state.current = doc;
    state.progress = readProgress(storage, doc.id);
    state.storageOk = true;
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
  }

  /**
   * Appends a line with its Benchling links, convertible quantities and query
   * matches. Links to locally saved records open here; others open Benchling.
   */
  function appendRichText(parent, line, links = []) {
    let at = 0;
    for (const link of links) {
      appendQuantities(parent, line.slice(at, link.start));
      const local = link.record && state.headers.some((header) => header.id === link.record);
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
      button.addEventListener("click", () => openUnits(q.value, q.unit));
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
    const cell = ({ text, bold, rowSpan, colSpan, header }) => {
      const node = el(header ? "th" : "td", { rowSpan, colSpan, ...(header ? { scope: header } : {}), ...(bold ? { className: "cell--bold" } : {}) });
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
    if (rawGrid) {
      const calculator = el("div");
      mountSheet(calculator, rawGrid);
      item.prepend(calculator);
    }
    return item;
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

  // ---- drawers and converter

  function openLibraryDrawer(focus) {
    ui.reader.classList.add("library-open");
    ui.libraryToggle.setAttribute("aria-expanded", "true");
    if (focus) ui.library.querySelector("a, button")?.focus();
  }

  function closeLibraryDrawer() {
    ui.reader.classList.remove("library-open");
    ui.libraryToggle.setAttribute("aria-expanded", "false");
  }

  function setUnitOptions() {
    for (const g of UNIT_GROUPS) {
      const og = el("optgroup", { label: g.label });
      og.append(...g.units.map(([symbol]) => new Option(symbol, symbol)));
      ui.unitFrom.append(og);
    }
  }

  function syncTargetUnits(preferred) {
    const info = unitInfo(ui.unitFrom.value);
    const group = UNIT_GROUPS.find((g) => g.id === info.group);
    const keep = preferred ?? ui.unitTo.value;
    ui.unitTo.replaceChildren(...group.units.map(([symbol]) => new Option(symbol, symbol)));
    ui.unitTo.value = unitInfo(keep)?.group === info.group ? keep : defaultTargetUnit(ui.unitFrom.value);
  }

  function updateConversion() {
    const result = convert(ui.unitValue.value, ui.unitFrom.value, ui.unitTo.value);
    ui.unitResult.textContent = result === null ? "Enter a number" : `${formatNumber(result)} ${ui.unitTo.value}`;
  }

  function openUnits(value, unit) {
    if (value !== undefined) ui.unitValue.value = String(value);
    if (unit && unitInfo(unit)) {
      ui.unitFrom.value = unit;
      syncTargetUnits(defaultTargetUnit(unit));
    }
    updateConversion();
    ui.units.hidden = false;
    ui.unitsToggle.setAttribute("aria-expanded", "true");
    ui.unitValue.focus();
    ui.unitValue.select();
  }

  function closeUnits() {
    ui.units.hidden = true;
    ui.unitsToggle.setAttribute("aria-expanded", "false");
    ui.unitsToggle.focus();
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
    const html = buildOfflineHtml(doc, checked, { wallpaper, sheetCss });
    downloadBlob(root, new Blob([html], { type: "text/html;charset=utf-8" }), fileNameFor(doc));
  }

  // ---- wiring

  function bind() {
    setUnitOptions();
    ui.unitFrom.value = "µL";
    syncTargetUnits("mL");
    updateConversion();
    ui.unitFrom.addEventListener("change", () => {
      syncTargetUnits();
      updateConversion();
    });
    ui.unitTo.addEventListener("change", updateConversion);
    ui.unitValue.addEventListener("input", updateConversion);
    ui.unitSwap.addEventListener("click", () => {
      const [from, to] = [ui.unitFrom.value, ui.unitTo.value];
      ui.unitFrom.value = to;
      syncTargetUnits(from);
      updateConversion();
    });
    ui.unitsToggle.addEventListener("click", () => (ui.units.hidden ? openUnits() : closeUnits()));
    ui.unitsClose.addEventListener("click", closeUnits);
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
      if (!ui.units.hidden && ui.units.contains(root.activeElement)) closeUnits();
      else if (ui.reader.classList.contains("library-open")) {
        closeLibraryDrawer();
        ui.libraryToggle.focus();
      }
    });
    window.addEventListener("hashchange", route);
  }

  async function start() {
    bind();
    await loadLibrary();
    await route();
  }

  return { start, route, state };
}

if (typeof document !== "undefined" && document.getElementById("reader")) {
  const reader = createReader();
  globalThis.notebookReader = reader;
  reader.start();
}
