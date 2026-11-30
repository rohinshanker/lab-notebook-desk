// File-type display helpers shared by Explorer, the reader and the desk, and
// the File types key page (file-types.html). Icon choice belongs to
// file-icons.js: resolveFileIcon({name, kind, type}) -> {id, label, src} and
// FILE_TYPES = [{id, label, src, extensions: [".ext", ...]}].
import { FILE_TYPES, resolveFileIcon } from "./file-icons.js";

/** Logical Notebook kinds shown in the key; `item` is what pages pass to the resolver. */
export const NOTEBOOK_KINDS = [
  { label: "Folder", item: { name: "", kind: "", type: "folder" } },
  { label: "Note", item: { name: "", kind: "Note", type: "document" } },
  { label: "Protocol", item: { name: "", kind: "Protocol", type: "document" } },
  { label: "Sequence", item: { name: "", kind: "Sequence", type: "document" } },
  { label: "Local file", item: { name: "", kind: "File", type: "document" }, note: "Icon follows the file's extension" },
];

const DOWNLOAD_PREFIX = "/api/download?path=";

/** The resolver's icon for an item, or null when it has none or fails. */
export function fileIcon(item, resolve = resolveFileIcon) {
  try {
    const icon = resolve(item);
    return icon && typeof icon.src === "string" && icon.src ? icon : null;
  } catch {
    return null;
  }
}

/**
 * A decorative icon <img> (the row or link carries the accessible name). A
 * missing or failed image keeps its box, hidden, so the layout holds.
 */
export function iconImage(doc, item, options = {}) {
  return imageFor(doc, fileIcon(item), options);
}

/** iconImage for an already chosen {id, label, src}, or null for none. */
export function imageFor(doc, icon, { size = 16, className = "icon" } = {}) {
  const img = doc.createElement("img");
  img.className = `${className} file-icon`;
  img.width = size;
  img.height = size;
  img.alt = "";
  img.decoding = "async";
  // Set through the CSSOM so every page hides a missing icon, CSP-clean.
  const hide = () => {
    img.classList.add("file-icon-missing");
    img.style.visibility = "hidden";
  };
  if (!icon) {
    hide();
    return img;
  }
  img.dataset.icon = icon.id;
  img.title = icon.label;
  img.addEventListener("error", hide, { once: true });
  img.src = icon.src;
  return img;
}

/** "1.2 MB (1,234,567 bytes)"; "" unless `bytes` is a non-negative integer. */
export function formatSize(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return "";
  const exact = `${bytes.toLocaleString("en-US")} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 1000) return exact;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 999.95 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]} (${exact})`;
}

/** A same-origin "/api/download?path=…" link, or "" for anything else. */
export function safeDownload(href, origin) {
  if (typeof href !== "string" || !href.startsWith(DOWNLOAD_PREFIX)) return "";
  try {
    const url = new URL(href, origin);
    return url.origin === new URL(origin).origin && url.pathname === "/api/download" && url.searchParams.get("path") ? href : "";
  } catch {
    return "";
  }
}

/** The Explorer address to return to: "/explorer.html" with its own query only. */
export function safeReturn(from) {
  return typeof from === "string" && /^\/explorer\.html(\?[^#\\]*)?$/.test(from) ? from : "/explorer.html";
}

// ---------------------------------------------------------------- lookup

const bare = (ext) => String(ext).trim().toLowerCase().replace(/^\.+/, "");

/** Every known extension (lower case, no leading dot) -> its FILE_TYPES entry. */
export function extensionIndex(types = FILE_TYPES) {
  const index = new Map();
  for (const type of types) for (const ext of type.extensions || []) if (bare(ext) && !index.has(bare(ext))) index.set(bare(ext), type);
  return index;
}

/** Every whole file name a type claims ("makefile"), lower case -> its FILE_TYPES entry. */
export function nameIndex(types = FILE_TYPES) {
  const index = new Map();
  for (const type of types) for (const name of type.names || []) if (String(name).trim()) index.set(String(name).trim().toLowerCase(), type);
  return index;
}

/**
 * How a file name is recognised: {extension, known, wholeName}. A whole-name
 * match wins, then the longest known extension, else the last ".suffix".
 */
export function extensionOf(name, types = FILE_TYPES) {
  const lower = String(name).trim().toLowerCase();
  if (nameIndex(types).has(lower)) return { extension: "", known: true, wholeName: true };
  let best = "";
  for (const ext of extensionIndex(types).keys()) if (lower.endsWith("." + ext) && ext.length > best.length) best = ext;
  if (best) return { extension: "." + best, known: true, wholeName: false };
  const dot = lower.lastIndexOf(".");
  return { extension: dot > 0 && dot < lower.length - 1 ? lower.slice(dot) : "", known: false, wholeName: false };
}

/**
 * Turns what someone types ("fastq.gz", ".FQ", "reads.fastq.gz", "csv",
 * "Makefile") into a file name for the resolver: known whole names stay as
 * typed; bare or dotted extensions get a stem.
 */
export function lookupName(query, types = FILE_TYPES) {
  const text = String(query).trim();
  if (!text) return "";
  if (nameIndex(types).has(text.toLowerCase())) return text;
  if (text.startsWith(".") || !text.includes(".") || extensionIndex(types).has(bare(text))) return "file." + bare(text);
  return text;
}

/** Everything the key shows for a query: {name, extension, known, wholeName, icon} or null for blank input. */
export function describeLookup(query, types = FILE_TYPES, resolve = resolveFileIcon) {
  const name = lookupName(query, types);
  if (!name) return null;
  return { name, ...extensionOf(name, types), icon: fileIcon({ name, kind: "File", type: "document" }, resolve) };
}

// ---------------------------------------------------------------- key page

function startKey(doc) {
  const $ = (id) => doc.getElementById(id);
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const icons = (icon) => {
    const cell = el("span", "ft-icons");
    cell.append(imageFor(doc, icon, { size: 16, className: "ft-icon16" }), imageFor(doc, icon, { size: 32, className: "ft-icon32" }));
    return cell;
  };

  $("ft-kinds").replaceChildren(
    ...NOTEBOOK_KINDS.map(({ label, item, note }) => {
      const li = el("li", "ft-kind");
      const icon = fileIcon(item);
      li.append(icons(icon), el("span", "ft-kind-label", label));
      // The icon's own name, when it says more than the kind does.
      const detail = note || (!icon ? "No icon" : icon.label !== label ? icon.label : "");
      if (detail) li.append(el("span", "ft-kind-note", detail));
      return li;
    }),
  );

  $("ft-types").replaceChildren(
    ...FILE_TYPES.map((type) => {
      const row = el("tr");
      row.dataset.type = type.id;
      const icon = el("td", "ft-col-icon");
      icon.append(icons(type));
      const exts = [...(type.extensions || []).map((ext) => "." + bare(ext)), ...(type.names || [])];
      const extCell = el("td", "ft-col-ext");
      if (exts.length) extCell.append(...exts.map((ext) => el("code", "", ext)));
      else extCell.append(el("span", "ft-none", "Notebook kind or fallback"));
      const label = el("th", "ft-col-label", type.label);
      label.scope = "row";
      row.append(icon, label, extCell);
      return row;
    }),
  );
  $("ft-count").textContent = `${FILE_TYPES.length} types · ${extensionIndex().size} extensions · ${nameIndex().size} file names`;

  const params = new URLSearchParams(location.search);
  $("ft-back").href = safeReturn(params.get("from"));
  const input = $("ft-query");
  const result = $("ft-result");
  const show = () => {
    const found = describeLookup(input.value);
    if (!found) {
      result.replaceChildren(el("p", "ft-hint", "Type an extension such as .fastq.gz or a file name."));
      return;
    }
    const art = imageFor(doc, found.icon, { size: 32, className: "ft-icon32" });
    const text = el("div", "ft-result-text");
    text.append(el("p", "ft-result-label", found.icon ? found.icon.label : "No icon"));
    const detail = found.wholeName
      ? `Known file name ${found.name}`
      : found.known
        ? `Known extension ${found.extension}`
        : found.extension
          ? `Unknown extension ${found.extension}; shown with the default icon`
          : "No extension; shown with the default icon";
    text.append(el("p", found.known ? "ft-result-detail" : "ft-result-detail ft-unknown", detail));
    result.replaceChildren(art, text);
    result.dataset.known = String(found.known);
  };
  input.addEventListener("input", show);
  const initial = params.get("q");
  if (initial) input.value = initial;
  show();
}

if (typeof document !== "undefined" && document.getElementById("ft-types")) startKey(document);
