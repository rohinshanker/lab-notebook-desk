// Run through the repository's Playwright CLI smoke harness against the real desk.
// `part` is one width (1280 or 375) or "startup" (the cycler's slow and refused starts),
// one run-code call each, within its time limit.
async (driver, base, directory, part) => {
  if (![1280, 375, "startup", "editing"].includes(part)) throw Error("Unknown Figure Creator check part: " + part);
  if (part === "editing") {
    const context = await driver.context().browser().newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => m.type() === "error" && errors.push(m.text()));
    try {
      await exerciseEdits(page, base);
      await exerciseReview(page);
      if (errors.length) throw Error(errors.join("\n"));
      await page.screenshot({ path: directory + "/editing-375.png", fullPage: true });
    } finally { await context.close(); }
    return "ok";
  }
async function exerciseReview(page) {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const program = { name: "Review", volume: "", lid: "", rampRate: "3", steps: [
    { kind: "hold", temp: "90", time: "10", forever: false },
    { kind: "hold", temp: "95", time: "10", forever: false },
    { kind: "hold", temp: "60", time: "20", forever: false },
    { kind: "goto", target: "2", repeats: "1" },
    { kind: "hold", temp: "72", time: "10", forever: false },
  ] };
  await page.route("**/cycler-templates.js", route => route.fulfill({ contentType: "text/javascript", body: "export const TEMPLATES = " + JSON.stringify([{ id: "review", label: "Synthetic template", draft: { ...program, name: "Template review" } }]) + ";" }));
  const seed = async (saved, draft = program) => {
    await page.evaluate(({ draft, saved }) => {
      const key = Object.keys(localStorage).find(k => k.endsWith("cycler:v1"));
      localStorage.setItem(key, JSON.stringify({ draft, saved }));
    }, { draft, saved });
    await page.reload();
    await page.locator("#cy-canvas[data-scale]").waitFor();
  };
  const status = () => page.locator("#cy-status").textContent();
  const target = i => page.inputValue(`[data-path="steps.${i}.target"]`);
  await seed({ Review: program });
  check(await page.locator("#cy-estimate").getAttribute("aria-live") === null, "Estimate should not announce every keystroke");
  await page.fill("#cy-ramp-rate", "2");
  await page.locator("#cy-ramp-rate").blur();
  await page.click("#cy-undo");
  check(await status() === "Undid Ramp rate edit.", "Ramp-rate undo uses the wrong label");
  await page.click("#cy-redo");
  check(await status() === "Redid Ramp rate edit.", "Ramp-rate redo uses the wrong label");
  await page.click("#cy-undo");
  await page.click('[data-action="up"][data-index="2"]');
  check(await target(3) === "2" && await status() === "Moved step 3 to position 2.", "Interior move changed a loop");
  await page.click("#cy-undo");
  await page.click('[data-action="down"][data-index="0"]');
  check(await target(3) === "1", "Boundary move should follow target identity");
  check(await status() === "Moved step 1 to position 2. The loop at step 4 now repeats steps 1–3 (was steps 2–3).", "Boundary move did not announce its range");
  await page.click("#cy-undo");
  check(await target(3) === "2", "Undo did not restore the target");
  await page.click('[data-action="down"][data-index="3"]');
  check(await status() === "Moved step 4 to position 5. The loop at step 5 now repeats steps 2–4 (was steps 2–3).", "Moving GOTO did not announce its range");
  await page.click("#cy-undo");
  await page.click("#cy-new");
  await page.click("#cy-undo");
  check(await status() === "Undid program replacement.", "Undo New should describe a replacement");
  await page.click("#cy-redo");
  check(await status() === "Redid program replacement.", "Redo New should describe a replacement");
  await page.click("#cy-undo");
  await page.fill("#cy-name", "Edited");
  await page.locator("#cy-name").blur();
  page.once("dialog", d => d.accept());
  await page.selectOption("#cy-open", "saved:Review");
  await page.click("#cy-undo");
  check(await status() === "Undid program replacement.", "Undo Open should describe a replacement");
  page.once("dialog", d => d.accept());
  await page.selectOption("#cy-open", "template:review");
  await page.click("#cy-undo");
  check(await status() === "Undid program replacement.", "Undo template should describe a replacement");
  await page.click("#cy-redo");
  check(await status() === "Redid program replacement.", "Redo template should describe a replacement");
  const text = () => page.evaluate(() => localStorage[Object.keys(localStorage).find(k => k.endsWith("cycler:v1"))]);
  await seed({ Legacy: { ...program, name: "Legacy", volume: "x".repeat(129) } });
  let before = await text();
  await page.click("#cy-export");
  check(await status() === "Saved program “Legacy” cannot be exported: Volume exceeds 128 characters.", "Legacy export refusal lacks a useful reason");
  check(await text() === before, "Refused legacy export changed storage");
  await seed(Object.fromEntries(Array.from({ length: 101 }, (_, i) => ["Program " + i, { ...program, name: "Program " + i }])));
  before = await text();
  await page.click("#cy-export");
  check(await status() === "Cannot export 101 saved programs: the export limit is 100.", "Export count refusal uses import wording");
  check(await text() === before, "Refused large export changed storage");
  await seed({ Legacy: { ...program, name: "Legacy", rampRate: "x".repeat(129) } });
  await page.click("#cy-export");
  check(await status() === "Saved program “Legacy” cannot be exported: Ramp rate exceeds 128 characters.", "Export uses an internal ramp-rate key");
  await seed({ Legacy: { ...program, name: "Legacy", steps: [{ kind: "hold", temp: "x".repeat(129), time: "10", forever: false }] } });
  await page.click("#cy-export");
  check(await status() === "Saved program “Legacy” cannot be exported: step 1 Temperature (°C) exceeds 128 characters.", "Export uses an internal step field key");
  const h = temp => ({ kind: "hold", temp, time: "10", forever: false });
  const g = target => ({ kind: "goto", target, repeats: "1" });
  await seed({}, { ...program, steps: [h("95"), g("1"), h("60"), g("1"), h("72")] });
  await page.click('[data-action="up"][data-index="4"]');
  check(await status() === "Moved step 5 to position 4.", "Move announces an invalid overlapping loop");
  await seed({}, { ...program, steps: [h("95"), h("60"), h("72"), g("2")] });
  await page.click('[data-action="down"][data-index="2"]');
  check(await status() === "Moved step 3 to position 4. The loop at step 3 now repeats step 2 (was steps 2–3).", "Shortened range needs a singular step label");
  await seed({}, { ...program, steps: [h("95"), g("1"), h("60")] });
  await page.click('[data-action="up"][data-index="2"]');
  check(await status() === "Moved step 3 to position 2. The loop at step 3 now repeats steps 1–2 (was step 1).", "Previous single-step range needs a singular label");

  // Leave the editor at a boundary move for rendered inspection.
  await seed({ Review: program });
  await page.click('[data-action="down"][data-index="0"]');
  check(await page.locator("html").evaluate(e => e.scrollWidth <= e.clientWidth + 1), "Review editor overflows");
  check(await page.locator("#cy-status").evaluate(e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight), "Range announcement is clipped");
}

async function exerciseEdits(page, base) {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  await page.goto(base + "/cycler.html");
  await page.locator("#cy-canvas[data-scale]").waitFor();
  await page.click("#cy-export");
  check((await page.locator("#cy-status").textContent()).includes("no saved programs"), "Empty export should not download");
  await page.fill("#cy-name", "Unfinished");
  await page.click("#cy-save");
  const unfinishedDownload = page.waitForEvent("download");
  await page.click("#cy-export");
  const unfinishedPath = await (await unfinishedDownload).path();
  const savedBefore = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.endsWith("cycler:v1"));
    const data = JSON.parse(localStorage[key]);
    const saved = data.saved;
    data.saved = {};
    localStorage.setItem(key, JSON.stringify(data));
    return saved;
  });
  await page.reload();
  await page.locator("#cy-canvas[data-scale]").waitFor();
  await page.locator("#cy-import-file").setInputFiles(unfinishedPath);
  await page.waitForFunction(() => document.getElementById("cy-status").textContent.startsWith("Imported 1"));
  const savedAfter = await page.evaluate(() => JSON.parse(localStorage[Object.keys(localStorage).find(k => k.endsWith("cycler:v1"))]).saved);
  check(JSON.stringify(savedBefore) === JSON.stringify(savedAfter), "Unfinished program export/import changed data");
  await page.fill("#cy-name", "Synthetic run");
  await page.click("#cy-add-hold");
  await page.fill('[data-path="steps.0.temp"]', "90");
  await page.fill('[data-path="steps.0.time"]', "10");
  await page.locator('[data-path="steps.0.forever"]').check();
  await page.locator('[data-path="steps.0.forever"]').focus();
  await page.keyboard.press("Control+z");
  check(!(await page.locator('[data-path="steps.0.forever"]').isChecked()), "Checkbox shortcut did not undo program edit");
  await page.click("#cy-add-hold");
  await page.fill('[data-path="steps.1.temp"]' , "60");
  await page.fill('[data-path="steps.1.time"]', "20");
  await page.click("#cy-add-goto");
  await page.click("#cy-undo");
  check(await page.evaluate(() => document.activeElement.dataset.path) === "steps.1.kind", "Undo adding last step did not focus nearest survivor");
  await page.click("#cy-redo");
  check(await page.evaluate(() => document.activeElement.dataset.path) === "steps.2.kind", "Redo adding last step lost focus");
  await page.fill('[data-path="steps.2.target"]', "1");
  await page.fill('[data-path="steps.2.repeats"]', "2");
  await page.locator('[data-path="steps.2.repeats"]').blur();
  check((await page.locator("#cy-estimate").textContent()).includes("ramp time 0:50"), "Loop return ramps missing");
  await page.click('[data-action="down"][data-index="0"]');
  check(await page.inputValue('[data-path="steps.2.target"]') === "1", "Interior move changed loop membership");
  check(await page.evaluate(() => document.activeElement.dataset.index) === "1", "Move lost focus");
  await page.click("#cy-undo");
  check(await page.inputValue('[data-path="steps.0.temp"]') === "90", "Undo did not restore order");
  await page.click("#cy-redo");
  check(await page.inputValue('[data-path="steps.0.temp"]') === "60", "Redo did not restore order");
  await page.locator("#cy-save").focus();
  await page.keyboard.press("Control+z");
  check(await page.inputValue('[data-path="steps.0.temp"]') === "90", "Keyboard undo failed");
  await page.click('[data-action="up"][data-index="2"]');
  check(await page.inputValue('[data-path="steps.1.target"]') === "1", "GOTO move failed");
  await page.click("#cy-undo");
  await page.fill('[data-path="steps.0.temp"]', "85");
  await page.locator('[data-path="steps.0.temp"]').blur();
  await page.click("#cy-undo");
  check(await page.inputValue('[data-path="steps.0.temp"]') === "90", "Field commit undo failed");
  await page.click("#cy-save");
  const download = page.waitForEvent("download");
  await page.click("#cy-export");
  check((await download).suggestedFilename() === "cycler-programs.json", "Export filename");
  const incoming = { format: "notebook-desk-cycler", version: 1, programs: {
    constructor: { name: "constructor", volume: "", lid: "", rampRate: "2", steps: [{kind:"hold",temp:"50",time:"10",forever:false}] },
    "Synthetic run": { name: "Synthetic run", volume: "", lid: "", steps: [{kind:"hold",temp:"30",time:"10",forever:false}] },
  }};
  const upload = async data => {
    await page.locator("#cy-import-file").setInputFiles({ name: "programs.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)) });
    await page.waitForFunction(() => document.getElementById("cy-import-file").value === "");
  };
  page.once("dialog", d => d.dismiss());
  await upload(incoming);
  check((await page.locator("#cy-status").textContent()).includes("Imported 1, replaced 0, skipped 1"), "Keep collision result");
  page.once("dialog", d => d.accept());
  await upload(incoming);
  check((await page.locator("#cy-status").textContent()).includes("replaced 2"), "Replace collision result");
  const savedText = () => page.evaluate(() => localStorage.getItem(Object.keys(localStorage).find(k => k.endsWith("cycler:v1"))));
  const before = await savedText();
  await upload({ ...incoming, version: 2 });
  check(await savedText() === before, "Invalid import changed storage");
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.restoreWrites = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function(key, value) { if (key.endsWith("cycler:v1")) throw Error("refused"); return original.call(this, key, value); };
  });
  page.once("dialog", d => d.accept());
  await upload(incoming);
  check((await page.locator("#cy-status").textContent()).includes("Could not save"), "Refused import write hidden");
  check(await savedText() === before, "Refused import changed storage");
  await page.evaluate(() => window.restoreWrites());
  check(await page.locator("html").evaluate(e => e.scrollWidth <= e.clientWidth + 1), "Cycler page overflows");
}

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
