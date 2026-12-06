// Explorer: a read-only folder view over a saved project and its local files.
// Paths are opaque strings issued by /api/files; the page never builds them.
// The project name comes from /api/files at runtime.
import { formatSize, iconImage, safeDownload, fileIcon, watchReturn } from "./file-types.js";
import { hashFor } from "./desk.js";
import { workspaceStorageKey } from "./workspace-storage.js";

/** "1 folder", "2 files": a count and its noun, singular for exactly one. */
function counted(count, noun) {
  return count + " " + noun + (count === 1 ? "" : "s");
}

/**
 * Status-bar text for an /api/files listing. Benchling folders report the
 * project's saved-record total; Workspace files listings have no total and
 * count files instead.
 */
export function listingStatus(listing) {
  const folders = counted(listing.folders, "folder");
  if (!Number.isInteger(listing.total)) return folders + ", " + counted(listing.documents, "file");
  const scope = typeof listing.project === "string" && listing.project ? " in " + listing.project : "";
  return folders + ", " + counted(listing.documents, "document") + " · " + counted(listing.total, "saved record") + scope;
}

const clocks = new Map();

/**
 * Formats an ISO timestamp as "YYYY-MM-DD HH:MM" in `timeZone`, by default the
 * viewer's own, as the reader does; other strings pass through.
 */
export function formatTimestamp(value, timeZone) {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (!clocks.has(timeZone)) {
    clocks.set(timeZone, new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }));
  }
  const part = Object.fromEntries(clocks.get(timeZone).formatToParts(date).map(({ type, value: text }) => [type, text]));
  return `${part.year.padStart(4, "0")}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
}

/**
 * The address that opens Explorer at folder `path` (opaque, from /api/files):
 * inside the desk its shell route, otherwise this standalone page's own form.
 */
export function folderLink(path, pageHref, inDesk) {
  const url = new URL(pageHref);
  if (inDesk) return new URL(hashFor("explorer", path), new URL(".", url)).href;
  url.search = path ? "?" + new URLSearchParams({ path }) : "";
  url.hash = "";
  return url.href;
}

/**
 * Puts `text` on the clipboard: the Clipboard API, or when that is missing or
 * refused, the copy command on a selected text area. Resolves whether either worked.
 */
export async function copyText(text, doc, clipboard) {
  try {
    if (clipboard?.writeText) {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused: try the copy command.
  }
  const area = doc.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.className = "ex-visually-hidden";
  const focused = doc.activeElement;
  doc.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = doc.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  focused?.focus?.({ preventScroll: true });
  return copied;
}

// ---- Folder tree: pure state helpers ------------------------------------------
//
// A listing's folders expand in place. `expanded` maps each expanded folder's
// path to the path of the folder that lists it (paths stay opaque). `children`
// maps a folder's path to {status: "loading" | "loaded" | "error", entries,
// error, slow}; `slow` marks a load that has taken long enough to show.

/**
 * The rows the tree shows, depth first. Items are {type: "item", entry, level,
 * posinset, setsize, parents, expanded}, where `parents` lists the expanded
 * folders above the row and `expanded` is null for documents. An expanded
 * folder is followed by its children, or by one {type: "status", status:
 * "loading" | "empty" | "error", folder, level, error} line while it has none
 * to show; a load that is not yet slow shows nothing.
 */
export function treeRows(entries, expanded, children, level = 1, parents = []) {
  const rows = [];
  entries.forEach((entry, index) => {
    const folder = entry.type === "folder";
    const open = folder && expanded.has(entry.path) && !parents.includes(entry.path);
    rows.push({ type: "item", entry, level, posinset: index + 1, setsize: entries.length, parents, expanded: folder ? open : null });
    if (!open) return;
    const inner = [...parents, entry.path];
    const line = (status, error) => rows.push({ type: "status", status, folder: entry.path, level: level + 1, parents: inner, error });
    const child = children.get(entry.path);
    if (child?.status === "loaded" && child.entries.length) rows.push(...treeRows(child.entries, expanded, children, level + 1, inner));
    else if (child?.status === "loaded") line("empty");
    else if (child?.status === "error") line("error", child.error);
    else if (child?.slow) line("loading");
  });
  return rows;
}

/**
 * What ArrowRight or ArrowLeft does on item row `index` of `items`:
 * {expand: row}, {collapse: row}, {move: index} or null.
 */
export function arrowAction(items, index, key) {
  const row = items[index];
  if (!row) return null;
  if (key === "ArrowRight") {
    if (row.expanded === false) return { expand: row };
    const next = items[index + 1];
    return row.expanded && next && next.parents.at(-1) === row.entry.path ? { move: index + 1 } : null;
  }
  if (key !== "ArrowLeft") return null;
  if (row.expanded) return { collapse: row };
  const parent = row.parents.at(-1);
  const at = parent === undefined ? -1 : items.findIndex((item) => item.entry.path === parent);
  return at >= 0 ? { move: at } : null;
}

/**
 * False while `win` sits inside an inert part of a page above it, such as a
 * background desk tab: focus moved there would leave the page the person sees.
 * A cross-origin parent hides its frame element (null), which ends the walk.
 */
export function inView(win) {
  for (let w = win; w.frameElement; w = w.parent) if (w.frameElement.closest("[inert]")) return false;
  return true;
}

/**
 * The storage that `open()` returns, behind getItem and setItem that never
 * throw: a browser blocking site data refuses even the sessionStorage getter.
 * A refused read is null; a refused write is forgotten.
 */
export function safeStorage(open) {
  const use = (action, fallback) => {
    try {
      const storage = open();
      return storage ? action(storage) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    getItem: (key) => use((storage) => storage.getItem(key), null),
    setItem: (key, value) => void use((storage) => storage.setItem(key, value)),
  };
}

/** The expanded folders stored in `store` (a safeStorage), or none when nothing valid is stored. */
export function readExpanded(store, key) {
  try {
    const saved = JSON.parse(store.getItem(key));
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return new Map();
    return new Map(Object.entries(saved).filter(([, parent]) => typeof parent === "string"));
  } catch {
    return new Map();
  }
}

/** Stores the expanded folders in `store` (a safeStorage); a refused write lasts for this page only. */
export function writeExpanded(store, key, expanded) {
  store.setItem(key, JSON.stringify(Object.fromEntries(expanded)));
}

/** Drops the folders `parent` used to list but no longer does, now that its `entries` are known. */
export function pruneExpanded(expanded, parent, entries) {
  const folders = new Set(entries.filter((entry) => entry.type === "folder").map((entry) => entry.path));
  return new Map([...expanded].filter(([path, from]) => from !== parent || folders.has(path)));
}

/**
 * The folders between `folder` and `item`, outermost first, or null when `item`
 * is not below `folder`. Paths join names that are each percent-encoded, so a
 * literal "/" only ever separates names and every prefix is a folder's path.
 */
export function folderChain(folder, item) {
  if (typeof folder !== "string" || typeof item !== "string" || !item) return null;
  const names = item.split("/");
  const depth = folder ? folder.split("/").length : 0;
  if (names.includes("") || names.length <= depth || (folder && names.slice(0, depth).join("/") !== folder)) return null;
  return names.slice(depth + 1).map((_, index) => names.slice(0, depth + 1 + index).join("/"));
}

function startExplorer() {
  const PREVIEW_DELAY_MS = 120;
  // A folder load shows its "Loading…" line only after this long, so quick loads do not flash it.
  const SLOW_LOAD_MS = 250;
  const EXPANDED_KEY = workspaceStorageKey("ex-expanded");
  const READER_KINDS = ["Note", "Protocol"];
  const NARROW = window.matchMedia("(max-width: 760px)");
  const $ = (id) => document.getElementById(id);
  const els = {
    list: $("ex-list"), crumbs: $("ex-crumbs"), preview: $("ex-preview"),
    message: $("ex-message"), status: $("ex-status"), back: $("ex-back"),
    forward: $("ex-forward"), up: $("ex-up"), refresh: $("ex-refresh"),
    types: $("ex-types"), title: $("ex-title-text"), copy: $("ex-copy"),
  };
  // `items` are the visible tree rows (treeRows items plus their <li>); `active`
  // indexes them. `pending` is an address item that waits for expanded folders;
  // `opened` records the folders expanded to reach `item` from listing `path`, so
  // they close again if it is not found, even after a Refresh of that address.
  const NOT_OPENED = Object.freeze({ path: "", item: "", folders: Object.freeze([]) });
  const LINK_FAILED = "Could not open the folder holding the linked item.";
  const state = { listing: null, entries: [], items: [], active: -1, activePath: "", item: "", pending: "", opened: NOT_OPENED };
  // Without storage, expansions last for the page and Forward stays disabled (see maxIndex).
  const store = safeStorage(() => window.sessionStorage);
  const tree = { expanded: readExpanded(store, EXPANDED_KEY), children: new Map(), nodes: new Map() };
  let listRequest = null;
  let previewRequest = null;
  let previewTimer = 0;
  let typed = "";
  let typedAt = 0;
  let project = "";

  // ---- URL and history -------------------------------------------------------

  function readLocation() {
    const params = new URLSearchParams(location.search);
    return { path: params.get("path") || "", item: params.get("item") || "" };
  }

  function urlFor(path, item) {
    const params = new URLSearchParams();
    if (path) params.set("path", path);
    if (item) params.set("item", item);
    const query = params.toString();
    return location.pathname + (query ? "?" + query : "");
  }

  function historyIndex() {
    return (history.state && Number.isInteger(history.state.idx)) ? history.state.idx : 0;
  }

  /** The furthest history index this tab has pushed; 0 when storage is refused, so Forward never offers a move it cannot check. */
  function maxIndex() {
    return Number(store.getItem("ex-max-index") || 0);
  }

  function pushPath(path) {
    const idx = historyIndex() + 1;
    history.pushState({ idx }, "", urlFor(path, ""));
    store.setItem("ex-max-index", String(idx));
  }

  function replaceItem(item) {
    const current = readLocation();
    history.replaceState({ idx: historyIndex() }, "", urlFor(current.path, item));
    syncTypesLink();
  }

  /** The File types key returns to this folder and item. */
  function syncTypesLink() {
    els.types.href = "/file-types.html?" + new URLSearchParams({ from: location.pathname + location.search }).toString();
  }

  /** Focuses the listing, unless Explorer is a background desk tab. */
  function focusList() {
    if (inView(window)) els.list.focus({ preventScroll: true });
  }

  function updateNavButtons() {
    const focused = document.activeElement;
    els.back.disabled = historyIndex() <= 0;
    els.forward.disabled = historyIndex() >= maxIndex();
    els.up.disabled = !state.listing || state.listing.parent === null;
    els.copy.disabled = !state.listing;
    // A button that disables itself under the keyboard hands focus to the listing.
    if ([els.back, els.forward, els.up, els.copy].includes(focused) && focused.disabled && document.hasFocus()) focusList();
  }

  /** Copies a link that opens Explorer at folder `path`, and says how that went. */
  async function copyLink(path, name) {
    const link = folderLink(path, location.href, Boolean(window.deskEmbed));
    const copied = await copyText(link, document, navigator.clipboard);
    setStatus(copied ? `Copied a link to ${name}.` : `Could not copy the link to ${name}: ${link}`);
  }

  // ---- Fetching ----------------------------------------------------------------

  async function getJSON(url, controller) {
    let response;
    try {
      response = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      throw new Error("Could not reach the local desk server.");
    }
    let body = null;
    try { body = await response.json(); } catch (_) { body = null; }
    if (!response.ok) {
      const messages = {
        400: "That link is not a valid location in " + projectName() + ".",
        404: "That item is no longer in " + projectName() + ".",
      };
      const error = new Error(messages[response.status] || (body && body.error) || "The desk server returned an error.");
      error.status = response.status;
      throw error;
    }
    return body;
  }

  async function load(path, item, refresh) {
    if (listRequest) listRequest.abort();
    // An item still waiting from the previous address can no longer be selected.
    state.pending = "";
    resetTree();
    const controller = new AbortController();
    listRequest = controller;
    els.list.setAttribute("aria-busy", "true");
    syncTypesLink();
    setStatus(refresh ? "Refreshing…" : "Loading…");
    const query = new URLSearchParams({ path });
    if (refresh) query.set("refresh", "1");
    try {
      const listing = await getJSON("/api/files?" + query.toString(), controller);
      if (controller !== listRequest) return;
      renderListing(listing, item);
    } catch (error) {
      if (error.name === "AbortError") return;
      renderListingError(error);
    } finally {
      if (controller === listRequest) {
        listRequest = null;
        els.list.setAttribute("aria-busy", "false");
      }
    }
  }

  // ---- Rendering ---------------------------------------------------------------

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function setStatus(text) {
    els.status.textContent = text;
  }

  function projectName() {
    return project || "this workspace";
  }

  function iconItem(entry) {
    return { name: entry.name || "", kind: entry.kind || "", type: entry.type || "document" };
  }

  /** Type column text: the icon's label for local files, otherwise the Notebook kind. */
  function typeText(entry) {
    if (entry.type === "folder") return "Folder";
    if (entry.kind === "File") return (fileIcon(iconItem(entry)) || { label: "File" }).label;
    return entry.kind || "Document";
  }

  function hasCount(entry) {
    return Number.isInteger(entry.count) && entry.count >= 0;
  }

  function showMessage(text, withHomeLink) {
    els.message.textContent = text;
    if (withHomeLink) {
      els.message.append(" ");
      const home = node("a", "", "Go to " + (project || "the top folder"));
      home.href = urlFor("", "");
      home.addEventListener("click", (event) => { event.preventDefault(); openFolder(""); });
      els.message.append(home);
    }
    els.message.hidden = false;
  }

  function countText(count) {
    return counted(count, "document");
  }

  function shortDate(iso) {
    return typeof iso === "string" ? formatTimestamp(iso).slice(0, 10) : "";
  }

  function longDate(iso) {
    return (typeof iso === "string" && formatTimestamp(iso)) || "Unknown";
  }

  function renderCrumbs(crumbs) {
    els.crumbs.replaceChildren();
    crumbs.forEach((crumb, index) => {
      const li = node("li");
      if (index === crumbs.length - 1) {
        const here = node("span", "ex-crumb-current", crumb.name);
        here.setAttribute("aria-current", "location");
        li.append(here);
      } else {
        const link = node("a", "", crumb.name);
        link.href = urlFor(crumb.path, "");
        link.addEventListener("click", (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          openFolder(crumb.path);
        });
        li.append(link);
      }
      els.crumbs.append(li);
    });
  }

  /** The tree row for `entry`, reused across redraws so icons never reload. */
  function entryRow(entry) {
    const cached = tree.nodes.get(entry.path);
    if (cached) return cached;
    const li = node("li", "ex-entry ex-entry-" + entry.type);
    li.setAttribute("role", "treeitem");
    const name = node("span", "ex-entry-name");
    // Folders get a caret; documents keep its width so names line up.
    const caret = node("span", entry.type === "folder" ? "ex-caret" : "ex-caret ex-caret-none");
    caret.setAttribute("aria-hidden", "true");
    if (entry.type === "folder") {
      caret.addEventListener("click", (event) => {
        event.stopPropagation();
        const row = state.items[indexOfPath(entry.path)];
        if (row) setExpanded(row, !row.expanded);
        focusList();
      });
    }
    name.append(iconImage(document, iconItem(entry), { size: 16, className: "ex-icon" }));
    name.append(node("span", "ex-entry-label", entry.type === "folder" ? entry.name : entry.label));
    li.append(caret, name);
    const type = typeText(entry);
    const updated = shortDate(entry.updated);
    const said = entry.type === "folder" ? [entry.name, "folder"] : [entry.label, type];
    if (entry.type === "folder" && hasCount(entry)) {
      const count = countText(entry.count);
      name.append(node("span", "ex-entry-count", count));
      said.push(count);
    }
    if (updated) said.push("updated " + updated);
    const kind = node("span", "ex-entry-kind", type);
    kind.title = type;
    li.append(kind);
    li.append(node("span", "ex-entry-updated ex-col-updated", updated));
    li.setAttribute("aria-label", said.join(", "));
    if (entry.type !== "folder") li.title = entry.name + " · " + entry.id;
    li.addEventListener("click", () => {
      if (entry.type === "folder") openFolder(entry.path);
      else select(indexOfPath(entry.path), true);
      focusList();
      if (entry.type === "document" && NARROW.matches) els.preview.scrollIntoView({ block: "start" });
    });
    tree.nodes.set(entry.path, li);
    return li;
  }

  // ---- Folder tree ------------------------------------------------------------

  function indexOfPath(path) {
    return path ? state.items.findIndex((row) => row.entry.path === path) : -1;
  }

  function loading() {
    return [...tree.children.values()].some((record) => record.status === "loading");
  }

  function saveExpanded(expanded) {
    tree.expanded = expanded;
    writeExpanded(store, EXPANDED_KEY, expanded);
  }

  /** Stops and forgets a folder's load or error, so expanding it asks again. */
  function forget(path) {
    const record = tree.children.get(path);
    if (!record || record.status === "loaded") return;
    record.controller.abort();
    clearTimeout(record.timer);
    tree.children.delete(path);
  }

  function resetTree() {
    for (const path of [...tree.children.keys()]) forget(path);
    tree.children.clear();
  }

  function treeLine(row, id) {
    const text = { loading: "Loading…", empty: "Empty", error: row.error + " Collapse and expand to try again." }[row.status];
    const line = node("li", "ex-tree-line ex-tree-" + row.status, text);
    line.id = id;
    line.setAttribute("role", "none");
    line.setAttribute("aria-hidden", "true");
    line.style.setProperty("--ex-depth", String(row.level - 1));
    // Screen readers hear the line as the folder's description.
    tree.nodes.get(row.folder)?.setAttribute("aria-describedby", id);
    return line;
  }

  /** Redraws the visible rows, starts loads for expanded folders and keeps the selection. */
  function renderTree() {
    const items = [];
    let lines = 0;
    const nodes = treeRows(state.entries, tree.expanded, tree.children).map((row) => {
      if (row.type === "status") return treeLine(row, "ex-line-" + lines++);
      const li = entryRow(row.entry);
      li.id = "ex-entry-" + items.length;
      li.setAttribute("aria-level", String(row.level));
      li.setAttribute("aria-posinset", String(row.posinset));
      li.setAttribute("aria-setsize", String(row.setsize));
      li.setAttribute("aria-selected", "false");
      li.removeAttribute("aria-describedby");
      li.style.setProperty("--ex-depth", String(row.level - 1));
      if (row.expanded === null) li.removeAttribute("aria-expanded");
      else li.setAttribute("aria-expanded", String(row.expanded));
      li.setAttribute("aria-busy", String(Boolean(row.expanded) && tree.children.get(row.entry.path)?.status === "loading"));
      items.push({ ...row, li });
      return li;
    });
    els.list.replaceChildren(...nodes);
    state.items = items;
    const open = new Set(items.filter((row) => row.expanded).map((row) => row.entry.path));
    for (const path of [...tree.children.keys()]) if (!open.has(path)) forget(path);
    for (const row of items) {
      if (!row.expanded || tree.children.has(row.entry.path)) continue;
      loadChildren(row.entry);
      row.li.setAttribute("aria-busy", "true");
    }
    state.active = -1;
    const at = indexOfPath(state.activePath);
    if (at >= 0) markActive(at, false);
    else els.list.removeAttribute("aria-activedescendant");
  }

  async function loadChildren(folder) {
    const controller = new AbortController();
    const record = { status: "loading", controller, slow: false, timer: 0 };
    tree.children.set(folder.path, record);
    const current = () => tree.children.get(folder.path) === record;
    record.timer = setTimeout(() => {
      if (!current()) return;
      record.slow = true;
      renderTree();
    }, SLOW_LOAD_MS);
    try {
      const listing = await getJSON("/api/files?" + new URLSearchParams({ path: folder.path }).toString(), controller);
      if (!current()) return;
      if (!Array.isArray(listing?.entries)) throw new Error("The desk server returned an unreadable folder.");
      Object.assign(record, { status: "loaded", entries: listing.entries });
      saveExpanded(pruneExpanded(tree.expanded, folder.path, listing.entries));
    } catch (error) {
      if (error.name === "AbortError" || !current()) return;
      Object.assign(record, { status: "error", error: error.message });
    } finally {
      clearTimeout(record.timer);
    }
    renderTree();
    settlePending();
    // A retry that worked ends the failure the status line reported, unless something newer replaced it.
    const failing = [...tree.children.values()].some((other) => other.status === "error");
    if (record.status === "loaded" && !failing && els.status.textContent === LINK_FAILED) setStatus(listingStatus(state.listing));
  }

  /** Expands or collapses a folder row in place; a selection inside a collapsed folder moves to it. */
  function setExpanded(row, open) {
    const path = row.entry.path;
    const expanded = new Map(tree.expanded);
    if (open) expanded.set(path, row.parents.at(-1) ?? state.listing.path);
    else expanded.delete(path);
    saveExpanded(expanded);
    if (!open) forget(path);
    if (!open && state.pending.startsWith(path + "/")) {
      // Closing a folder on the way to a waiting address item cancels it.
      state.pending = "";
      state.opened = NOT_OPENED;
      replaceItem("");
    }
    const inside = !open && Boolean(state.items[state.active]?.parents.includes(path));
    renderTree();
    if (inside) select(indexOfPath(path), true);
  }

  /** Selects the address's item once expanded folders show it, or gives up when none still loads. */
  function settlePending() {
    if (!state.pending) return;
    const found = indexOfPath(state.pending);
    if (found >= 0) {
      state.opened = NOT_OPENED;
      select(found, true);
    } else if (!loading()) {
      dropItem(state.pending);
    }
  }

  /** Expands the folders between this listing and the address's item, as carets would. */
  function openTowards(item) {
    const from = state.listing.path;
    if (state.opened.path !== from || state.opened.item !== item) state.opened = { path: from, item, folders: [] };
    const chain = folderChain(from, item) || [];
    const expanded = new Map(tree.expanded);
    chain.forEach((path, index) => {
      if (expanded.has(path)) return;
      expanded.set(path, index ? chain[index - 1] : from);
      state.opened.folders.push(path);
    });
    if (expanded.size !== tree.expanded.size) saveExpanded(expanded);
  }

  /**
   * Gives up on an address item that could not be shown: clears it, selects the
   * first row and says why in the status line, naming only the folder searched.
   * A missing item also closes the folders opened for it; a folder that failed
   * to load stays open with its retry line.
   */
  function dropItem(item) {
    const failed = (folderChain(state.listing.path, item) || []).some((path) => tree.children.get(path)?.status === "error");
    const opened = state.opened.path === state.listing.path && state.opened.item === item ? state.opened.folders : [];
    state.pending = "";
    state.opened = NOT_OPENED;
    if (!failed && opened.length) {
      const expanded = new Map(tree.expanded);
      for (const path of opened) expanded.delete(path);
      saveExpanded(expanded);
      renderTree();
    }
    replaceItem("");
    clearPreview();
    if (state.items.length) select(0, true);
    setStatus(failed ? LINK_FAILED : "The linked item was not found in " + (state.listing.name || projectName()) + ".");
  }

  function renderListing(listing, item) {
    state.listing = listing;
    state.entries = listing.entries;
    els.message.hidden = true;
    renderCrumbs(listing.crumbs);
    project = typeof listing.project === "string" ? listing.project : "";
    const appName = project ? project + " Explorer" : "Explorer";
    els.title.textContent = appName;
    document.title = (listing.name && listing.name !== project ? listing.name + " · " : "") + appName;
    resetTree();
    tree.nodes.clear();
    saveExpanded(pruneExpanded(tree.expanded, listing.path, listing.entries));
    state.activePath = "";
    state.pending = "";
    if (item) openTowards(item);
    renderTree();
    setStatus(listingStatus(listing));
    if (!listing.entries.length) showMessage("This folder is empty.", false);
    const wanted = indexOfPath(item);
    if (wanted >= 0) {
      select(wanted, true);
    } else if (item && loading()) {
      // The item is inside a folder that is still loading.
      clearPreview();
      state.pending = item;
      markActive(0, true);
    } else if (item) {
      dropItem(item);
    } else {
      clearPreview();
      if (state.items.length) select(0, true);
    }
    updateNavButtons();
  }

  function renderListingError(error) {
    state.listing = null;
    state.entries = [];
    state.activePath = "";
    state.pending = "";
    resetTree();
    tree.nodes.clear();
    renderTree();
    renderCrumbs([{ name: project || "Top folder", path: "" }, { name: "Not found", path: "" }]);
    clearPreview();
    showMessage(error.message, error.status === 404 || error.status === 400);
    setStatus("Could not open this folder.");
    updateNavButtons();
  }

  function clearPreview() {
    if (previewRequest) previewRequest.abort();
    clearTimeout(previewTimer);
    state.item = "";
    els.preview.replaceChildren(
      node("h2", "", "Preview"),
      node("p", "ex-hint", "Nothing selected. Click an item or use the arrow keys; Enter opens it and Backspace goes up."),
    );
    els.preview.querySelector("h2").id = "ex-preview-title";
  }

  function previewHeading(text, entry) {
    const heading = node("h2", "ex-preview-heading");
    heading.id = "ex-preview-title";
    if (entry) heading.append(iconImage(document, iconItem(entry), { size: 32, className: "ex-preview-icon" }));
    heading.append(node("span", "", text));
    return heading;
  }

  function addFact(list, label, value) {
    list.append(node("dt", "", label), node("dd", "", value));
  }

  function safeReader(href) {
    return typeof href === "string" && /^\/#doc\/[A-Za-z0-9_]+$/.test(href) ? href : "";
  }

  function safeSource(href) {
    try {
      const url = new URL(href);
      const host = url.hostname;
      return url.protocol === "https:" && !url.username && !url.password && !url.port &&
        (host === "benchling.com" || host.endsWith(".benchling.com")) ? url.href : "";
    } catch { return ""; }
  }

  function renderFolderPreview(entry) {
    const facts = node("dl", "ex-facts");
    addFact(facts, "Type", "Folder");
    if (hasCount(entry)) addFact(facts, "Contains", countText(entry.count) + ", including subfolders");
    if (entry.updated) addFact(facts, "Latest update", longDate(entry.updated));
    const open = node("button", "ex-button", "Open folder");
    open.type = "button";
    open.addEventListener("click", () => openFolder(entry.path));
    const link = node("button", "ex-button", "Copy link");
    link.type = "button";
    link.title = "Copy a link to this folder";
    link.addEventListener("click", () => copyLink(entry.path, entry.name));
    const actions = node("p", "ex-actions");
    actions.append(open, link);
    els.preview.replaceChildren(previewHeading(entry.name, entry), facts, actions);
  }

  // ---- Workspace file previews: plain data from /api/preview, built with textContent only ----

  /** A labelled box for a file preview. */
  function previewBox(label, className) {
    const box = node("div", "ex-file-preview " + className);
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", label);
    return box;
  }

  function tablePreview(data) {
    const box = previewBox("Table preview", "ex-table-preview");
    const rows = Array.isArray(data.rows) ? data.rows.filter(Array.isArray) : [];
    if (!rows.length) {
      box.append(node("p", "ex-hint", "This table is empty."));
      return box;
    }
    const line = (cells, tag) => {
      const tr = node("tr");
      for (const cell of cells) {
        const element = node(tag, "", String(cell));
        if (tag === "th") element.scope = "col";
        tr.append(element);
      }
      return tr;
    };
    const table = node("table", "ex-table");
    const head = node("thead");
    const body = node("tbody");
    head.append(line(rows[0], "th"));
    body.append(...rows.slice(1).map((row) => line(row, "td")));
    table.append(head, body);
    // A wide table scrolls inside the pane; a tab stop lets the keyboard scroll it.
    const scroller = node("div", "ex-table-scroll");
    scroller.tabIndex = 0;
    scroller.setAttribute("role", "region");
    scroller.setAttribute("aria-label", "Table, scrollable");
    scroller.append(table);
    box.append(scroller);
    const kept = [data.more_rows && `${rows.length} rows`, data.more_columns && `${rows[0].length} columns`].filter(Boolean);
    if (kept.length) box.append(node("p", "ex-more", `Preview shows only the first ${kept.join(" and ")}. Download the file for all of it.`));
    if (data.clipped) box.append(node("p", "ex-more", "Long cells are shortened."));
    return box;
  }

  function notebookPreview(data) {
    const box = previewBox("Notebook preview", "ex-notebook");
    const cells = (Array.isArray(data.cells) ? data.cells : []).filter((cell) => typeof cell?.text === "string");
    for (const cell of cells) {
      const item = node("div", "ex-nb-cell");
      item.append(node("p", "ex-nb-label", { markdown: "Markdown", code: "Code", raw: "Raw text" }[cell.type] || "Cell"));
      item.append(node(cell.type === "code" ? "pre" : "p", cell.type === "code" ? "ex-nb-code" : "ex-nb-text", cell.text));
      const outputs = (Array.isArray(cell.outputs) ? cell.outputs : []).filter((output) => typeof output === "string");
      if (outputs.length) item.append(node("p", "ex-nb-label", "Output"), ...outputs.map((output) => node("pre", "ex-nb-output", output)));
      box.append(item);
    }
    if (!cells.length) box.append(node("p", "ex-hint", "This notebook has no cells to show."));
    if (data.more_cells || data.clipped) box.append(node("p", "ex-more", "Preview shortened. Download the notebook for all of it."));
    if (Number.isInteger(data.omitted) && data.omitted > 0) {
      box.append(node("p", "ex-more", `${counted(data.omitted, "item")} not shown: rich output such as HTML, images or scripts, or an unknown cell type.`));
    }
    return box;
  }

  function imagePreview(data, name) {
    if (typeof data.src !== "string" || !/^\/api\/image\?path=[^#\s]+$/.test(data.src)) return null;
    const box = previewBox("Image preview", "ex-image-preview");
    const image = node("img", "ex-image");
    image.alt = name;
    image.addEventListener("error", () => image.replaceWith(node("p", "ex-hint", "The image could not be shown here.")), { once: true });
    image.src = data.src;
    box.append(image);
    return box;
  }

  /** The preview for a workspace file's `preview` data, or null when there is none to show (an older server sends none). */
  function filePreview(data, name) {
    if (!data || typeof data !== "object") return null;
    if (data.kind === "none") return typeof data.reason === "string" ? node("p", "ex-hint", data.reason) : null;
    if (data.kind === "table") return tablePreview(data);
    if (data.kind === "notebook") return notebookPreview(data);
    if (data.kind === "image") return imagePreview(data, name);
    return null;
  }

  function renderDocumentPreview(doc) {
    const local = doc.kind === "File";
    const facts = node("dl", "ex-facts");
    addFact(facts, "Type", typeText(doc));
    addFact(facts, local ? "File" : "Record ID", doc.id);
    const size = local ? formatSize(doc.size) : "";
    if (size) addFact(facts, "Size", size);
    addFact(facts, "Folder", doc.location);
    addFact(facts, local ? "Modified" : "Updated in Benchling", longDate(doc.updated));
    if (!local || doc.saved) addFact(facts, "Saved locally", doc.saved || "Unknown");
    const actions = node("p", "ex-actions");
    const download = safeDownload(doc.download, location.origin);
    if (download) {
      const link = node("a", "ex-button ex-button-default");
      link.href = download;
      link.download = String(doc.name || "").split("/").pop() || "download";
      const icon = node("img", "ex-button-icon");
      Object.assign(icon, { src: "/assets/icons/floppy_drive_3-5.ico", alt: "", width: 16, height: 16 });
      link.append(icon, "Download");
      actions.append(link);
    }
    const reader = safeReader(doc.reader);
    if (reader) {
      const link = node("a", "ex-button ex-button-default", "Open in reader");
      link.href = reader;
      actions.append(link);
    }
    const source = safeSource(doc.url);
    if (source) {
      const link = node("a", "ex-button", "Benchling original ↗");
      link.href = source;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      actions.append(link);
    }
    const parts = [previewHeading(doc.name, doc), facts, actions];
    if (doc.excerpt && doc.excerpt.length) {
      const box = node("div", "ex-excerpt");
      box.setAttribute("role", "group");
      box.setAttribute("aria-label", "Excerpt");
      for (const section of doc.excerpt) {
        if (section.title) box.append(node("h3", "", section.title));
        for (const line of section.lines) box.append(node("p", "", line));
      }
      if (doc.truncated) box.append(node("p", "ex-more", "Excerpt shortened. Open the reader for the full saved copy."));
      parts.push(box);
    } else if (local) {
      const shown = filePreview(doc.preview, String(doc.name || ""));
      if (shown) parts.push(shown);
      else if (!download) parts.push(node("p", "ex-hint", "Local files have no preview here."));
    } else if (!reader) {
      parts.push(node("p", "ex-hint", "Preview is not available for this record type. Open the Benchling original for its contents."));
    }
    els.preview.replaceChildren(...parts);
  }

  async function loadPreview(entry) {
    if (previewRequest) previewRequest.abort();
    const controller = new AbortController();
    previewRequest = controller;
    els.preview.setAttribute("aria-busy", "true");
    try {
      const doc = await getJSON("/api/preview?" + new URLSearchParams({ path: entry.path }).toString(), controller);
      if (controller === previewRequest && state.item === entry.path) renderDocumentPreview(doc);
    } catch (error) {
      if (error.name === "AbortError") return;
      if (state.item !== entry.path) return;
      els.preview.replaceChildren(previewHeading(entry.label, entry), node("p", "ex-error", error.message));
    } finally {
      if (controller === previewRequest) {
        previewRequest = null;
        els.preview.setAttribute("aria-busy", "false");
      }
    }
  }

  // ---- Selection and navigation -----------------------------------------------

  /** Marks visible row `index` as the active one; `scroll` brings it into view. */
  function markActive(index, scroll) {
    state.items[state.active]?.li.setAttribute("aria-selected", "false");
    const row = state.items[index];
    state.active = index;
    state.activePath = row.entry.path;
    row.li.setAttribute("aria-selected", "true");
    els.list.setAttribute("aria-activedescendant", row.li.id);
    if (scroll) row.li.scrollIntoView({ block: "nearest" });
  }

  function select(index, showPreview) {
    if (index < 0 || index >= state.items.length) return;
    markActive(index, true);
    if (!showPreview) return;
    state.pending = "";
    const entry = state.items[index].entry;
    if (state.item === entry.path) return;
    state.item = entry.path;
    replaceItem(entry.type === "document" ? entry.path : "");
    clearTimeout(previewTimer);
    if (entry.type === "folder") {
      if (previewRequest) previewRequest.abort();
      renderFolderPreview(entry);
      return;
    }
    els.preview.replaceChildren(previewHeading(entry.label, entry), node("p", "ex-hint", "Loading preview…"));
    previewTimer = setTimeout(() => loadPreview(entry), PREVIEW_DELAY_MS);
  }

  /** Steps into `path`; a repeat while that folder is still loading (a double-click) is ignored. */
  function openFolder(path) {
    if (listRequest && readLocation().path === path) return;
    pushPath(path);
    load(path, "", false);
  }

  function openActive() {
    const entry = state.items[state.active]?.entry;
    if (!entry) return;
    if (entry.type === "folder") {
      openFolder(entry.path);
    } else if (READER_KINDS.includes(entry.kind)) {
      const href = "/#doc/" + encodeURIComponent(entry.id);
      if (!(window.deskEmbed && window.deskEmbed.open(href))) location.href = href;
    } else {
      select(state.active, true);
    }
  }

  function goUp() {
    if (state.listing && state.listing.parent !== null) openFolder(state.listing.parent);
  }

  function typeAhead(key) {
    const now = Date.now();
    typed = (now - typedAt > 700 ? "" : typed) + key.toLowerCase();
    typedAt = now;
    const count = state.items.length;
    const start = typed.length === 1 ? state.active + 1 : state.active;
    for (let step = 0; step < count; step += 1) {
      const index = (Math.max(start, 0) + step) % count;
      const entry = state.items[index].entry;
      const label = (entry.type === "folder" ? entry.name : entry.label).toLowerCase();
      if (label.startsWith(typed)) {
        select(index, true);
        return;
      }
    }
  }

  function onListKey(event) {
    const last = state.items.length - 1;
    const page = Math.max(1, Math.floor(els.list.clientHeight / 28) - 1);
    const moves = {
      ArrowDown: state.active + 1, ArrowUp: state.active - 1, Home: 0, End: last,
      PageDown: Math.min(last, state.active + page), PageUp: Math.max(0, state.active - page),
    };
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const action = arrowAction(state.items, state.active, event.key);
      if (action?.expand) setExpanded(action.expand, true);
      else if (action?.collapse) setExpanded(action.collapse, false);
      else if (action) select(action.move, true);
    } else if (event.key in moves) {
      event.preventDefault();
      select(Math.max(0, Math.min(last, moves[event.key])), true);
    } else if (event.key === "Enter") {
      event.preventDefault();
      openActive();
    } else if (event.key === " ") {
      event.preventDefault();
      select(Math.max(state.active, 0), true);
    } else if (event.key.length === 1 && /\S/.test(event.key)) {
      typeAhead(event.key);
    }
  }

  function onGlobalKey(event) {
    const target = event.target;
    const editing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if (editing) return;
    if (event.altKey && event.key === "ArrowLeft") { event.preventDefault(); history.back(); }
    else if (event.altKey && event.key === "ArrowRight") { event.preventDefault(); history.forward(); }
    else if ((event.altKey && event.key === "ArrowUp") || (event.key === "Backspace" && !event.altKey)) {
      event.preventDefault();
      goUp();
    } else if (event.key === "F5" && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      refresh();
    }
  }

  function refresh() {
    const current = readLocation();
    load(current.path, current.item, true);
  }

  function start() {
    if (!history.state || !Number.isInteger(history.state.idx)) {
      history.replaceState({ idx: 0 }, "", location.href);
      store.setItem("ex-max-index", "0");
    }
    els.back.addEventListener("click", () => history.back());
    els.forward.addEventListener("click", () => history.forward());
    els.up.addEventListener("click", goUp);
    els.refresh.addEventListener("click", refresh);
    els.copy.addEventListener("click", () => state.listing && copyLink(state.listing.path, state.listing.name || projectName()));
    watchReturn(globalThis.navigation, els.types, window);
    els.list.addEventListener("keydown", onListKey);
    els.list.addEventListener("dblclick", (event) => {
      const row = event.target instanceof Element ? event.target.closest("[role=treeitem]") : null;
      const active = state.items[state.active];
      if (row && active && row === active.li && active.entry.type === "document") openActive();
    });
    document.addEventListener("keydown", onGlobalKey);
    window.addEventListener("popstate", () => {
      const current = readLocation();
      load(current.path, current.item, false);
    });
    const initial = readLocation();
    load(initial.path, initial.item, false);
    focusList();
  }

  start();
}

if (typeof document !== "undefined" && document.getElementById("ex-list")) startExplorer();
