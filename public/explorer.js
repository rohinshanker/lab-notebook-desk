// Explorer: a read-only folder view over a saved project and its local files.
// Paths are opaque strings issued by /api/files; the page never builds them.
// The project name comes from /api/files at runtime.
import { formatSize, iconImage, safeDownload, fileIcon } from "./file-types.js";

(() => {
  const PREVIEW_DELAY_MS = 120;
  const READER_KINDS = ["Note", "Protocol"];
  const NARROW = window.matchMedia("(max-width: 760px)");
  const $ = (id) => document.getElementById(id);
  const els = {
    list: $("ex-list"), crumbs: $("ex-crumbs"), preview: $("ex-preview"),
    message: $("ex-message"), status: $("ex-status"), back: $("ex-back"),
    forward: $("ex-forward"), up: $("ex-up"), refresh: $("ex-refresh"),
    types: $("ex-types"), title: $("ex-title-text"),
  };
  const state = { listing: null, entries: [], active: -1, item: "" };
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

  function maxIndex() {
    return Number(sessionStorage.getItem("ex-max-index") || 0);
  }

  function pushPath(path) {
    const idx = historyIndex() + 1;
    history.pushState({ idx }, "", urlFor(path, ""));
    sessionStorage.setItem("ex-max-index", String(idx));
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

  function updateNavButtons() {
    els.back.disabled = historyIndex() <= 0;
    els.forward.disabled = historyIndex() >= maxIndex();
    els.up.disabled = !state.listing || state.listing.parent === null;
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
    return count + (count === 1 ? " document" : " documents");
  }

  function shortDate(iso) {
    return typeof iso === "string" ? iso.slice(0, 10) : "";
  }

  function longDate(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? (iso || "Unknown") : date.toLocaleString();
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

  function entryRow(entry, index) {
    const li = node("li", "ex-entry ex-entry-" + entry.type);
    li.id = "ex-entry-" + index;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", "false");
    const name = node("span", "ex-entry-name");
    name.append(iconImage(document, iconItem(entry), { size: 16, className: "ex-icon" }));
    name.append(node("span", "ex-entry-label", entry.type === "folder" ? entry.name : entry.label));
    li.append(name);
    const type = typeText(entry);
    const updated = shortDate(entry.updated);
    const said = entry.type === "folder" ? [entry.name, "folder"] : [entry.label, type];
    if (entry.type === "folder" && hasCount(entry)) {
      const count = countText(entry.count);
      name.append(node("span", "ex-entry-count", count));
      said.push(count);
    }
    if (updated) said.push("updated " + updated);
    li.append(node("span", "ex-entry-kind", type));
    li.append(node("span", "ex-entry-updated ex-col-updated", updated));
    li.setAttribute("aria-label", said.join(", "));
    if (entry.type !== "folder") li.title = entry.name + " · " + entry.id;
    li.addEventListener("click", () => {
      if (entry.type === "folder") openFolder(entry.path);
      else select(index, true);
      els.list.focus({ preventScroll: true });
      if (entry.type === "document" && NARROW.matches) els.preview.scrollIntoView({ block: "start" });
    });
    return li;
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
    els.list.replaceChildren(...listing.entries.map(entryRow));
    const folders = listing.folders + (listing.folders === 1 ? " folder" : " folders");
    const scope = project ? " in " + project : "";
    setStatus(folders + ", " + countText(listing.documents) + " · " + listing.total + " saved records" + scope);
    if (!listing.entries.length) showMessage("This folder is empty.", false);
    state.active = -1;
    const wanted = listing.entries.findIndex((entry) => entry.path === item);
    if (wanted >= 0) {
      select(wanted, true);
    } else {
      if (item) replaceItem("");
      clearPreview();
      if (listing.entries.length) select(0, true);
    }
    updateNavButtons();
  }

  function renderListingError(error) {
    state.listing = null;
    state.entries = [];
    els.list.replaceChildren();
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
    const actions = node("p", "ex-actions");
    actions.append(open);
    els.preview.replaceChildren(previewHeading(entry.name, entry), facts, actions);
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
      if (!download) parts.push(node("p", "ex-hint", "Local files have no preview here."));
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

  function select(index, showPreview) {
    if (index < 0 || index >= state.entries.length) return;
    const rows = els.list.children;
    if (state.active >= 0 && rows[state.active]) rows[state.active].setAttribute("aria-selected", "false");
    state.active = index;
    const row = rows[index];
    row.setAttribute("aria-selected", "true");
    els.list.setAttribute("aria-activedescendant", row.id);
    row.scrollIntoView({ block: "nearest" });
    if (!showPreview) return;
    const entry = state.entries[index];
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

  function openFolder(path) {
    pushPath(path);
    load(path, "", false);
  }

  function openActive() {
    const entry = state.entries[state.active];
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
    const count = state.entries.length;
    const start = typed.length === 1 ? state.active + 1 : state.active;
    for (let step = 0; step < count; step += 1) {
      const index = (Math.max(start, 0) + step) % count;
      const entry = state.entries[index];
      const label = (entry.type === "folder" ? entry.name : entry.label).toLowerCase();
      if (label.startsWith(typed)) {
        select(index, true);
        return;
      }
    }
  }

  function onListKey(event) {
    const last = state.entries.length - 1;
    const page = Math.max(1, Math.floor(els.list.clientHeight / 28) - 1);
    const moves = {
      ArrowDown: state.active + 1, ArrowUp: state.active - 1, Home: 0, End: last,
      PageDown: Math.min(last, state.active + page), PageUp: Math.max(0, state.active - page),
    };
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key in moves) {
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
      sessionStorage.setItem("ex-max-index", "0");
    }
    els.back.addEventListener("click", () => history.back());
    els.forward.addEventListener("click", () => history.forward());
    els.up.addEventListener("click", goUp);
    els.refresh.addEventListener("click", refresh);
    els.list.addEventListener("keydown", onListKey);
    els.list.addEventListener("dblclick", (event) => {
      const row = event.target instanceof Element ? event.target.closest("[role=option]") : null;
      if (row && row.id === "ex-entry-" + state.active && state.entries[state.active].type === "document") openActive();
    });
    document.addEventListener("keydown", onGlobalKey);
    window.addEventListener("popstate", () => {
      const current = readLocation();
      load(current.path, current.item, false);
    });
    const initial = readLocation();
    load(initial.path, initial.item, false);
    els.list.focus({ preventScroll: true });
  }

  start();
})();
