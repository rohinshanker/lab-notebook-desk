// Run through the repository's Playwright CLI smoke harness against the real desk.
// `part` is one width (1280 or 375) or "startup" (the cycler's slow and refused starts),
// one run-code call each, within its time limit.
async (driver, base, directory, part) => {
  if (![1280, 375, "startup"].includes(part)) throw Error("Unknown Figure Creator check part: " + part);
  const errors = [];
  for (const width of part === "startup" ? [] : [part]) {
    const context = await driver.context().browser().newContext({viewport: {width, height: 860}, hasTouch: width === 375, acceptDownloads: true});
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.goto(base);
      const explorer = page.getByRole("tab", {name: "Explorer", exact: true});
      const creator = page.getByRole("tab", {name: "Figure Creator", exact: true});
      await explorer.waitFor();
      if (await explorer.getAttribute("aria-selected") !== "true" || await page.getByRole("tab").nth(1).textContent() !== "Figure Creator")
        throw Error("Explorer and Figure Creator must start pinned in order");
      await creator.click();
      await creator.press("Delete");
      await creator.click({button:"middle"});
      const labels = await page.getByRole("tab").allTextContents();
      if (labels.join("|") !== "Explorer|Figure Creator") throw Error("A pinned tab was closed or reordered");
      if (await page.locator("html").evaluate(html => html.scrollWidth > html.clientWidth))
        throw Error("Tab shell exceeds the viewport");

      const frame = page.frameLocator('iframe[data-desk-frame="figures"]');
      const pick = frame.getByRole("link", { name: /PCR cycle/ });
      await pick.waitFor();
      await page.screenshot({path: directory + "/home-" + width + ".png"});
      await pick.click();
      await page.waitForURL("**/#figures/pcr-cycle");
      await frame.locator("#cy-canvas[data-scale]").waitFor(); // the shell names the tool before its page has loaded
      const name = frame.locator("#cy-name");
      await name.fill("Figure " + width);
      if (await frame.locator("#cy-steps li").count()) throw Error("New member received a prefilled program");
      await frame.getByRole("button", {name:"Add temperature step"}).click();
      await frame.getByLabel("Temperature (°C)", {exact:true}).fill("20");
      const time = frame.getByLabel("Time (seconds or m:ss)", {exact:true});
      if (await time.getAttribute("inputmode") !== "numeric") throw Error("Time field lost its numeric keyboard");
      await time.pressSequentially("90"); // digits only, as on a numeric phone keypad
      await frame.getByText("= 1:30", {exact:true}).waitFor();
      if (!(await frame.locator("#cy-summary").textContent()).includes("for 1:30."))
        throw Error("Seconds entry did not reach the program summary");
      await time.blur();
      if (await time.inputValue() !== "1:30") throw Error("Seconds entry was not shown as m:ss");
      await frame.locator('[data-time-for="0"]:not(:empty)').waitFor({state:"detached"});
      await frame.getByRole("button", {name:"Add GOTO"}).click();
      await frame.getByLabel("GOTO step", {exact:true}).fill("1");
      await frame.getByLabel("Extra repeats").fill("19");
      await frame.getByText("= 20 passes total").waitFor();
      await explorer.click();
      await creator.click();
      if (await name.inputValue() !== "Figure " + width) throw Error("Switching tabs lost the draft");
      await page.reload();
      await frame.getByText("= 20 passes total").waitFor();
      if (await name.inputValue() !== "Figure " + width) throw Error("Refresh lost the draft");
      if (await page.getByRole("tab", {name: "Figure Creator"}).count() !== 1) throw Error("Duplicate Figure Creator tab");
      const fits = await frame.locator("html").evaluate(html => html.scrollWidth <= html.clientWidth + 1);
      if (!fits) throw Error("Figure editor overflows at " + width);
      const colorsMatch = await frame.locator("#cy-canvas").evaluate(canvas => {
        const ctx = canvas.getContext("2d");
        const scale = Number(canvas.dataset.scale) * devicePixelRatio;
        const pixel = (x, y) => Array.from(ctx.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data);
        return JSON.stringify(pixel(60, 8)) === JSON.stringify(pixel(25, 280));
      });
      if (!colorsMatch) throw Error("Plot background differs from the light blue title field");
      await page.screenshot({path: directory + "/editor-" + width + ".png"});
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        frame.getByRole("button", {name:"Download PNG"}).click(),
      ]);
      if (download.suggestedFilename() !== "cycler-figure-" + width + ".png") throw Error("Unexpected PNG filename");
      await download.saveAs(directory + "/download-" + width + ".png");

      // Saved programs: menu, name limit, two pages, same-name replacement and focus.
      const open = frame.locator("#cy-open");
      if (await open.locator("optgroup").count() !== 1 || await frame.getByRole("combobox", {name:"Open a saved program", exact:true}).count() !== 1)
        throw Error("Open menu shows an empty Templates group");
      if (await name.getAttribute("maxlength") !== "40") throw Error("Name field accepts more than validation allows");
      if (width === 375) {
        const heights = await frame.locator("html").evaluate(() => ["#cy-open", ".cy-check"].map(s => document.querySelector(s)?.getBoundingClientRect().height ?? 32));
        if (heights.some(h => h < 32)) throw Error("Open menu or Forever row is below 32px on touch: " + heights);
      }
      await frame.locator("#cy-save").click();
      const other = await context.newPage();
      other.on("pageerror", error => errors.push(error.message));
      await other.goto(base + "/cycler.html");
      await other.fill("#cy-name", "__proto__");
      await other.click("#cy-save");
      if (await other.locator("#cy-status").textContent() !== "Saved __proto__ on this device.") throw Error("__proto__ did not save as a new program");
      await open.locator('option[value="saved:__proto__"]').waitFor({state:"attached"});
      await frame.locator("#cy-lid").fill("104");
      await other.reload();
      const listed = await other.locator("#cy-open option").evaluateAll(options => options.map(o => o.value).join("|"));
      if (listed !== "|saved:__proto__|saved:Figure " + width) throw Error("A page lost another page's save: " + listed);
      await name.fill("__proto__");
      page.once("dialog", dialog => dialog.dismiss());
      await frame.locator("#cy-save").click();
      if (await frame.locator("#cy-status").textContent() !== "Not saved. The saved program __proto__ is unchanged.")
        throw Error("Save replaced a different program without asking");
      await other.locator('button[data-action="remove"][data-index="0"]').press("Enter");
      if (await other.evaluate(() => document.activeElement.dataset.index) !== "0") throw Error("Remove lost focus");
      await other.keyboard.press("Enter");
      if (await other.evaluate(() => document.activeElement.id) !== "cy-add-hold") throw Error("Removing the last step lost focus");
      await other.selectOption("#cy-open", "saved:__proto__");
      other.once("dialog", dialog => dialog.accept());
      await other.click("#cy-delete");
      if (await other.evaluate(() => document.activeElement.id) !== "cy-open") throw Error("Delete saved lost focus");
      // A refused read writes nothing; unreadable text is replaced from the programs this page knows.
      const key = await other.evaluate(() => Object.keys(localStorage).find(k => k.endsWith("notebook-desk:cycler:v1")));
      const storedText = () => other.evaluate(k => localStorage[k], key);
      const before = await storedText();
      await other.evaluate(k => {
        const getItem = Storage.prototype.getItem;
        window.restoreGetItem = () => { Storage.prototype.getItem = getItem; };
        Storage.prototype.getItem = function (name) {
          if (name === k) throw Error("injected read failure");
          return getItem.call(this, name);
        };
      }, key);
      await other.fill("#cy-lid", "99");
      const refused = await other.locator("#cy-status").textContent();
      if (refused !== "Local storage is unavailable (injected read failure).") throw Error("A refused read was not reported: " + refused);
      if (await storedText() !== before) throw Error("A refused read still wrote the store");
      await other.evaluate(k => { window.restoreGetItem(); localStorage.setItem(k, "{"); }, key);
      await other.fill("#cy-lid", "98");
      const names = Object.keys(JSON.parse(await storedText()).saved).join("|");
      if (names !== "Figure " + width) throw Error("Unreadable storage dropped saved programs: " + names);
      // A good write replaces a storage-error status, and only that kind of status.
      if (await other.locator("#cy-status").textContent() !== "Local storage is working again.") throw Error("A stale storage error stayed after a good write");
      other.once("dialog", dialog => dialog.accept());
      await other.click("#cy-new");
      await other.locator("#cy-lid").fill("97");
      if (await other.locator("#cy-status").textContent() !== "Started a new program.") throw Error("An autosave replaced a status that was not a storage error");
      const unfinished = await storedText();
      await other.close();
      // A refused first read writes nothing at load; a reload recovers the stored draft.
      const cold = await context.newPage();
      cold.on("pageerror", error => errors.push(error.message));
      await cold.addInitScript(() => {
        if (sessionStorage.getItem("refused-once")) return;
        sessionStorage.setItem("refused-once", "1");
        const getItem = Storage.prototype.getItem;
        Storage.prototype.getItem = function (name) {
          if (!String(name).endsWith("notebook-desk:cycler:v1")) return getItem.call(this, name);
          Storage.prototype.getItem = getItem;
          throw Error("one-time refusal");
        };
      });
      await cold.goto(base + "/cycler.html");
      if (await cold.evaluate(k => localStorage[k], key) !== unfinished) throw Error("A refused first read overwrote the stored draft");
      if (await cold.locator("#cy-status").textContent() !== "Local storage is unavailable (one-time refusal). Reload to try again.")
        throw Error("A refused first read was not reported with its retry");
      await cold.reload();
      if (await cold.locator("#cy-lid").inputValue() !== "97") throw Error("Reloading did not recover the stored draft");
      await cold.close();
      await name.fill("Figure " + width); // this tab's draft is the latest again

      await frame.getByRole("link", {name:"All figure tools"}).click();
      await page.waitForURL("**/#figures");
      await pick.waitFor();
      await page.goBack();
      await frame.getByText("= 20 passes total").waitFor();
      await page.goForward();
      await pick.waitFor();
      // Reopen a pre-Figure-Creator session from a cold shell and old bookmark.
      const legacyTab = {kind: "cycler", url: "cycler.html?previous=1"};
      await page.evaluate(legacy => {
        const key = Object.keys(sessionStorage).find(key => key.endsWith("notebook-desk:tabs"));
        window.addEventListener("pagehide", () => sessionStorage.setItem(key, JSON.stringify([legacy])), {once: true});
      }, legacyTab);
      await page.goto("about:blank");
      await page.goto(base + "/#cycler");
      await page.waitForURL("**/#figures/pcr-cycle");
      await frame.getByText("= 20 passes total").waitFor();
    } finally {
      await context.close();
    }
  }
  if (part === "startup") {
    // Typed before cycler.js starts (a slow load): kept, shown and stored, not replaced.
    const slow = await driver.context().browser().newContext();
    try {
      const early = await slow.newPage();
      early.on("pageerror", error => errors.push(error.message));
      let release;
      const held = new Promise(resolve => (release = resolve));
      await early.route("**/cycler.js", async route => { await held; await route.continue(); });
      await early.goto(base + "/cycler.html", {waitUntil: "commit"});
      for (const [id, value] of [["#cy-name", "Typed early"], ["#cy-volume", "25"], ["#cy-lid", "104"]]) await early.fill(id, value);
      release();
      await early.locator("#cy-canvas[data-scale]").waitFor();
      const shown = await early.evaluate(() => ["cy-name", "cy-volume", "cy-lid"].map(id => document.getElementById(id).value).join("|"));
      const kept = await early.evaluate(() => {
        const key = Object.keys(localStorage).find(k => k.endsWith("notebook-desk:cycler:v1"));
        const draft = JSON.parse(localStorage[key]).draft;
        return [draft.name, draft.volume, draft.lid].join("|");
      });
      if (shown !== "Typed early|25|104" || kept !== shown) throw Error("Typing before the cycler started was replaced: " + shown + " / " + kept);
    } finally {
      await slow.close();
    }
    // A refused write keeps its error over the page's own message, at startup and on Open
    // and New; the next good write says storage works again.
    const refusing = await driver.context().browser().newContext();
    try {
      const cy = await refusing.newPage();
      cy.on("pageerror", error => errors.push(error.message));
      cy.on("dialog", dialog => dialog.accept());
      await cy.addInitScript(() => {
        const setItem = Storage.prototype.setItem;
        window.refuseWrites = location.hash === "#refuse";
        Storage.prototype.setItem = function (key, value) {
          if (window.refuseWrites && key.endsWith("cycler:v1")) throw Error("injected write failure");
          return setItem.call(this, key, value);
        };
      });
      const refused = "Could not save on this device (injected write failure).";
      const expectStatus = async (want, why) => {
        const got = await cy.locator("#cy-status").innerText();
        if (got !== want) throw Error(`${why}: ${got}`);
      };
      const refuse = on => cy.evaluate(value => (window.refuseWrites = value), on);
      await cy.goto(base + "/cycler.html#refuse");
      await cy.locator("#cy-canvas[data-scale]").waitFor();
      await expectStatus(refused, "Startup hid a refused write");
      await refuse(false);
      await cy.fill("#cy-name", "Kept");
      await expectStatus("Local storage is working again.", "Recovery after startup went unreported");
      await cy.click("#cy-add-hold");
      await cy.click("#cy-save");
      await cy.locator('#cy-open option[value="saved:Kept"]').waitFor({state: "attached"});
      await refuse(true);
      for (const [why, act] of [["Open", () => cy.selectOption("#cy-open", "saved:Kept")], ["New", () => cy.click("#cy-new")]]) {
        await cy.evaluate(() => (document.getElementById("cy-status").textContent = ""));
        await act();
        await expectStatus(refused, why + " hid a refused write");
      }
      await refuse(false);
      await cy.fill("#cy-lid", "104");
      await expectStatus("Local storage is working again.", "Recovery after New went unreported");
    } finally {
      await refusing.close();
    }
  }
  if (errors.length) throw Error(errors.join("\n"));
  return "ok";
}
