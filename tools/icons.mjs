#!/usr/bin/env node
// Maintains the Notebook Desk file-icon library. Usage: docs/file-icons.md.
//
//   inventory <root> [--exclude NAME]... [--json] [--show-names]
//   check
//   add-extension <type-id> <ext>...
//   add-name <type-id> <name>...
//   add-type <id> <label> <icon.ico> [--before <type-id>]
//   import-icon <source.ico|source.png> --collection <id> [--as <name.ico>]
//               [--origin <text>]
//   sheet <out.html>
//
// Only Node built-ins are needed. Importing a PNG also needs ffmpeg on PATH.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { scanTree, sortedCounts } from "./icon-inventory.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
export const PATHS = {
  module: join(ROOT, "public/file-icons.js"),
  icons: join(ROOT, "public/assets/icons"),
  sources: join(ROOT, "tools/icon-sources.json"),
};
export const ICON_ROOT = "/assets/icons/";
export const REQUIRED_TYPE_IDS = ["folder", "note", "protocol", "sequence", "file", "unknown"];
export const ICO_SIZES = [16, 32];
const BEGIN = "// BEGIN TYPE_TABLE\n";
const END = "// END TYPE_TABLE\n";
const ID_PATTERN = /^[a-z][a-z0-9-]*$/;
const ICON_NAME_PATTERN = /^[A-Za-z0-9_.-]+\.ico$/;

// ---- Type table ------------------------------------------------------------

export const normalizeExtension = (extension) => {
  const body = String(extension).trim().replace(/^\.+/, "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9_+.-]*$/.test(body) || body.endsWith(".")) {
    throw new Error(`Invalid extension: ${JSON.stringify(extension)}`);
  }
  return "." + body;
};

export const normalizeName = (name) => {
  const lower = String(name).trim().toLowerCase();
  if (!lower || /[\\/]/.test(lower)) throw new Error(`Invalid name: ${JSON.stringify(name)}`);
  return lower;
};

/** Loads the type table rows ({id, label, icon, extensions, names}). */
export async function loadRows(modulePath = PATHS.module) {
  const url = pathToFileURL(modulePath);
  url.search = "t=" + Date.now(); // fresh import after a rewrite
  const { FILE_TYPES } = await import(url.href);
  return FILE_TYPES.map((type) => ({
    id: type.id,
    label: type.label,
    icon: type.src.slice(ICON_ROOT.length),
    extensions: [...type.extensions],
    names: [...type.names],
  }));
}

// Wraps `[a, b, ...]` after `prefix` so no line passes 80 columns.
const wrapList = (items, prefix, indent = "      ") => {
  const lines = [];
  let line = "";
  for (const item of items.map((value) => JSON.stringify(value) + ",")) {
    const candidate = line ? line + " " + item : item;
    const lead = lines.length ? indent.length : prefix.length;
    if (line && lead + candidate.length > 78) {
      lines.push(line);
      line = item;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return `${prefix}[${lines.join("\n" + indent).replace(/,$/, "")}],`;
};

/** Renders rows as the canonical TYPE_TABLE block. */
export function renderTable(rows) {
  const body = rows
    .map((row) => {
      const extensions = [...row.extensions].sort();
      const names = [...row.names].sort();
      return [
        "  {",
        `    id: ${JSON.stringify(row.id)},`,
        `    label: ${JSON.stringify(row.label)},`,
        `    icon: ${JSON.stringify(row.icon)},`,
        wrapList(extensions, "    extensions: "),
        wrapList(names, "    names: "),
        "  },",
      ].join("\n");
    })
    .join("\n");
  return `${BEGIN}const TYPE_TABLE = [\n${body}\n];\n${END}`;
}

const tableBounds = (source) => {
  const start = source.indexOf(BEGIN);
  const end = source.indexOf(END);
  if (start < 0 || end < start) throw new Error("TYPE_TABLE markers not found in file-icons.js");
  return [start, end + END.length];
};

export function writeRows(rows, modulePath = PATHS.module) {
  const source = readFileSync(modulePath, "utf8");
  const [start, end] = tableBounds(source);
  writeFileSync(modulePath, source.slice(0, start) + renderTable(rows) + source.slice(end));
}

// ---- Provenance and ICO files ----------------------------------------------

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export const readSources = (path = PATHS.sources) => JSON.parse(readFileSync(path, "utf8"));

export const writeSources = (sources, path = PATHS.sources) => {
  const icons = Object.fromEntries(Object.entries(sources.icons).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(path, JSON.stringify({ ...sources, icons }, null, 2) + "\n");
};

/** Lists the frame sizes of an ICO file; throws if it is not one. */
export function icoFrameSizes(bytes) {
  if (bytes.length < 6 || bytes.readUInt16LE(0) !== 0 || bytes.readUInt16LE(2) !== 1) {
    throw new Error("Not an ICO file");
  }
  const count = bytes.readUInt16LE(4);
  if (count === 0 || bytes.length < 6 + 16 * count) throw new Error("Truncated ICO directory");
  const sizes = [];
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + 16 * index;
    const size = bytes.readUInt32LE(entry + 8);
    const offset = bytes.readUInt32LE(entry + 12);
    if (offset + size > bytes.length) throw new Error("ICO frame outside the file");
    sizes.push(bytes[entry] || 256);
  }
  return sizes;
}

/** Packs square PNG frames into an ICO container (PNG-compressed entries). */
export function packIco(frames) {
  const header = Buffer.alloc(6 + 16 * frames.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach(({ size, png }, index) => {
    const entry = 6 + 16 * index;
    header[entry] = size >= 256 ? 0 : size;
    header[entry + 1] = size >= 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4); // color planes
    header.writeUInt16LE(32, entry + 6); // bits per pixel
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...frames.map((frame) => frame.png)]);
}

/** Reads width and height from a PNG header. */
export function pngSize(bytes) {
  const signature = "89504e470d0a1a0a";
  if (bytes.length < 24 || bytes.subarray(0, 8).toString("hex") !== signature) {
    throw new Error("Not a PNG file");
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** Scales a square PNG to each size with ffmpeg's nearest-neighbor filter. */
export function pngToIco(pngPath, sizes = ICO_SIZES, run = execFileSync) {
  const { width, height } = pngSize(readFileSync(pngPath));
  if (width !== height) throw new Error(`PNG must be square; got ${width}x${height}`);
  const frames = sizes.map((size) => ({
    size,
    png: run("ffmpeg", [
      "-v", "error", "-i", pngPath,
      "-vf", `scale=${size}:${size}:flags=neighbor,format=rgba`,
      "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "pipe:1",
    ], { maxBuffer: 16 * 1024 * 1024 }),
  }));
  return packIco(frames);
}

const tildePath = (path) => (path.startsWith(homedir()) ? "~" + path.slice(homedir().length) : path);

/** Copies an .ico (byte-identical) or converts a .png into public/assets/icons. */
export function importIcon(sourcePath, { collection, as, origin, paths = PATHS, run } = {}) {
  const sources = readSources(paths.sources);
  if (!sources.collections[collection]) {
    throw new Error(`Unknown collection ${JSON.stringify(collection)}; add it to icon-sources.json first`);
  }
  const sourceBytes = readFileSync(sourcePath);
  const kind = extname(sourcePath).toLowerCase();
  let bytes;
  if (kind === ".ico") bytes = sourceBytes;
  else if (kind === ".png") bytes = pngToIco(sourcePath, ICO_SIZES, run);
  else throw new Error("Source must be .ico or .png");
  const name = as ?? basename(sourcePath, extname(sourcePath)) + ".ico";
  if (!ICON_NAME_PATTERN.test(name)) throw new Error(`Invalid icon name ${JSON.stringify(name)}`);
  const sizes = icoFrameSizes(bytes); // originals keep whatever frames they have
  const target = join(paths.icons, name);
  const digest = sha256(bytes);
  if (existsSync(target) && sha256(readFileSync(target)) !== digest) {
    throw new Error(`${name} already exists with different bytes; choose another --as name`);
  }
  writeFileSync(target, bytes);
  sources.icons[name] = {
    collection,
    origin: origin ?? tildePath(sourcePath),
    sourceSha256: sha256(sourceBytes),
    sha256: digest,
    conversion: kind === ".png" ? `ffmpeg nearest-neighbor ${ICO_SIZES.join("/")} px, PNG frames` : "none",
  };
  writeSources(sources, paths.sources);
  return { name, sizes, sha256: digest };
}

// ---- Validation ------------------------------------------------------------

/**
 * Returns a list of problems with the table, icon files and provenance.
 * Passing the module `source` makes it a full check: the TYPE_TABLE block
 * must be canonical and every recorded icon must be in use.
 */
export function validate(rows, { paths = PATHS, source } = {}) {
  const problems = [];
  const sources = readSources(paths.sources);
  const seen = { id: new Map(), extension: new Map(), name: new Map(), icon: new Map() };
  const claim = (table, key, owner, what) => {
    if (table.has(key)) problems.push(`${what} ${key} is used by ${table.get(key)} and ${owner}`);
    else table.set(key, owner);
  };
  for (const row of rows) {
    if (!ID_PATTERN.test(row.id)) problems.push(`type id ${JSON.stringify(row.id)} is not kebab-case`);
    if (!row.label) problems.push(`type ${row.id} has no label`);
    claim(seen.id, row.id, row.id, "type id");
    claim(seen.icon, row.icon, row.id, "icon");
    row.extensions.forEach((extension) => claim(seen.extension, extension, row.id, "extension"));
    row.names.forEach((name) => claim(seen.name, name, row.id, "name"));
    const file = join(paths.icons, row.icon);
    if (!existsSync(file)) {
      problems.push(`icon ${row.icon} for ${row.id} is missing from public/assets/icons`);
      continue;
    }
    const bytes = readFileSync(file);
    const record = sources.icons[row.icon];
    if (!record) problems.push(`icon ${row.icon} has no provenance in tools/icon-sources.json`);
    else if (record.sha256 !== sha256(bytes)) problems.push(`icon ${row.icon} does not match its recorded sha256`);
    else if (!sources.collections[record.collection]) problems.push(`icon ${row.icon} names unknown collection ${record.collection}`);
    try {
      icoFrameSizes(bytes);
    } catch (error) {
      problems.push(`icon ${row.icon}: ${error.message}`);
    }
  }
  for (const id of REQUIRED_TYPE_IDS) {
    if (!seen.id.has(id)) problems.push(`required type ${id} is missing`);
  }
  if (source !== undefined) {
    for (const name of Object.keys(sources.icons)) {
      if (!seen.icon.has(name)) problems.push(`provenance lists ${name} but no type uses it`);
    }
    const [start, end] = tableBounds(source);
    if (source.slice(start, end) !== renderTable(rows)) {
      problems.push("TYPE_TABLE is not canonical; run `node tools/icons.mjs check --fix`");
    }
  }
  return problems;
}

// ---- Inventory -------------------------------------------------------------

/** Groups a scan by resolved file type, for reports. */
export function summarizeScan(scan, resolveFileIcon) {
  const families = new Map();
  const add = (id, files, key) => {
    const family = families.get(id) ?? { files: 0, keys: new Map() };
    family.files += files;
    if (key) family.keys.set(key, (family.keys.get(key) ?? 0) + files);
    families.set(id, family);
  };
  const unmapped = new Map();
  const wrapped = [];
  for (const [suffix, files] of scan.suffixes) {
    const { id } = resolveFileIcon({ name: "f" + suffix });
    add(id, files, suffix);
    if (id === "unknown") unmapped.set(suffix, files);
    // A compressed variant that falls back to Archive although its inner
    // suffix has a type is a candidate for an explicit compound extension.
    const tokens = suffix.slice(1).split(".");
    if (id === "archive" && tokens.length > 1) {
      const inner = resolveFileIcon({ name: "f." + tokens.slice(0, -1).join(".") }).id;
      if (inner !== "unknown" && inner !== "archive") wrapped.push({ suffix, files, resolvesTo: id, inner });
    }
  }
  let unmappedNames = 0;
  for (const [name, files] of scan.names) {
    const { id } = resolveFileIcon({ name });
    if (id === "unknown") unmappedNames += files;
    else add(id, files, name);
  }
  return { families, unmapped, unmappedNames, wrapped };
}

const formatCounts = (counts) => sortedCounts(counts).map(([key, count]) => `${key} ${count}`).join(", ");

async function inventoryCommand(args) {
  const root = args.find((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--exclude");
  if (!root) throw new Error("usage: inventory <root> [--exclude NAME]... [--json] [--show-names]");
  const exclude = args.flatMap((arg, index) => (args[index - 1] === "--exclude" ? [arg] : []));
  const { resolveFileIcon, FILE_TYPES } = await import(pathToFileURL(PATHS.module).href);
  const scan = scanTree(root, { exclude });
  const summary = summarizeScan(scan, resolveFileIcon);
  if (args.includes("--json")) {
    const families = Object.fromEntries(
      sortedCounts(new Map([...summary.families].map(([id, f]) => [id, f.files]))).map(([id]) => [
        id,
        { files: summary.families.get(id).files, keys: Object.fromEntries(sortedCounts(summary.families.get(id).keys)) },
      ]),
    );
    const report = {
      files: scan.files,
      categories: Object.fromEntries(sortedCounts(scan.categories)),
      prunedDirectories: Object.fromEntries(sortedCounts(scan.pruned)),
      unreadableDirectories: scan.unreadable,
      families,
      unmappedSuffixes: Object.fromEntries(sortedCounts(summary.unmapped)),
      unmappedNameFiles: summary.unmappedNames,
      wrappedVariants: summary.wrapped,
    };
    if (args.includes("--show-names")) report.names = Object.fromEntries(sortedCounts(scan.names));
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    return;
  }
  const labels = new Map(FILE_TYPES.map((type) => [type.id, type.label]));
  const out = [];
  out.push(`files ${scan.files}; ${formatCounts(scan.categories)}`);
  out.push(`pruned directories: ${formatCounts(scan.pruned) || "none"}; unreadable ${scan.unreadable}`);
  out.push("", "family | files | observed suffixes and names");
  for (const [id, files] of sortedCounts(new Map([...summary.families].map(([key, f]) => [key, f.files])))) {
    out.push(`${labels.get(id)} (${id}) | ${files} | ${formatCounts(summary.families.get(id).keys)}`);
  }
  out.push("", `unmapped suffixes: ${formatCounts(summary.unmapped) || "none"}`);
  out.push(`unmapped extensionless files and dotfiles: ${summary.unmappedNames}`);
  for (const item of summary.wrapped) {
    out.push(`wrapped variant ${item.suffix} (${item.files}) resolves to ${item.resolvesTo}; inner type is ${item.inner}`);
  }
  if (args.includes("--show-names")) {
    process.stderr.write("--show-names prints private file names: keep this output local.\n");
    out.push("", `names: ${formatCounts(scan.names)}`);
  }
  process.stdout.write(out.join("\n") + "\n");
}

// ---- Contact sheet ---------------------------------------------------------

const escapeHtml = (text) =>
  String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Renders a self-contained HTML contact sheet of every type at 16 and 32 px. */
export function renderSheet(rows, iconDirectory = PATHS.icons) {
  const cells = rows
    .map((row) => {
      const data = "data:image/x-icon;base64," + readFileSync(join(iconDirectory, row.icon)).toString("base64");
      const matches = [...row.extensions, ...row.names].join(" ") || "(kind or fallback)";
      return `<tr><td><img width="16" height="16" src="${data}" alt=""></td><td><img width="32" height="32" src="${data}" alt=""></td><td>${escapeHtml(row.label)}<br><code>${escapeHtml(row.id)}</code></td><td><code>${escapeHtml(row.icon)}</code></td><td>${escapeHtml(matches)}</td></tr>`;
    })
    .join("\n");
  return `<!doctype html>
<meta charset="utf-8"><title>File icon contact sheet</title>
<style>body{font:12px sans-serif;background:#c0c0c0;margin:8px}table{border-collapse:collapse;background:#fff}td{border:1px solid #808080;padding:3px 6px;vertical-align:middle}img{image-rendering:pixelated}code{font-size:11px}</style>
<table>
${cells}
</table>
`;
}

// ---- CLI -------------------------------------------------------------------

const option = (args, name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const findRow = (rows, id) => {
  const row = rows.find((candidate) => candidate.id === id);
  if (!row) throw new Error(`Unknown type ${JSON.stringify(id)}`);
  return row;
};

async function main(argv) {
  const [command, ...args] = argv;
  const finish = (rows) => {
    const problems = validate(rows);
    if (problems.length) throw new Error(problems.join("\n"));
    writeRows(rows);
    process.stdout.write("Updated public/file-icons.js.\n");
  };
  switch (command) {
    case "inventory":
      return inventoryCommand(args);
    case "check": {
      const rows = await loadRows();
      if (args.includes("--fix")) writeRows(rows);
      const problems = validate(rows, { source: readFileSync(PATHS.module, "utf8") });
      if (problems.length) {
        process.stderr.write(problems.join("\n") + "\n");
        process.exitCode = 1;
      } else {
        process.stdout.write(`File icons are consistent: ${rows.length} types.\n`);
      }
      return;
    }
    case "add-extension":
    case "add-name": {
      const [id, ...values] = args;
      if (!id || !values.length) throw new Error(`usage: ${command} <type-id> <value>...`);
      const rows = await loadRows();
      const row = findRow(rows, id);
      const field = command === "add-extension" ? "extensions" : "names";
      const normalize = command === "add-extension" ? normalizeExtension : normalizeName;
      for (const value of values.map(normalize)) if (!row[field].includes(value)) row[field].push(value);
      return finish(rows);
    }
    case "add-type": {
      const [id, label, icon] = args;
      if (!id || !label || !icon) throw new Error("usage: add-type <id> <label> <icon.ico> [--before <type-id>]");
      const rows = await loadRows();
      const before = option(args, "--before") ?? "file";
      const index = rows.indexOf(findRow(rows, before));
      rows.splice(index, 0, { id, label, icon, extensions: [], names: [] });
      return finish(rows);
    }
    case "import-icon": {
      const [sourcePath] = args;
      const collection = option(args, "--collection");
      if (!sourcePath || !collection) {
        throw new Error("usage: import-icon <source.ico|source.png> --collection <id> [--as <name.ico>] [--origin <text>]");
      }
      const { name, sizes } = importIcon(sourcePath, { collection, as: option(args, "--as"), origin: option(args, "--origin") });
      process.stdout.write(`Imported ${name} (${sizes.join(", ")} px). Use it with add-type or by editing TYPE_TABLE.\n`);
      return;
    }
    case "sheet": {
      const [out] = args;
      if (!out) throw new Error("usage: sheet <out.html>");
      writeFileSync(out, renderSheet(await loadRows()));
      process.stdout.write(`Wrote ${out}.\n`);
      return;
    }
    default:
      throw new Error("commands: inventory, check, add-extension, add-name, add-type, import-icon, sheet");
  }
}

// Compare real paths: /tmp and /var are symlinks on macOS.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  });
}
