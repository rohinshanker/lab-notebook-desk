// Notebook Desk frame bridge. A page loaded inside a desk tab (index.html)
// hands its desk links to the tab shell; the same page opened on its own is
// untouched. Load synchronously in <head> so the embedded class applies before
// the first paint.
//
// Contract: the shell marks its iframes with data-desk-frame and exposes
// window.deskShell.open(href, {from, newTab}) -> boolean (true = handled).
"use strict";

(() => {
  // frameElement is null unless a same-origin page framed this one.
  const shell = window.frameElement?.hasAttribute("data-desk-frame") ? window.parent.deskShell : null;
  if (!shell) return;
  document.documentElement.classList.add("desk-embedded");

  /** Opens a desk URL through the shell; returns false when the shell declines it. */
  const open = (href, newTab = false) => shell.open(href, { from: window, newTab });
  window.deskEmbed = { open };

  function route(event) {
    if (event.button > 1) return;
    const link = event.target.closest("a[href]");
    if (!link || (link.target && link.target !== "_self")) return;
    const newTab = event.button === 1 || event.metaKey || event.ctrlKey || event.shiftKey;
    if (open(link.href, newTab)) event.preventDefault();
  }

  document.addEventListener("click", route, true);
  document.addEventListener("auxclick", route, true);
})();
