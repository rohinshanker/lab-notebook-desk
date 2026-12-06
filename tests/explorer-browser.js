// Explorer checks, run through browser_smoke.py against the real desk. The
// workspace holds the record "Supply inventory" and the files
// Analysis/notebook.ipynb and plate.csv; the empty, dated and image folders are mocked listings.
// `part` selects one group of checks per run-code call, each within its time limit:
// "navigation", "tree", "links" or "focus".
async (driver, base, part) => {
  const fail = message => { throw Error(message); };
  const errors = [];
  const context = await driver.context().browser().newContext({viewport: {width: 1280, height: 800}});
  context.on("page", page => {
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => message.type() === "error" && errors.push(message.text()));
  });
  // window.stop() below cancels a File types load on purpose.
  context.on("requestfailed", request => !/\/file-types\.html/.test(request.url()) && errors.push("requestfailed " + request.url()));
  await context.route("**/api/files?path=%21files%2FEmpty", route => route.fulfill({json: {
    project: "Demo workspace", name: "Empty", path: "!files/Empty", parent: "!files",
    crumbs: [{name: "Demo workspace", path: ""}, {name: "Workspace files", path: "!files"}, {name: "Empty", path: "!files/Empty"}],
    entries: [], folders: 0, documents: 0,
  }}));
  const page = await context.newPage();
  // Listed and its row icons loaded, so leaving the page cancels nothing still in flight.
  const listed = async () => {
    await page.locator("#ex-list[aria-busy=false]").waitFor();
    await page.waitForFunction(() => [...document.images].every(image => image.complete));
  };
  const typesShown = async target => {
    await target.locator("#ft-types tr").first().waitFor();
    await target.waitForFunction(() => [...document.images].every(image => image.complete));
  };
  const arrival = () => page.evaluate(() => navigation.activation.navigationType);
  const stamp = () => page.evaluate(() => navigation.currentEntry.getState()?.explorerReturn ?? null);
  const back = async () => {
    await page.getByRole("link", {name: "Back to Explorer"}).click();
    await page.waitForURL(/\/explorer\.html/);
    await listed();
  };
  try {
    if (!["navigation", "tree", "links", "focus"].includes(part)) fail("Unknown Explorer check part: " + part);
    if (part === "navigation") {
      // Part A: "Back to Explorer" traverses only after Explorer opened File types in this frame, or after the same address replaced that opening while pending.
      // Explorer stamps only when its frame's navigate event comes from the link itself.
      await page.goto(base + "/explorer.html");
      await listed();
      // A double-click steps in once: the second click reaches the old row while the listing is held.
      let releaseFiles;
      const held = new Promise(resolve => (releaseFiles = resolve));
      const hold = async route => { await held; await route.continue(); };
      await page.route("**/api/files?path=%21files", hold);
      const stepLength = await page.evaluate(() => history.length);
      await page.locator('#ex-list [aria-label^="Workspace files,"]').dblclick();
      await page.waitForURL(/path=%21files$/);
      releaseFiles();
      await listed();
      await page.unroute("**/api/files?path=%21files", hold);
      if (await page.evaluate(() => history.length) !== stepLength + 1) fail("A double-click on a folder stepped in twice");
      const typesHref = await page.locator("#ex-types").getAttribute("href");
      await page.locator("#ex-types").click();
      await typesShown(page);
      const length = await page.evaluate(() => history.length);
      await back();
      if (await arrival() !== "traverse") fail("A real return did not traverse");
      if (await page.evaluate(() => history.length) !== length) fail("A real return added a history entry");
      if (await page.locator("#ex-back").isDisabled()) fail("A real return lost Explorer's Back state");
      if (await stamp() !== null) fail("Explorer kept its stamp after returning");

      await page.locator("#ex-types").focus();
      await page.keyboard.press("Enter");
      await typesShown(page);
      await back();
      if (await arrival() !== "traverse") fail("Enter on the link did not return like a click");

      const [tab] = await Promise.all([context.waitForEvent("page"), page.locator("#ex-types").click({modifiers: ["ControlOrMeta"]})]);
      await typesShown(tab);
      await tab.close();
      if (await stamp() !== null) fail("A Cmd or Ctrl click stamped Explorer");
      const [middle] = await Promise.all([context.waitForEvent("page"), page.locator("#ex-types").click({button: "middle"})]);
      await typesShown(middle);
      await middle.close();
      if (await stamp() !== null) fail("A middle click stamped Explorer");
      await page.goto(base + typesHref);
      await typesShown(page);
      await back();
      if (await arrival() !== "push") fail("An address typed after a Cmd or Ctrl click traversed");

      // A script that cancels the click and navigates itself: the link did not start it.
      await page.locator("#ex-types").evaluate(link => link.addEventListener("click", event => {
        event.preventDefault();
        location.assign(link.href);
      }, {once: true}));
      await page.locator("#ex-types").click();
      await typesShown(page);
      await back();
      if (await arrival() !== "push") fail("A click handled by script stamped Explorer");

      await page.evaluate(() => { document.getElementById("ex-types").click(); window.stop(); });
      await page.waitForTimeout(300);
      if (new URL(page.url()).pathname !== "/explorer.html" || await stamp() !== null) fail("An aborted File types click left a stamp");

      await page.goto(base + "/explorer.html?path=%21files%2FEmpty");
      await listed();
      if (await page.locator("#ex-list li").count()) fail("The mocked folder is not empty");
      await page.locator("#ex-types").click();
      await typesShown(page);
      const emptyTypes = page.url();
      await page.getByRole("link", {name: "Back to Explorer"}).click();
      await page.waitForURL(/\/explorer\.html/);
      await listed();
      if (await arrival() !== "traverse" || await stamp() !== null) fail("Returning to an empty folder kept the stamp");
      await page.goto(emptyTypes);
      await typesShown(page);
      await page.getByRole("link", {name: "Back to Explorer"}).click();
      await page.waitForURL(/\/explorer\.html/);
      if (await arrival() !== "push") fail("An address typed after returning to an empty folder traversed");

      const bare = await context.newPage();
      await bare.addInitScript(() => Object.defineProperty(window, "navigation", {value: undefined, configurable: true}));
      await bare.goto(base + "/explorer.html?path=%21files");
      await bare.locator("#ex-list[aria-busy=false]").waitFor();
      const bareLength = await bare.evaluate(() => history.length);
      await bare.locator("#ex-types").click();
      await typesShown(bare);
      await bare.getByRole("link", {name: "Back to Explorer"}).click();
      await bare.waitForURL(/\/explorer\.html/);
      if (await bare.evaluate(() => history.length) !== bareLength + 2) fail("Without the Navigation API the links did not navigate normally");
      await bare.close();

      const desk = await context.newPage();
      await desk.goto(base + "/");
      const ex = desk.frameLocator('iframe[data-desk-frame="explorer"]');
      await ex.locator("#ex-list[aria-busy=false] li").first().waitFor();
      // File types and its return stay inside Explorer's frame; the desk never navigates.
      const deskUrl = desk.url();
      let deskNavigations = 0;
      desk.on("framenavigated", frame => frame === desk.mainFrame() && (deskNavigations += 1));
      await ex.locator("#ex-types").click();
      await ex.locator("#ft-types tr").first().waitFor();
      await typesShown(desk.frames().find(frame => new URL(frame.url()).pathname === "/file-types.html"));
      await ex.getByRole("link", {name: "Back to Explorer"}).click();
      await ex.locator("#ex-list[aria-busy=false] li").first().waitFor();
      const inner = desk.frames().find(frame => new URL(frame.url()).pathname === "/explorer.html");
      if (await inner.evaluate(() => navigation.activation.navigationType) !== "traverse") fail("File types in the desk did not return through history");
      if (desk.url() !== deskUrl || deskNavigations) fail("File types in the desk navigated the top window");
      await ex.locator('#ex-list [aria-label^="Workspace files,"] .ex-caret').click();
      await ex.locator('#ex-list [aria-label^="plate.csv,"]').click();
      await ex.locator("#ex-preview h2", {hasText: "plate.csv"}).waitFor();
      if (JSON.stringify(await desk.locator("[role=tab]").allInnerTexts()) !== JSON.stringify(["Explorer", "Figure Creator"]) && !(await desk.locator("[role=tab][aria-selected=true]").innerText()).includes("Explorer"))
        fail("Expanding in the desk left the Explorer tab");
      await desk.close();
    }
    if (part === "tree") {
      // Part B: carets expand folders in place, standalone and in the desk, wide and on a phone.
      for (const [width, height, touch] of [[1280, 800, false], [375, 812, true]]) {
        const view = await driver.context().browser().newContext({viewport: {width, height}, hasTouch: touch, isMobile: touch});
        const tab = await view.newPage();
        tab.on("pageerror", error => errors.push(error.message));
        tab.on("console", message => message.type() === "error" && errors.push(message.text()));
        try {
          const where = ` at ${width}x${height}`;
          const row = name => tab.locator(`#ex-list [role=treeitem][aria-label^="${name},"]`);
          const selected = () => tab.locator("#ex-list [aria-selected=true] .ex-entry-label").innerText();
          const chrome = () => tab.evaluate(() => [location.href, document.title, document.getElementById("ex-crumbs").innerText, document.getElementById("ex-status").innerText]);
          await tab.goto(base + "/explorer.html");
          await tab.locator("#ex-list[aria-busy=false] li").first().waitFor();
          if (await tab.locator("#ex-list").getAttribute("role") !== "tree") fail("Explorer's list is not a tree" + where);
          const before = await chrome();
          await row("Workspace files").locator(".ex-caret").click();
          await row("plate.csv").waitFor();
          if (JSON.stringify(await chrome()) !== JSON.stringify(before)) fail("Expanding changed the address, title, crumbs or status" + where);
          await row("Analysis").locator(".ex-caret").click();
          await row("notebook.ipynb").click();
          await tab.locator("#ex-preview h2", {hasText: "notebook.ipynb"}).waitFor();
          if (await row("notebook.ipynb").getAttribute("aria-level") !== "3") fail("Nested rows lack their level" + where);
          if (!(new URL(tab.url()).searchParams.get("item") || "").endsWith("notebook.ipynb")) fail("A nested selection did not reach the address" + where);
          await tab.reload();
          await tab.locator("#ex-preview h2", {hasText: "notebook.ipynb"}).waitFor();
          if (await selected() !== "notebook.ipynb") fail("Reload lost the nested selection" + where);
          await tab.locator("#ex-list").focus();
          for (const [key, expect] of [["ArrowLeft", "Analysis"], ["ArrowLeft", "Analysis"], ["ArrowLeft", "Workspace files"], ["ArrowRight", "Analysis"]]) {
            await tab.keyboard.press(key);
            if (await selected() !== expect) fail(`${key} selected ${await selected()}, not ${expect}${where}`);
          }
          if (await row("Analysis").getAttribute("aria-expanded") !== "false") fail("ArrowLeft did not collapse" + where);
          await tab.keyboard.press("ArrowDown");
          await tab.locator("#ex-preview h2", {hasText: "plate.csv"}).waitFor();
          await row("Workspace files").locator(".ex-caret").click();
          await tab.locator("#ex-preview h2", {hasText: "Workspace files"}).waitFor();
          if (await selected() !== "Workspace files") fail("Collapsing did not move the selection to the folder" + where);
          await row("Workspace files").locator(".ex-caret").click();
          await row("notebook.ipynb").or(row("plate.csv")).first().waitFor();
          const fit = await tab.evaluate(() => {
            const rows = [...document.querySelectorAll("#ex-list [role=treeitem]")];
            const caret = rows.map(r => r.querySelector(".ex-caret").getBoundingClientRect());
            return {
              overflow: document.documentElement.scrollWidth - innerWidth,
              short: Math.max(...rows.map((r, i) => r.getBoundingClientRect().height - caret[i].height)),
              narrowest: Math.min(...caret.map(c => Math.min(c.width, c.height))),
            };
          });
          if (fit.overflow > 0 || fit.short > 0.5 || (touch && fit.narrowest < 32)) fail("Tree layout" + where + JSON.stringify(fit));
        } finally {
          await view.close();
        }
      }
      // Workspace file previews: the workspace's own plate.csv and notebook.ipynb, a mocked
      // image folder, and an older server that sends no preview data.
      const view = await driver.context().browser().newContext({viewport: {width: 1280, height: 800}});
      const tab = await view.newPage();
      tab.on("pageerror", error => errors.push(error.message));
      tab.on("console", message => message.type() === "error" && errors.push(message.text()));
      try {
        const show = async item => {
          await tab.goto(base + "/explorer.html?item=" + encodeURIComponent(item));
          await tab.locator("#ex-preview a[download]").waitFor();
        };
        const parts = () => tab.locator("#ex-preview > *").evaluateAll(all => all.map(part => part.className));
        await show("!files/plate.csv");
        const table = await tab.locator(".ex-table").evaluate(t => [[...t.tHead.rows[0].cells].map(c => c.scope + ":" + c.textContent), t.tBodies[0].rows.length]);
        if (JSON.stringify(table) !== JSON.stringify([["col:well", "col:od"], 0])) fail("CSV preview: " + JSON.stringify(table));
        await show("!files/Analysis/notebook.ipynb");
        if (await tab.locator("#ex-preview > .ex-hint").innerText() !== "This file could not be read as a notebook.") fail("A notebook without cells did not say so");
        const shot = {type: "document", kind: "File", name: "shot.png", label: "shot.png", id: "shot.png", path: "!files/Shots/shot.png",
          folder: "!files/Shots", location: "Demo workspace / Workspace files / Shots", updated: "", saved: "", size: 68, url: ""};
        await tab.route("**/api/files?path=%21files%2FShots", route => route.fulfill({json: {
          project: "Demo workspace", name: "Shots", path: "!files/Shots", parent: "!files",
          crumbs: [{name: "Demo workspace", path: ""}, {name: "Workspace files", path: "!files"}, {name: "Shots", path: "!files/Shots"}],
          entries: [shot], folders: 0, documents: 1,
        }}));
        await tab.route("**/api/preview?path=%21files%2FShots%2Fshot.png", route => route.fulfill({json: {...shot, reader: "", excerpt: [], truncated: false,
          download: "/api/download?path=%21files%2FShots%2Fshot.png", preview: {kind: "image", src: "/api/image?path=%21files%2FShots%2Fshot.png"}}}));
        await tab.route("**/api/image?path=%21files%2FShots%2Fshot.png", route => route.fulfill({contentType: "image/png",
          body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64")}));
        await tab.goto(base + "/explorer.html?path=%21files%2FShots&item=%21files%2FShots%2Fshot.png");
        await tab.waitForFunction(() => document.querySelector(".ex-image")?.complete);
        const image = await tab.locator(".ex-image").evaluate(img => [img.alt, img.naturalWidth]);
        if (JSON.stringify(image) !== JSON.stringify(["shot.png", 1])) fail("Image preview: " + image);
        await tab.route("**/api/preview?path=%21files%2Fplate.csv", async route => {
          const {preview, ...rest} = await (await route.fetch()).json();
          await route.fulfill({json: rest});
        });
        await show("!files/plate.csv");
        if (JSON.stringify(await parts()) !== JSON.stringify(["ex-preview-heading", "ex-facts", "ex-actions"])) fail("An older server's pane changed: " + await parts());
      } finally {
        await view.close();
      }
    }
    if (part === "links") {
      // Cold address items (fresh context, no remembered expansions) and blocked site data.
      const cold = async (address, check, {init, setup, allow, timezoneId} = {}) => {
        const view = await driver.context().browser().newContext({viewport: {width: 1280, height: 800}, timezoneId});
        const tab = await view.newPage();
        tab.on("pageerror", error => errors.push(error.message));
        tab.on("console", message => message.type() === "error" && !(allow && allow.test(message.text())) && errors.push(message.text()));
        if (init) await tab.addInitScript(init);
        if (setup) await setup(tab);
        try {
          await tab.goto(base + address);
          await tab.locator("#ex-list[aria-busy=false] li").first().waitFor();
          await check(tab);
        } finally {
          await view.close();
        }
      };
      const shows = (name, where) => async tab => {
        await tab.locator("#ex-preview h2", {hasText: name}).waitFor();
        if (await tab.locator("#ex-list [aria-selected=true] .ex-entry-label").innerText() !== name) fail(`${where}: ${name} not selected`);
      };
      for (const [where, address, name] of [
        ["one level deep", "/explorer.html?item=%21files%2Fplate.csv", "plate.csv"],
        ["two levels deep", "/explorer.html?item=%21files%2FAnalysis%2Fnotebook.ipynb", "notebook.ipynb"],
        ["direct child", "/explorer.html?path=%21files&item=%21files%2Fplate.csv", "plate.csv"],
      ]) await cold(address, shows(name, where));
      for (const [where, address] of [
        ["missing ancestor", "/explorer.html?item=%21files%2FGone%2Fplate.csv"],
        ["missing item", "/explorer.html?item=%21files%2FAnalysis%2Fgone.ipynb"],
      ]) await cold(address, async tab => {
        await tab.waitForFunction(() => !new URL(location.href).searchParams.has("item"));
        if (await tab.locator("#ex-status").innerText() !== "The linked item was not found in Demo workspace.") fail(`${where}: no status`);
        if (await tab.locator('#ex-list [aria-expanded="true"]').count()) fail(`${where}: left folders open`);
      });
      for (const [where, address] of [
        ["outside the current folder", "/explorer.html?path=%21files%2FAnalysis&item=%21files%2Fplate.csv"],
        ["malformed", "/explorer.html?path=%21files%2FAnalysis&item=%21files%2F%2Fnotebook.ipynb"],
      ]) await cold(address, async tab => {
        // The fallback selects Analysis's first row, a document, which then becomes the address item.
        await tab.locator("#ex-status", {hasText: "The linked item was not found in Analysis."}).waitFor();
        if (new URL(tab.url()).searchParams.get("item") !== "!files/Analysis/notebook.ipynb") fail(`${where}: the fallback selection is not in the address`);
      });
      // Refresh while a missing item's folder loads: the link's folders still close.
      const workspaceFiles = "**/api/files?path=%21files";
      let releaseShelf;
      const shelfHeld = new Promise(resolve => (releaseShelf = resolve));
      let shelfCalls = 0;
      await cold("/explorer.html?item=%21files%2FAnalysis%2Fgone.ipynb", async tab => {
        await tab.locator('#ex-list [aria-label^="Workspace files,"][aria-busy=true]').waitFor();
        await tab.locator("#ex-refresh").click();
        await tab.waitForFunction(() => document.getElementById("ex-status").textContent !== "Refreshing…");
        for (let i = 0; i < 100 && shelfCalls < 2; i++) await tab.waitForTimeout(20);
        releaseShelf();
        await tab.waitForFunction(() => !new URL(location.href).searchParams.has("item"));
        if (await tab.locator('#ex-list [aria-expanded="true"]').count()) fail("Refresh: the link's folders stayed open");
        const kept = await tab.evaluate(() => Object.keys(sessionStorage).filter(key => key.endsWith("ex-expanded")).map(key => sessionStorage.getItem(key)));
        if (JSON.stringify(kept) !== '["{}"]') fail("Refresh: the link's folders stayed remembered " + kept);
      }, {setup: tab => tab.route(workspaceFiles, async route => { shelfCalls += 1; await shelfHeld; await route.continue().catch(() => {}); })});
      // A failed folder on the way, retried: the status line recovers.
      let shelfTries = 0;
      await cold("/explorer.html?item=%21files%2FAnalysis%2Fnotebook.ipynb", async tab => {
        await tab.locator(".ex-tree-error").waitFor();
        if (await tab.locator("#ex-status").innerText() !== "Could not open the folder holding the linked item.") fail("Retry: no failure status");
        await tab.locator('#ex-list [aria-label^="Workspace files,"] .ex-caret').click();
        await tab.locator('#ex-list [aria-label^="Workspace files,"] .ex-caret').click();
        await tab.locator('#ex-list [aria-label^="notebook.ipynb,"]').click();
        await tab.locator("#ex-preview h2", {hasText: "notebook.ipynb"}).waitFor();
        if (/^Could not open/.test(await tab.locator("#ex-status").innerText())) fail("Retry: the failure status outlived the failure");
      }, {
        allow: /status of 500/,
        setup: tab => tab.route(workspaceFiles, route => (shelfTries += 1) === 1 ? route.fulfill({status: 500, json: {error: "Disk unavailable."}}) : route.continue()),
      });
      await cold("/explorer.html", async tab => {
        const buttons = () => tab.evaluate(() => ["ex-back", "ex-forward"].map(id => document.getElementById(id).disabled));
        await tab.locator('#ex-list [aria-label^="Workspace files,"]').click();
        await tab.locator(".ex-crumb-current", {hasText: "Workspace files"}).waitFor();
        await tab.locator('#ex-list [aria-label^="Analysis,"] .ex-caret').click();
        await tab.locator('#ex-list [aria-label^="notebook.ipynb,"]').click();
        await tab.locator("#ex-preview h2", {hasText: "notebook.ipynb"}).waitFor();
        if (JSON.stringify(await buttons()) !== "[false,true]") fail("Blocked storage: Back/Forward after stepping in");
        await tab.locator("#ex-back").click();
        await tab.locator(".ex-crumb-current", {hasText: "Demo workspace"}).waitFor();
        if (JSON.stringify(await buttons()) !== "[true,true]") fail("Blocked storage: Forward offered without a record");
      }, {init: () => {
        const deny = () => { throw new DOMException("The operation is insecure.", "SecurityError"); };
        for (const name of ["getItem", "setItem"]) {
          const original = Storage.prototype[name];
          Storage.prototype[name] = function (...args) { return this === window.sessionStorage ? deny() : original.apply(this, args); };
        }
      }});
      // Dates are the viewer's own: a file changed at 09:30 UTC dates from the evening before in Honolulu.
      const dated = {type: "document", kind: "File", name: "log.txt", label: "log.txt", id: "log.txt", path: "!files/Dated/log.txt",
        folder: "!files/Dated", location: "Demo workspace / Workspace files / Dated", updated: "2026-11-21T09:30:00+00:00", saved: "", size: 3, url: ""};
      for (const [timezoneId, day, time] of [["Pacific/Honolulu", "2026-11-20", "2026-11-20 23:30"], ["Asia/Tokyo", "2026-11-21", "2026-11-21 18:30"]]) {
        await cold("/explorer.html?path=%21files%2FDated&item=%21files%2FDated%2Flog.txt", async tab => {
          await tab.locator("#ex-preview dt", {hasText: "Modified"}).waitFor();
          const shown = [await tab.locator("#ex-preview dt:has-text('Modified') + dd").innerText(),
            await tab.locator("#ex-list [aria-selected=true] .ex-entry-updated").innerText(),
            await tab.locator("#ex-list [aria-selected=true]").getAttribute("aria-label")];
          if (JSON.stringify(shown) !== JSON.stringify([time, day, "log.txt, Plain text, updated " + day])) fail(`Dates in ${timezoneId}: ${shown}`);
        }, {timezoneId, setup: async tab => {
          await tab.route("**/api/files?path=%21files%2FDated", route => route.fulfill({json: {
            project: "Demo workspace", name: "Dated", path: "!files/Dated", parent: "!files",
            crumbs: [{name: "Demo workspace", path: ""}, {name: "Workspace files", path: "!files"}, {name: "Dated", path: "!files/Dated"}],
            entries: [dated], folders: 0, documents: 1,
          }}));
          await tab.route("**/api/preview?path=%21files%2FDated%2Flog.txt", route => route.fulfill({json: {
            ...dated, reader: "", excerpt: [], truncated: false, download: "/api/download?path=%21files%2FDated%2Flog.txt",
          }}));
        }});
      }
      // Copy link: alone, this page's address; in the desk, the desk's route. Both open the folder.
      const copyView = await driver.context().browser().newContext({viewport: {width: 375, height: 812}, hasTouch: true, isMobile: true});
      await copyView.grantPermissions(["clipboard-read", "clipboard-write"], {origin: base});
      const copyTab = await copyView.newPage();
      copyTab.on("pageerror", error => errors.push(error.message));
      copyTab.on("console", message => message.type() === "error" && errors.push(message.text()));
      try {
        const copied = () => copyTab.evaluate(() => navigator.clipboard.readText());
        await copyTab.goto(base + "/explorer.html?path=%21files%2FAnalysis");
        await copyTab.locator("#ex-list[aria-busy=false] li").first().waitFor();
        const copy = copyTab.locator("#ex-copy");
        if ((await copy.boundingBox()).height < 32) fail("Copy link is smaller than 32px at 375");
        await copy.tap();
        await copyTab.locator("#ex-status", {hasText: "Copied a link to Analysis."}).waitFor();
        if (await copied() !== base + "/explorer.html?path=%21files%2FAnalysis") fail("Standalone link: " + await copied());
        await copyTab.goto(base + "/");
        const frame = copyTab.frameLocator('iframe[data-desk-frame="explorer"]');
        await frame.locator('#ex-list [aria-label^="Workspace files,"]').click();
        await frame.locator("#ex-preview h2", {hasText: "Analysis"}).waitFor();
        await frame.locator("#ex-preview").getByRole("button", {name: "Copy link"}).tap();
        await frame.locator("#ex-status", {hasText: "Copied a link to Analysis."}).waitFor();
        const link = await copied();
        if (link !== base + "/#files/!files/Analysis") fail("Desk link: " + link);
        const opened = await copyView.newPage();
        await opened.goto(link);
        const landed = opened.frameLocator('iframe[data-desk-frame="explorer"]');
        await landed.locator(".ex-crumb-current", {hasText: "Analysis"}).waitFor();
        const crumbs = await landed.locator(".ex-crumbs li").allInnerTexts();
        if (JSON.stringify(crumbs) !== JSON.stringify(["Demo workspace", "Workspace files", "Analysis"])) fail("The desk link landed at " + crumbs);
      } finally {
        await copyView.close();
      }
    }
    if (part === "focus") {
      // A background Explorer tab never takes focus: the desk opens on Figure Creator while
      // explorer.js is on its way, and typing there continues through Explorer's start.
      const behind = await context.newPage();
      let release;
      const held = new Promise(resolve => (release = resolve));
      await behind.route("**/explorer.js", async route => { await held; await route.continue().catch(() => {}); });
      await behind.goto(base + "/#figures/pcr-cycle", {waitUntil: "domcontentloaded"});
      const figures = behind.frameLocator('iframe[data-desk-frame="figures"]');
      await figures.locator("#cy-canvas[data-scale]").waitFor();
      await figures.locator("#cy-name").fill("");
      await behind.keyboard.type("ab");
      release();
      await behind.frameLocator('iframe[data-desk-frame="explorer"]').locator("#ex-list[aria-busy=false] li").first().waitFor({state: "attached"});
      await behind.keyboard.type("cd");
      const focusOf = target => target.evaluate(() => {
        const active = document.activeElement;
        if (active.tagName !== "IFRAME") return active.id;
        const inner = active.contentDocument.activeElement;
        return `frame:${active.dataset.deskFrame}>${inner.id || inner.tagName}`;
      });
      const kept = [await focusOf(behind), await figures.locator("#cy-name").inputValue()];
      if (JSON.stringify(kept) !== JSON.stringify(["frame:figures>cy-name", "abcd"])) fail("A background Explorer took focus at start: " + kept);
      // Picking Explorer puts focus in its list. The selected first row is a folder
      // whatever the root lists, so ArrowRight opens it at once.
      const explorerTab = behind.getByRole("tab", {name: "Explorer"});
      const figuresTab = behind.getByRole("tab", {name: "Figure Creator"});
      const [explorerId, figuresId] = [await explorerTab.getAttribute("id"), await figuresTab.getAttribute("id")];
      const selectedRow = behind.frameLocator('iframe[data-desk-frame="explorer"]').locator("#ex-list [aria-selected=true]");
      await explorerTab.click();
      if (await focusOf(behind) !== "frame:explorer>ex-list") fail("A click on the Explorer tab did not focus its list");
      await behind.keyboard.press("ArrowRight");
      if (await selectedRow.getAttribute("aria-expanded") !== "true") fail("Arrow keys did not reach the Explorer list after a click");
      // Another tab keeps focus on its button; arrowing along the strip keeps focus on the strip.
      await figuresTab.click();
      if (await focusOf(behind) !== figuresId) fail("A click on Figure Creator left its tab");
      for (const [key, id] of [["ArrowLeft", explorerId], ["ArrowRight", figuresId], ["Home", explorerId]]) {
        await behind.keyboard.press(key);
        if (await focusOf(behind) !== id) fail(`${key} along the strip moved focus off it`);
      }
      // Tab from the button still reaches the list (Chromium stops at +, Refresh, Copy link and
      // File types first; WebKit skips buttons and links).
      const order = [];
      while (order.length < 6 && order.at(-1) !== "frame:explorer>ex-list") {
        await behind.keyboard.press("Tab");
        order.push(await focusOf(behind));
      }
      const expected = driver.context().browser().browserType().name() === "webkit"
        ? ["frame:explorer>ex-list"]
        : ["desk-new", "frame:explorer>ex-refresh", "frame:explorer>ex-copy", "frame:explorer>ex-types", "frame:explorer>ex-list"];
      if (JSON.stringify(order) !== JSON.stringify(expected)) fail("Tab order from the Explorer tab changed: " + order);
      for (const key of ["Enter", "Space"]) {
        await explorerTab.focus();
        await behind.keyboard.press(key);
        if (await focusOf(behind) !== "frame:explorer>ex-list") fail(key + " on the Explorer tab did not focus its list");
      }
      await behind.close();
      // A tap picks the tab too.
      const phone = await driver.context().browser().newContext({viewport: {width: 375, height: 812}, hasTouch: true, isMobile: true});
      const tapped = await phone.newPage();
      tapped.on("pageerror", error => errors.push(error.message));
      await tapped.goto(base + "/#figures");
      await tapped.frameLocator('iframe[data-desk-frame="explorer"]').locator("#ex-list[aria-busy=false] li").first().waitFor({state: "attached"});
      await tapped.getByRole("tab", {name: "Explorer"}).tap();
      if (await focusOf(tapped) !== "frame:explorer>ex-list") fail("A tap on the Explorer tab did not focus its list");
      await phone.close();
      // Explorer on its own, and the desk opened on Explorer, focus the list at start.
      for (const [url, want] of [["/explorer.html", "ex-list"], ["/", "frame:explorer>ex-list"]]) {
        const start = await context.newPage();
        await start.goto(base + url, {waitUntil: "domcontentloaded"});
        const list = url === "/" ? start.frameLocator('iframe[data-desk-frame="explorer"]') : start;
        await list.locator("#ex-list[aria-busy=false] li").first().waitFor();
        if (await focusOf(start) !== want) fail("Explorer did not focus its list at start: " + url);
        await start.close();
      }
    }
  } finally {
    await context.close();
  }
  if (errors.length) fail(errors.join("\n"));
  return "ok";
}
