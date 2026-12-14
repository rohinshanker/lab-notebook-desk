// Notebook Desk: a tab shell around the desk's own pages. Each tab is a
// same-origin iframe, so switching tabs keeps every page's live state.
//
// Host routes (location.hash of index.html):
//   "" or #files -> Explorer (pinned first tab, the default)
//   #files/<path> -> Explorer at that folder (an opaque /api/files path)
//   #doc/<id>    -> a reader tab for that record
//   #reader      -> a reader tab on the library's first document
//   #protocols   -> a reader tab showing the Protocols group
//   #figures or #figures/<tool> -> pinned Figure Creator and its editors
//   #cycler -> legacy shortcut for the PCR cycle editor
// The open tabs persist in sessionStorage, so a refresh restores them and a
// new browser session opens Explorer with Figure Creator beside it. Pages inside tabs reach the
// shell through embed.js and window.deskShell.

import { iconImage } from "./file-types.js";

import { figureTools } from "./figure-tools.js";
import { workspaceStorageKey } from "./workspace-storage.js";

export const PAGES = { explorer: "explorer.html", reader: "reader.html", figures: "figures.html" };
export const PROTOCOLS_PAGE = `${PAGES.reader}#protocols`;
export const STORAGE_KEY = workspaceStorageKey("notebook-desk:tabs");
export const LIBRARY_URL = "api/library";
const LABELS = { explorer: "Explorer", reader: "Notebook Reader", figures: "Figure Creator" };
const ICONS = {
  explorer: "assets/icons/directory_explorer.ico",
  reader: "assets/icons/notepad.ico",
  figures: "assets/icons/paint_file.ico",
};
const READER_TITLE_SUFFIX = / - Notebook Reader$/;
const MAX_RESULTS = 50;
const DRAG_SLOP = 5; // px a pressed tab travels sideways before it is being dragged

// ---------------------------------------------------------------- routes

/** Decodes "#doc/<id>"; returns null when the hash is not a readable doc route. */
export function docId(hash) {
  if (!hash.startsWith("#doc/") || hash.length <= 5) return null;
  try {
    return decodeURIComponent(hash.slice(5));
  } catch {
    return null;
  }
}

export function docUrl(id) {
  return `${PAGES.reader}#doc/${encodeURIComponent(id)}`;
}

/**
 * Maps a URL to the tab that should show it, or null when it is not a desk
 * page. Result: {kind, url, id, shell}; `url` is relative to the shell's
 * directory (null keeps the tab's current page), `id` is the reader record,
 * and `shell` marks a link to the shell page itself.
 */
export function routeFor(href, base) {
  let url;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  const home = new URL(".", base);
  if (url.origin !== home.origin || !url.pathname.startsWith(home.pathname)) return null;
  const name = url.pathname.slice(home.pathname.length);
  const id = docId(url.hash);
  if (name === "" || name === "index.html") {
    if (id !== null) return { kind: "reader", url: docUrl(id), id, shell: true };
    if (url.hash.startsWith("#files/")) {
      const path = url.hash.slice("#files/".length);
      return { kind: "explorer", url: path ? `${PAGES.explorer}?${new URLSearchParams({ path })}` : PAGES.explorer, id: null, shell: true };
    }
    if (url.hash === "#reader") return { kind: "reader", url: PAGES.reader, id: null, shell: true };
    if (url.hash === "#protocols") return { kind: "reader", url: PROTOCOLS_PAGE, id: null, shell: true };
    if (url.hash === "#cycler" || url.hash === "#figures" || url.hash.startsWith("#figures/")) {
      const slug = url.hash === "#cycler" ? "pcr-cycle" : url.hash.slice("#figures/".length);
      const tool = figureTools.find((item) => item.id === slug);
      return { kind: "figures", url: tool?.page || PAGES.figures, id: null, shell: true };
    }
    return { kind: "explorer", url: null, id: null, shell: true };
  }
  const rest = url.search + url.hash;
  if (name === PAGES.explorer) return { kind: "explorer", url: url.search ? name + url.search : null, id: null, shell: false };
  if (name === PAGES.reader) return { kind: "reader", url: name + rest, id, shell: false };
  if (name === PAGES.figures || figureTools.some((tool) => tool.page === name))
    return { kind: "figures", url: name, id: null, shell: false };
  return null;
}

/**
 * The shell hash that reopens a tab of `kind` showing record `id`, or Explorer
 * at folder `id` (null: wherever it is); a reader on `page` PROTOCOLS_PAGE shows the Protocols group.
 */
export function hashFor(kind, id, page) {
  if (kind === "reader" && id === null) return page === PROTOCOLS_PAGE ? "#protocols" : "#reader";
  if (kind === "reader") return `#doc/${encodeURIComponent(id)}`;
  if (kind === "explorer") return id === null ? "" : `#files/${id}`;
  if (kind !== "figures") return "";
  const tool = figureTools.find((item) => item.page === page);
  return tool ? `#figures/${tool.id}` : "#figures";
}

/** Tab label from a reader page title ("<doc> - Notebook Reader"). */
export function readerLabel(title) {
  return (title || "").replace(READER_TITLE_SUFFIX, "").trim() || LABELS.reader;
}

/** Parses saved tabs [{kind, url, label, docKind?}], keeping the two pinned tabs first and dropping anything invalid. */
export function restoreTabs(raw, base) {
  let saved = [];
  try {
    saved = JSON.parse(raw || "[]");
  } catch {
    saved = [];
  }
  const tabs = [{ kind: "explorer", url: PAGES.explorer }, { kind: "figures", url: PAGES.figures }];
  if (!Array.isArray(saved)) return tabs;
  for (const entry of saved) {
    const route = entry && typeof entry.url === "string" ? routeFor(entry.url, base) : null;
    if (!route || route.shell) continue;
    if (entry.kind === "cycler" && route.kind === "figures" && route.url === "cycler.html") {
      tabs[1].url = route.url;
      continue;
    }
    if (route.kind !== entry.kind) continue;
    if (route.kind === "explorer") tabs[0].url = route.url || PAGES.explorer;
    else if (route.kind === "figures") tabs[1].url = route.url;
    else {
      const tab = { kind: route.kind, url: route.url, label: typeof entry.label === "string" ? entry.label : "" };
      if (route.kind === "reader" && typeof entry.docKind === "string" && entry.docKind) tab.docKind = entry.docKind;
      tabs.push(tab);
    }
  }
  return tabs;
}

/** Library headers for the launcher: featured documents first, then the index, deduplicated. */
export function libraryHeaders(body) {
  const seen = new Map();
  const headers = [];
  for (const item of [...(body?.documents || []), ...(body?.index || [])]) {
    if (!item || typeof item.id !== "string") continue;
    const folders = Array.isArray(item.folders) ? item.folders.filter(part => typeof part === "string" && part) : [];
    if (seen.has(item.id)) {
      const header = seen.get(item.id);
      if (!header.folders.length) header.folders = folders;
      if (!header.kind) header.kind = item.kind || "";
      continue;
    }
    const header = { id: item.id, title: typeof item.title === "string" && item.title ? item.title : item.id, kind: item.kind || "", folders };
    seen.set(item.id, header);
    headers.push(header);
  }
  return { featured: (body?.documents || []).length, headers };
}

/** Title substring or exact record ID, like `desk.py find`. */
export function findDocuments(headers, term, limit = MAX_RESULTS) {
  return term.trim() ? filterDocuments(headers, term, {}, limit).matches : [];
}

/** Combine title/ID search with exact kind and a folder subtree; count before capping. */
export function filterDocuments(headers, term, { kind = "", folder = "" } = {}, limit = MAX_RESULTS) {
  const query = term.trim().toLowerCase();
  let path;
  try {
    path = folder ? JSON.parse(folder) : [];
  } catch {
    return { matches: [], total: 0 };
  }
  if (!Array.isArray(path) || path.some(part => typeof part !== "string")) return { matches: [], total: 0 };
  const matches = headers.filter(header =>
    (!query || header.title.toLowerCase().includes(query) || header.id.toLowerCase() === query) &&
    (!kind || header.kind === kind) &&
    path.every((part, index) => header.folders?.[index] === part));
  return { matches: matches.slice(0, limit), total: matches.length };
}

// ---------------------------------------------------------------- overflow

// The tab order is one array: the first `shown` tabs are the strip, left to
// right, and the rest are the "More open tabs" list, top first. Only the order
// is saved, so a rearranged strip survives a refresh; last-used times live in
// memory.

/** Moves a listed `tab` to the end of the strip. Returns {order, shown}; `order` is not changed. */
export function promote(order, shown, tab) {
  const index = order.indexOf(tab);
  if (index < shown) return { order, shown };
  const next = order.filter((item) => item !== tab);
  next.splice(shown, 0, tab);
  return { order: next, shown: shown + 1 };
}

/**
 * Fits the strip to its measured room. While `fits(order, count)` is false,
 * the least recently used strip tab (lowest `used`, leftmost on ties) that is
 * neither pinned nor `active` moves to the top of the list; then tabs return
 * from the top of the list while they fit. Returns {order, shown}.
 */
export function fitTabs(order, shown, { pinned, active, used, fits }) {
  const next = [...order];
  let count = shown;
  while (!fits(next, count)) {
    let victim = -1;
    for (let i = 0; i < count; i += 1) {
      const tab = next[i];
      if (!pinned(tab) && tab !== active && (victim < 0 || used(tab) < used(next[victim]))) victim = i;
    }
    if (victim < 0) break;
    next.splice(count - 1, 0, ...next.splice(victim, 1));
    count -= 1;
  }
  while (count < next.length && fits(next, count + 1)) count += 1;
  return { order: next, shown: count };
}

/** Accessible name of the overflow button. */
export function moreLabel(count) {
  return `${count} more open tab${count === 1 ? "" : "s"}`;
}

// ---------------------------------------------------------------- reorder

// A closable strip tab can be dragged, or moved with Shift+ArrowLeft and
// Shift+ArrowRight, to another place among the strip's closable tabs. Pinned
// tabs stay first and the list keeps its own order.

/**
 * Strip index a dragged tab belongs at. `boxes` are the strip tabs' resting
 * {left, width}, in order; the tab at `from` is held with its left edge at
 * `left`. It passes a neighbour once its leading edge crosses that neighbour's
 * middle, and stays at or after `first` (the first closable tab).
 */
export function dropIndex(boxes, from, left, first = 0) {
  const middle = (box) => box.left + box.width / 2;
  let to = from;
  while (to + 1 < boxes.length && left + boxes[from].width > middle(boxes[to + 1])) to += 1;
  if (to === from) while (to > first && left < middle(boxes[to - 1])) to -= 1;
  return to;
}

/** Announcement after a keyboard move. */
export function movedLabel(label, position, count) {
  return `${label} moved to position ${position} of ${count}`;
}

// ---------------------------------------------------------------- shell

export function createDesk(root = document, { storage = sessionStorage, fetchImpl = fetch.bind(globalThis) } = {}) {
  const $ = (id) => root.getElementById(id);
  const ui = {
    tablist: $("desk-tabs"),
    more: $("desk-more"),
    moreCount: $("desk-more-count"),
    moreList: $("desk-more-list"),
    moreRows: $("desk-more-rows"),
    status: $("desk-status"),
    panels: $("desk-panels"),
    add: $("desk-new"),
    launcher: $("desk-launcher"),
    launcherClose: $("desk-launcher-close"),
    find: $("desk-find"),
    findStatus: $("desk-find-status"),
    type: $("desk-type"),
    folder: $("desk-folder"),
    results: $("desk-results"),
    newReader: $("desk-new-reader"),
  };
  const tabs = [];
  let active = null;
  let serial = 0;
  let shown = 0; // tabs[0..shown) are the strip; the rest are the overflow list
  let clock = 0; // last-used stamps
  let settling = false; // the shell is moving focus within the list itself
  let drag = null; // a pressed closable tab: {tab, pointerId, startX, grab, x, held}; `held` once it is being dragged
  let library = null;

  function el(tag, props = {}, ...children) {
    const node = root.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "text") node.textContent = value;
      else if (key in node && !key.includes("-")) node[key] = value;
      else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  }

  // ---- tab state

  /** Current page of a tab, relative to the shell, read live from its frame when loaded. */
  function currentUrl(tab) {
    if (!tab.loaded) return tab.url;
    try {
      const route = routeFor(tab.frame.contentWindow.location.href, location.href);
      if (route && route.kind === tab.kind && !route.shell) return route.url || PAGES.explorer;
    } catch {
      // A blocked or failed load (an error page) keeps the tab's last desk page.
    }
    return tab.url;
  }

  function currentId(tab) {
    return tab.kind === "reader" ? routeFor(currentUrl(tab), location.href)?.id ?? null : null;
  }

  function save() {
    for (const tab of tabs) tab.url = currentUrl(tab);
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(tabs.map(({ kind, url, label, docKind }) => ({ kind, url, label, ...(docKind ? { docKind } : {}) }))));
    } catch {
      // Storage may be full or disabled; tabs then last for this page only.
    }
  }

  function labelOf(tab) {
    if (tab.kind !== "reader") return LABELS[tab.kind];
    try {
      if (tab.loaded) return readerLabel(tab.frame.contentDocument.title);
    } catch {
      // Fall through to the stored label.
    }
    return tab.label;
  }

  /** Kind of the record a reader tab shows ("Note", "Protocol", …), read from its page. */
  function docKindOf(tab) {
    if (tab.kind !== "reader") return "";
    try {
      if (tab.loaded) {
        // Only a page titled "<doc> - Notebook Reader" is showing a record.
        const page = tab.frame.contentDocument;
        return READER_TITLE_SUFFIX.test(page.title) ? page.getElementById("doc")?.dataset.kind || "" : "";
      }
    } catch {
      // Fall through to the stored kind.
    }
    return tab.docKind || "";
  }

  /** A reader tab shows its record's file-type icon; other tabs keep their app icon. */
  function tabIcon(tab) {
    if (tab.kind !== "reader" || !tab.docKind) return el("img", { className: "icon", src: ICONS[tab.kind], alt: "" });
    return iconImage(root, { name: tab.label, kind: tab.docKind, type: "document" }, { className: "icon" });
  }

  /** Refreshes a tab's label, and the shell title and hash when it is active. */
  function sync(tab) {
    tab.label = labelOf(tab);
    const docKind = docKindOf(tab);
    let resized = tab.text.textContent !== tab.label;
    if (docKind !== (tab.docKind || "")) {
      tab.docKind = docKind;
      for (const key of ["icon", "rowIcon"]) {
        const icon = tabIcon(tab);
        tab[key].replaceWith(icon);
        tab[key] = icon;
      }
      resized = true;
    }
    tab.text.textContent = tab.label;
    tab.rowText.textContent = tab.label;
    tab.rowOpen.title = tab.label;
    tab.button.title = tab.label;
    tab.frame.title = tab.label;
    if (tab.close) {
      tab.close.setAttribute("aria-label", `Close ${tab.label}`);
      tab.rowClose.setAttribute("aria-label", `Close ${tab.label}`);
    }
    if (resized) layout();
    if (tab === active) {
      root.title = `${tab.label} · Notebook Desk`;
      const hash = hashFor(tab.kind, currentId(tab), currentUrl(tab));
      if (hash !== location.hash) history.replaceState(history.state, "", location.pathname + location.search + hash);
    }
    save();
  }

  function load(tab) {
    if (!tab.frame.getAttribute("src")) tab.frame.src = tab.url;
  }

  function onFrameLoad(tab) {
    if (!tab.frame.getAttribute("src")) return; // the initial about:blank
    tab.loaded = true;
    try {
      const win = tab.frame.contentWindow;
      const landed = routeFor(win.location.href, location.href);
      if (landed && landed.shell) {
        // A page navigated its tab to the shell itself: open that route as a tab instead.
        win.location.replace(tab.url);
        openRoute(landed);
        return;
      }
      const watch = () => sync(tab);
      new MutationObserver(watch).observe(win.document.head, { subtree: true, childList: true, characterData: true });
      win.addEventListener("hashchange", watch);
      win.addEventListener("popstate", () => {
        // Browser Back/Forward moved this page's history: show the page that moved.
        if (tab !== active) activate(tab, false);
      });
    } catch {
      // An error page (e.g. a navigation the shell's CSP blocked); nothing to observe.
    }
    sync(tab);
  }

  /** Adds a tab at `at` in the order (default: the end); `layout()` places it in the strip or the list. */
  function addTab(kind, url, { show = true, label = "", docKind = "", at = tabs.length } = {}) {
    serial += 1;
    const tabId = `desk-tab-${serial}`;
    const panelId = `desk-panel-${serial}`;
    const tab = { kind, url, label: label || LABELS[kind], docKind, loaded: false };
    tab.text = el("span", { className: "desk-tab-label", text: tab.label });
    tab.icon = tabIcon(tab);
    tab.button = el(
      "button",
      { type: "button", role: "tab", id: tabId, className: "desk-tab-button", "aria-selected": "false", "aria-controls": panelId, tabIndex: -1 },
      tab.icon,
      tab.text,
    );
    tab.item = el("div", { className: `desk-tab desk-tab-${kind}`, role: "presentation" }, tab.button);
    tab.rowIcon = tabIcon(tab);
    tab.rowText = el("span", { className: "desk-more-label", text: tab.label });
    tab.rowOpen = el("button", { type: "button", className: "desk-more-open", title: tab.label }, tab.rowIcon, tab.rowText);
    tab.row = el("li", { className: "desk-more-row" }, tab.rowOpen);
    if (kind === "reader") {
      tab.button.setAttribute("aria-keyshortcuts", "Delete Shift+ArrowLeft Shift+ArrowRight");
      tab.close = el("button", { type: "button", className: "desk-tab-close", tabIndex: -1, title: "Close tab (Delete)" });
      tab.close.addEventListener("click", () => closeTab(tab));
      tab.item.append(tab.close);
      tab.rowClose = el("button", { type: "button", className: "desk-more-close", title: "Close tab (Delete)" });
      tab.row.append(tab.rowClose);
    } else {
      tab.item.classList.add("desk-tab-pinned");
    }
    tab.frame = el("iframe", { className: "desk-frame", title: tab.label, "data-desk-frame": kind });
    tab.frame.addEventListener("load", () => onFrameLoad(tab));
    tab.panel = el("section", { className: "desk-panel", role: "tabpanel", id: panelId, "aria-labelledby": tabId, inert: true }, tab.frame);
    tab.button.addEventListener("click", () => choose(tab));
    tab.item.addEventListener("auxclick", (event) => {
      if (event.button === 1 && tab.close) {
        event.preventDefault();
        closeTab(tab);
      }
    });
    ui.tablist.append(tab.item);
    ui.panels.append(tab.panel);
    tabs.splice(at, 0, tab);
    if (show) load(tab);
    return tab;
  }

  function activate(tab, focus) {
    if (active !== tab) {
      if (active) {
        active.button.setAttribute("aria-selected", "false");
        active.button.tabIndex = -1;
        active.panel.inert = true;
      }
      active = tab;
      tab.button.setAttribute("aria-selected", "true");
      tab.button.tabIndex = 0;
      tab.panel.inert = false;
      load(tab);
    }
    tab.used = ++clock;
    reveal(tab);
    if (focus) tab.button.focus();
    sync(tab);
  }

  /**
   * Activates a tab the person picked by click, tap, Enter, Space or the list;
   * Explorer then hands focus to its file list. Arrowing along the strip
   * activates without picking, so focus stays there.
   */
  function choose(tab) {
    activate(tab, true);
    if (tab.kind === "explorer") tab.frame.contentDocument?.getElementById("ex-list")?.focus({ preventScroll: true });
  }

  function closeTab(tab) {
    if (drag?.tab === tab) endDrag();
    const index = tabs.indexOf(tab);
    tabs.splice(index, 1);
    if (index < shown) shown -= 1;
    tab.item.remove();
    tab.panel.remove();
    tab.row.remove();
    if (tab === active) {
      active = null;
      activate(tabs[Math.min(index, shown - 1)], true);
    } else {
      layout();
      save();
    }
  }

  // ---- overflow

  /** Runs `change` without the focus moves it makes closing the overflow list. */
  function settle(change) {
    const outer = settling;
    settling = true;
    try {
      change();
    } finally {
      settling = outer;
    }
  }

  /** Puts `nodes` in `parent` in order, removing the rest, and keeps focus on a moved node. */
  function reorder(parent, nodes) {
    settle(() => {
      const focused = root.activeElement;
      for (const child of [...parent.children]) if (!nodes.includes(child)) child.remove();
      nodes.forEach((node, i) => {
        if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null);
      });
      if (focused?.isConnected && root.activeElement !== focused) focused.focus({ preventScroll: true });
    });
  }

  /**
   * Stores each tab's natural width (up to its max-width) as --tab-natural;
   * desk.css floors a crowded tab at the smaller of that and --tab-min.
   */
  function measure() {
    const items = tabs.map((tab) => tab.item);
    const hidden = items.map((item) => item.hidden);
    ui.tablist.classList.add("desk-tabs-measure");
    for (const item of items) item.hidden = false;
    const widths = items.map((item) => item.getBoundingClientRect().width);
    items.forEach((item, i) => {
      item.hidden = hidden[i];
      item.style.setProperty("--tab-natural", `${widths[i]}px`);
    });
    ui.tablist.classList.remove("desk-tabs-measure");
  }

  /** Shows the first `count` tabs of `order` in the strip and the overflow button for the rest. */
  function arrange(order, count) {
    reorder(ui.tablist, order.map((tab) => tab.item));
    order.forEach((tab, i) => (tab.item.hidden = i >= count));
    const listed = order.length - count;
    ui.more.hidden = listed === 0;
    ui.moreCount.textContent = String(listed);
    ui.more.setAttribute("aria-label", moreLabel(listed));
    ui.more.title = moreLabel(listed);
    ui.tablist.classList.remove("desk-tabs-tight", "desk-tabs-tighter");
  }

  const overflows = () => ui.tablist.scrollWidth > ui.tablist.clientWidth;

  /** Splits the tabs between the strip and the list by measured width (see fitTabs). */
  function layout() {
    const held = drag?.held ? drag.tab : null;
    held?.item.style.removeProperty("--tab-drag"); // measure the strip at rest
    measure();
    const fitted = fitTabs(tabs, shown, {
      pinned: (tab) => !tab.close || tab === held,
      active,
      used: (tab) => tab.used || 0,
      fits: (order, count) => {
        arrange(order, count);
        return !overflows();
      },
    });
    tabs.splice(0, tabs.length, ...fitted.order);
    shown = fitted.shown;
    arrange(tabs, shown);
    // Pinned tabs and the active tab alone wider than the strip: the active
    // tab, then if need be every tab, may shrink below its floor.
    ui.tablist.classList.toggle("desk-tabs-tight", overflows());
    ui.tablist.classList.toggle("desk-tabs-tighter", overflows());
    const listed = tabs.slice(shown);
    reorder(ui.moreRows, listed.map((tab) => tab.row));
    if (!listed.length) hideMore(false);
    if (held) dragTo(drag.x);
  }

  /** Brings a listed tab to the end of the strip; the layout then makes room. */
  function reveal(tab) {
    const promoted = promote(tabs, shown, tab);
    tabs.splice(0, tabs.length, ...promoted.order);
    shown = promoted.shown;
    layout();
  }

  const listed = () => tabs.slice(shown);

  function moreOpen() {
    return !ui.moreList.hidden;
  }

  function showMore() {
    hideLauncher(false);
    ui.moreList.hidden = false;
    ui.more.setAttribute("aria-expanded", "true");
    listed()[0]?.rowOpen.focus();
  }

  function hideMore(returnFocus) {
    if (!moreOpen()) return;
    ui.moreList.hidden = true;
    ui.more.setAttribute("aria-expanded", "false");
    if (returnFocus) ui.more.focus();
  }

  /** Closes a listed tab, keeping the list open on the neighbouring row. */
  function closeListed(tab, onClose) {
    const at = listed().indexOf(tab);
    settle(() => closeTab(tab));
    const rest = listed();
    if (!rest.length) {
      hideMore(false);
      ui.add.focus();
      return;
    }
    const next = rest[Math.min(at, rest.length - 1)];
    (onClose ? next.rowClose || next.rowOpen : next.rowOpen).focus();
  }

  function onMoreClick(event) {
    const tab = listed().find((item) => item.row.contains(event.target));
    if (!tab || !event.target.closest("button")) return;
    if (tab.rowClose?.contains(event.target)) {
      closeListed(tab, true);
    } else {
      hideMore(false);
      choose(tab);
    }
  }

  function onMoreKey(event) {
    const rows = listed();
    const at = rows.findIndex((tab) => tab.row.contains(event.target));
    const moves = { ArrowUp: Math.max(at - 1, 0), ArrowDown: Math.min(at + 1, rows.length - 1), Home: 0, End: rows.length - 1 };
    if (event.key === "Escape") {
      event.preventDefault();
      hideMore(true);
    } else if (event.key in moves && at >= 0) {
      event.preventDefault();
      rows[moves[event.key]].rowOpen.focus();
    } else if (event.key === "Delete" && at >= 0 && rows[at].close) {
      event.preventDefault();
      closeListed(rows[at], event.target === rows[at].rowClose);
    }
  }

  function onMoreButtonKey(event) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (moreOpen()) listed()[0]?.rowOpen.focus();
      else showMore();
    } else if (event.key === "Escape" && moreOpen()) {
      event.preventDefault();
      hideMore(true);
    }
  }

  /**
   * Closes the list when focus leaves it and its button. Presses on them keep
   * focus where it is (see bind), so only keyboard moves and the shell's own
   * focus changes reach here; outside presses, a click into a tab's page
   * (window blur) and Escape close the list elsewhere.
   */
  function onMoreFocusOut(event) {
    const next = event.relatedTarget;
    if (settling || ui.moreList.contains(next) || next === ui.more) return;
    hideMore(false);
  }

  // ---- reorder

  /** Moves a closable strip tab to index `to` among the strip's closable tabs. Returns whether it moved. */
  function moveTab(tab, to) {
    const from = tabs.indexOf(tab);
    if (to === from || to >= shown || to < tabs.findIndex((item) => item.close)) return false;
    tabs.splice(to, 0, ...tabs.splice(from, 1));
    reorder(ui.tablist, tabs.map((item) => item.item));
    return true;
  }

  /** A primary press on a closable tab, away from its X, may become a drag; any other press forgets the last one. */
  function onPress(event) {
    if (drag?.held) return;
    const tab = event.button === 0 && event.isPrimary ? tabs.find((item) => item.close && item.item.contains(event.target)) : null;
    drag =
      tab && !tab.close.contains(event.target)
        ? { tab, pointerId: event.pointerId, startX: event.clientX, grab: event.clientX - tab.item.getBoundingClientRect().left, x: event.clientX, held: false }
        : null;
  }

  function onDragMove(event) {
    if (event.pointerId !== drag?.pointerId) return;
    drag.x = event.clientX;
    if (!drag.held) {
      // The press ended where the shell could not see it, such as over a tab's page.
      if (!(event.buttons & 1)) drag = null;
      if (!drag || Math.abs(drag.x - drag.startX) < DRAG_SLOP) return;
      // Captured by the strip, the pointer keeps reporting over the tab pages and while tabs move.
      ui.tablist.setPointerCapture(drag.pointerId);
      activate(drag.tab, true);
      drag.held = true;
      drag.tab.item.classList.add("desk-tab-dragging");
    }
    dragTo(drag.x);
  }

  /** Holds the dragged tab under the pointer at `x`, within the strip's closable tabs, passing neighbours on the way. */
  function dragTo(x) {
    const { tab, grab } = drag;
    tab.item.style.removeProperty("--tab-drag");
    const strip = tabs.slice(0, shown);
    const boxes = strip.map((item) => item.item.getBoundingClientRect());
    const from = strip.indexOf(tab);
    const first = strip.findIndex((item) => item.close);
    const left = Math.min(Math.max(x - grab, boxes[first].left), boxes[shown - 1].right - boxes[from].width);
    moveTab(tab, dropIndex(boxes, from, left, first));
    tab.item.style.setProperty("--tab-drag", `${left - tab.item.getBoundingClientRect().left}px`);
  }

  /** Drops the dragged tab where it is; a press that never became a drag is forgotten. */
  function endDrag() {
    const { tab, pointerId, held } = drag;
    drag = null;
    if (!held) return;
    tab.item.classList.remove("desk-tab-dragging");
    tab.item.style.removeProperty("--tab-drag");
    if (ui.tablist.hasPointerCapture(pointerId)) ui.tablist.releasePointerCapture(pointerId);
    layout(); // a held tab is kept in the strip; fit it like the others again
    save();
  }

  function onDragEnd(event) {
    // A touch is first captured by the element it pressed; only the strip's own loss ends the drag.
    if (event.pointerId !== drag?.pointerId || (event.type === "lostpointercapture" && event.target !== ui.tablist)) return;
    endDrag();
  }

  /** Reuse each pinned tab and any open reader already showing the requested record. */
  function openRoute(route, { source = null, background = false } = {}) {
    const explorer = tabs[0];
    if (route.kind === "explorer") {
      if (route.url && route.url !== currentUrl(explorer)) navigate(explorer, route.url, false);
      activate(explorer, false);
      return explorer;
    }
    if (route.kind === "figures") {
      const figures = tabs[1];
      if (route.url !== currentUrl(figures)) {
        figures.url = route.url;
        figures.loaded = false;
        figures.frame.src = route.url;
      }
      if (background) save();
      else activate(figures, false);
      return figures;
    }
    if (route.kind === "reader" && source?.kind === "reader" && !background) {
      navigate(source, route.url, true);
      return source;
    }
    let tab = tabs.find((t) => t.kind === "reader" && hashFor("reader", currentId(t), currentUrl(t)) === hashFor("reader", route.id, route.url));
    const reused = Boolean(tab);
    if (!tab) tab = addTab(route.kind, route.url, { at: shown });
    if (!background) activate(tab, false);
    else {
      layout();
      save();
    }
    // Opening the Protocols link again shows the list afresh, even in a tab left mid-search.
    if (reused && route.url === PROTOCOLS_PAGE) rerunReaderRoute(tab);
    return tab;
  }

  /** Has a loaded reader show its own route again; a tab still loading shows it anyway. */
  function rerunReaderRoute(tab) {
    if (!tab.loaded) return;
    try {
      tab.frame.contentWindow.notebookReader?.route();
    } catch {
      // An error page holds no reader.
    }
  }

  /** Navigates a loaded tab (Explorer, or the reader that asked) without reloading the shell. */
  function navigate(tab, url, replace) {
    const loc = tab.frame.contentWindow.location;
    if (replace) loc.replace(url);
    else loc.assign(url);
  }

  /** Entry point for embedded pages (see embed.js). Returns true when the shell handled `href`. */
  function open(href, { from = null, newTab = false } = {}) {
    const route = routeFor(href, location.href);
    if (!route) return false;
    const source = tabs.find((tab) => tab.frame.contentWindow === from);
    // Explorer's own links (folders, crumbs) stay with Explorer.
    if (source === tabs[0] && route.kind === "explorer" && !route.shell) return false;
    openRoute(route, { source, background: newTab });
    return true;
  }

  // ---- keyboard

  /**
   * Arrow keys, Home and End move across the strip; with Shift, the left and
   * right arrows move the focused tab itself. The list has its own keys.
   */
  function onTabKey(event) {
    const strip = tabs.slice(0, shown);
    const index = strip.findIndex((tab) => tab.button === event.target);
    if (index < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    const last = strip.length - 1;
    const moves = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last };
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (event.shiftKey && step) {
      event.preventDefault();
      const tab = strip[index];
      if (!tab.close || !moveTab(tab, index + step)) return;
      ui.status.textContent = movedLabel(tab.label, index + step + 1, shown);
      save();
    } else if (event.key in moves) {
      event.preventDefault();
      activate(strip[moves[event.key]], true);
    } else if (event.key === "Delete" && strip[index].close) {
      event.preventDefault();
      closeTab(strip[index]);
    }
  }

  // ---- launcher (new tab)

  function launcherOpen() {
    return !ui.launcher.hidden;
  }

  function showLauncher() {
    hideMore(false);
    ui.type.value = "";
    ui.folder.value = "";
    ui.launcher.hidden = false;
    ui.add.setAttribute("aria-expanded", "true");
    const button = ui.add.getBoundingClientRect();
    const width = ui.launcher.offsetWidth;
    ui.launcher.style.top = `${Math.round(button.bottom + 2)}px`;
    ui.launcher.style.left = `${Math.max(4, Math.min(Math.round(button.left), window.innerWidth - width - 4))}px`;
    ui.find.focus();
    ui.find.select();
    if (!library) loadLibrary();
    else renderResults();
  }

  function hideLauncher(returnFocus) {
    if (!launcherOpen()) return;
    ui.launcher.hidden = true;
    ui.add.setAttribute("aria-expanded", "false");
    if (returnFocus) ui.add.focus();
  }

  async function loadLibrary() {
    library = { pending: true, headers: [], featured: 0 };
    ui.findStatus.textContent = "Loading the notebook index…";
    ui.results.replaceChildren();
    try {
      const response = await fetchImpl(LIBRARY_URL, { headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error(`The desk server returned ${response.status}.`);
      library = libraryHeaders(await response.json());
      renderFilters();
      renderResults();
    } catch (error) {
      library = null;
      const retry = el("button", { type: "button", text: "Retry" });
      retry.addEventListener("click", loadLibrary);
      ui.findStatus.replaceChildren(`Could not load the notebook index. ${error.message} `, retry);
    }
  }

  function renderFilters() {
    const kinds = [...new Set(library.headers.map(header => header.kind).filter(Boolean))].sort();
    const folders = new Map();
    for (const header of library.headers) {
      for (let depth = 1; depth <= header.folders.length; depth++) {
        const path = header.folders.slice(0, depth);
        folders.set(JSON.stringify(path), path);
      }
    }
    const comparePaths = (a, b) => {
      for (let index = 0; index < Math.min(a.length, b.length); index++) {
        const order = a[index].localeCompare(b[index]);
        if (order) return order;
      }
      return a.length - b.length;
    };
    const fill = (select, entries, hidden) => {
      select.replaceChildren(el("option", { value: "", text: "All" }),
        ...entries.map(([value, text]) => el("option", { value, text })));
      select.parentElement.hidden = hidden;
    };
    fill(ui.type, kinds.map(kind => [kind, kind]), kinds.length < 2);
    const hideFolder = [...folders.keys()].every(value =>
      filterDocuments(library.headers, "", { folder: value }).total === library.headers.length);
    fill(ui.folder, [...folders].sort((a, b) => comparePaths(a[1], b[1]))
      .map(([value, path]) => [value, path.join(" / ")]), hideFolder);
  }

  function renderResults() {
    if (!library || library.pending) return;
    const term = ui.find.value;
    const searching = term.trim() || ui.type.value || ui.folder.value;
    const filtered = filterDocuments(library.headers, term, { kind: ui.type.value, folder: ui.folder.value });
    const found = searching ? filtered.matches : library.headers.slice(0, library.featured);
    ui.findStatus.textContent = searching
      ? `${filtered.total} ${filtered.total === 1 ? "match" : "matches"}${filtered.total > found.length ? `; showing first ${found.length}` : ""}`
      : "Library";
    ui.results.replaceChildren(
      ...found.map((header) => {
        const button = el(
          "button",
          { type: "button", className: "desk-result", "data-id": header.id },
          iconImage(root, { name: header.title, kind: header.kind, type: "document" }, { className: "icon" }),
          el("span", { className: "desk-result-title", text: header.title }),
          el("span", { className: "desk-result-meta", text: [header.kind, header.id].filter(Boolean).join(" · ") }),
        );
        const choose = (event) => {
          const background = event.button === 1 || event.metaKey || event.ctrlKey;
          const tab = openRoute(routeFor(docUrl(header.id), location.href), { background });
          if (background) return;
          hideLauncher(false);
          activate(tab, true);
        };
        button.addEventListener("click", choose);
        button.addEventListener("auxclick", (event) => event.button === 1 && choose(event));
        return el("li", {}, button);
      }),
    );
  }

  function onLauncherKey(event) {
    const buttons = [...ui.results.querySelectorAll("button")];
    const at = buttons.indexOf(event.target);
    if (event.key === "Escape") {
      event.preventDefault();
      hideLauncher(true);
    } else if (event.key === "Enter" && event.target === ui.find && buttons.length) {
      event.preventDefault();
      buttons[0].click();
    } else if (event.key === "ArrowDown" && (event.target === ui.find || at >= 0) && buttons.length) {
      event.preventDefault();
      buttons[Math.min(at + 1, buttons.length - 1)].focus();
    } else if (event.key === "ArrowUp" && at >= 0) {
      event.preventDefault();
      (at === 0 ? ui.find : buttons[at - 1]).focus();
    }
  }

  // ---- wiring

  function bind() {
    ui.tablist.addEventListener("keydown", onTabKey);
    ui.tablist.addEventListener("pointermove", onDragMove);
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) ui.tablist.addEventListener(type, onDragEnd);
    // A tab's icon is an image; the browser's own image drag would cancel the pointer.
    ui.tablist.addEventListener("dragstart", (event) => event.preventDefault());
    ui.add.addEventListener("click", () => (launcherOpen() ? hideLauncher(true) : showLauncher()));
    ui.launcherClose.addEventListener("click", () => hideLauncher(true));
    ui.launcher.addEventListener("keydown", onLauncherKey);
    ui.find.addEventListener("input", renderResults);
    ui.type.addEventListener("change", renderResults);
    ui.folder.addEventListener("change", renderResults);
    ui.newReader.addEventListener("click", () => {
      hideLauncher(false);
      activate(addTab("reader", PAGES.reader), true);
    });
    ui.more.addEventListener("click", () => (moreOpen() ? hideMore(true) : showMore()));
    ui.more.addEventListener("keydown", onMoreButtonKey);
    ui.moreList.addEventListener("click", onMoreClick);
    ui.moreList.addEventListener("keydown", onMoreKey);
    for (const node of [ui.more, ui.moreList]) {
      node.addEventListener("focusout", onMoreFocusOut);
      // A press on the list or its button leaves focus alone: WebKit's mousedown
      // would blur the focused row and focus nothing. Clicks move focus instead.
      node.addEventListener("mousedown", (event) => event.preventDefault());
    }
    root.addEventListener("pointerdown", (event) => {
      onPress(event);
      if (launcherOpen() && !ui.launcher.contains(event.target) && !ui.add.contains(event.target)) hideLauncher(false);
      if (moreOpen() && !ui.moreList.contains(event.target) && !ui.more.contains(event.target)) hideMore(false);
    });
    // Focus moving into a tab's frame blurs the shell window.
    window.addEventListener("blur", () => {
      hideLauncher(false);
      hideMore(false);
    });
    window.addEventListener("hashchange", () => openRoute(routeFor(location.href, location.href)));
    window.addEventListener("pagehide", save);
  }

  function start() {
    bind();
    let stored = null;
    try {
      stored = storage.getItem(STORAGE_KEY);
    } catch {
      // Storage may be disabled; start with the default tabs.
    }
    for (const saved of restoreTabs(stored, location.href)) addTab(saved.kind, saved.url, { show: false, label: saved.label, docKind: saved.docKind });
    // The saved order's longest prefix that fits becomes the strip.
    shown = tabs.filter((tab) => !tab.close).length;
    layout();
    // Explorer always loads, so its startup focus never lands after a later tab switch.
    load(tabs[0]);
    openRoute(routeFor(location.href, location.href));
    new ResizeObserver(layout).observe(ui.tablist.parentElement);
    root.fonts?.ready.then(layout);
  }

  return { start, open, tabs, openRoute };
}

// A shell page loaded inside a desk tab (a page navigated there) stays inert;
// the outer shell turns it into a tab (see onFrameLoad).
if (typeof document !== "undefined" && document.getElementById("desk-tabs") && !window.frameElement?.hasAttribute("data-desk-frame")) {
  const desk = createDesk();
  window.deskShell = { open: desk.open };
  globalThis.notebookDesk = desk;
  desk.start();
}
