// Desk shell, Explorer and File types checks, run through browser_smoke.py
// against the real desk. The workspace holds the record "Supply inventory"
// and the files Analysis/notebook.ipynb and plate.csv. `sizes` lists the
// [width, height] viewports this run-code call checks.
async (driver, base, sizes) => {
async function checkLauncherFilters(page) {
  const fail = message => { throw Error(message); };
  const records = Array.from({length: 60}, (_, i) => ({id: `etr_Filter${i}`, title: `Invented record ${i}`,
    kind: "Note", folders: ["Shelf", "Nested"]}));
  records.push({id: "prt_Filter", title: "Invented protocol", kind: "Protocol", folders: ["Shelf"]},
    {id: "prt_Sibling", title: "Invented sibling", kind: "Protocol", folders: ["Shelf two"]},
    {id: "prt_Deep", title: "Invented deep record", kind: "Protocol", folders: ["Only ancestor", "Deep"]});
  let old = false;
  let folderRecords = null;
  await page.route("**/api/library", route => route.fulfill({json: folderRecords ? {documents: [], index: folderRecords} : old
    ? {documents: [{id: "etr_Old", title: "Old fixture", kind: "Note"}]}
    : {documents: [], index: records}}));
  await page.waitForLoadState("networkidle");
  await page.reload();
  const add = page.locator("#desk-new"), type = page.getByLabel("Type", {exact: true}), folder = page.getByLabel("Folder", {exact: true});
  await add.click();
  await type.waitFor();
  if (await page.locator("#desk-find-status").innerText() !== "Library") fail("Unfiltered index must announce Library");
  if ((await folder.locator("option").allTextContents()).join("|") !== "All|Only ancestor|Only ancestor / Deep|Shelf|Shelf / Nested|Shelf two") fail("Folder path labels");
  await page.keyboard.press("Tab");
  if (!await type.evaluate(node => node === document.activeElement)) fail("Search to type tab order");
  await page.keyboard.press("Tab");
  if (!await folder.evaluate(node => node === document.activeElement)) fail("Type to folder tab order");
  await type.selectOption("Note");
  if (await page.locator("#desk-find-status").innerText() !== "60 matches; showing first 50") fail("Filtered cap announcement");
  if (await page.locator(".desk-result").count() !== 50) fail("Filtered result cap");
  await folder.selectOption(JSON.stringify(["Shelf"]));
  if (await page.locator("#desk-find-status").innerText() !== "60 matches; showing first 50") fail("Parent must include nested records");
  await type.selectOption("Protocol");
  if (await page.locator(".desk-result").count() !== 1) fail("Parent matched a sibling with a shared name prefix");
  await folder.selectOption(JSON.stringify(["Only ancestor"]));
  if (await page.locator(".desk-result").getAttribute("data-id") !== "prt_Deep") fail("Ancestor with no direct records");
  await folder.selectOption(JSON.stringify(["Shelf"]));
  await page.locator("#desk-find").fill("absent");
  if (await page.locator(".desk-result").count()) fail("Text must combine with filters");
  await page.locator("#desk-find").fill("invented");
  if (await page.locator(".desk-result").count() !== 1) fail("Combined filter result");
  await folder.focus();
  await page.keyboard.press("Tab");
  if (await page.evaluate(() => document.activeElement.dataset.id) !== "prt_Filter") fail("Folder to results tab order");
  const geometry = await page.locator(".desk-filters input, .desk-filters select").evaluateAll(nodes => nodes.map(node => {
    const box = node.getBoundingClientRect();
    return {height: box.height, left: box.left, right: box.right};
  }));
  const width = await page.evaluate(() => innerWidth);
  if (geometry.some(box => box.height < 32 || box.left < 0 || box.right > width)) fail("Filter control geometry: " + JSON.stringify(geometry));
  await page.keyboard.press("Escape");
  await add.click();
  if (await type.inputValue() || await folder.inputValue()) fail("Filters did not reset");
  await page.keyboard.press("Escape");
  old = true;
  await page.waitForLoadState("networkidle");
  await page.reload();
  await add.click();
  await page.locator(".desk-result").first().waitFor();
  if (await type.isVisible() || await folder.isVisible()) fail("Old index must hide unavailable filters");
  await page.keyboard.press("Escape");
  for (const [paths, visible] of [
    [[["Shelf"], ["Shelf"]], false],
    [[["Shelf", "Nested"], ["Shelf", "Nested"]], false],
    [[["Shelf", "Nested"]], false],
    [[["Shelf"], []], true],
    [[["Shelf"], ["Shelf", "Nested"]], true],
  ]) {
    folderRecords = paths.map((folders, index) => ({id: `etr_Folder${index}`, title: `Folder fixture ${index}`, kind: "Note", folders}));
    await page.waitForLoadState("networkidle");
    await page.reload();
    await add.click();
    await page.waitForFunction(() => document.getElementById("desk-find-status").textContent === "Library");
    if (await folder.isVisible() !== visible) fail("Folder visibility: " + JSON.stringify(paths));
    if (await page.locator(".desk-result").count()) fail("No featured records should be listed");
    if (visible) {
      await folder.selectOption(JSON.stringify(["Shelf"]));
      const count = paths.filter(path => path[0] === "Shelf").length;
      if (await page.locator("#desk-find-status").innerText() !== `${count} ${count === 1 ? "match" : "matches"}`) fail("Folder match count");
    }
    await page.keyboard.press("Escape");
  }
  await page.unroute("**/api/library");
  await page.waitForLoadState("networkidle");
  await page.reload();
}

  const errors = [];
  const fail = message => { throw Error(message); };
  if (!(Array.isArray(sizes) && sizes.length)) fail("Unknown desk shell check sizes: " + JSON.stringify(sizes));
  for (const [width, height] of sizes) {
    const context = await driver.context().browser().newContext({viewport: {width, height}});
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => message.type() === "error" && errors.push(message.text()));
    try {
      await page.goto(base);
      await page.getByRole("tab", {name: "Explorer", exact: true}).waitFor();
      const scroll = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      if (scroll > 0) fail(`The desk page scrolls ${scroll}px at ${width}x${height}`);

      const explorer = page.frameLocator('iframe[data-desk-frame="explorer"]');
      const frame = () => page.frame({url: /\/(explorer|file-types)\.html/});
      const status = () => explorer.locator("#ex-status").innerText();
      const settled = async crumb => {
        await explorer.locator(".ex-crumb-current", {hasText: crumb}).waitFor();
        await explorer.locator("#ex-list[aria-busy=false]").waitFor();
      };
      await explorer.locator("#ex-list li", {hasText: "Workspace files"}).click();
      await settled("Workspace files");
      if (await status() !== "1 folder, 1 file") fail("Workspace files status: " + await status());
      await explorer.locator("#ex-list li", {hasText: "Analysis"}).click();
      await settled("Analysis");
      if (await status() !== "0 folders, 1 file") fail("Analysis status: " + await status());
      const kind = await explorer.locator(".ex-entry-kind").evaluate(node =>
        ({text: node.textContent, title: node.title, clipped: node.scrollWidth > node.clientWidth}));
      if (kind.text !== "Computational notebook" || kind.title !== kind.text) fail("Type cell: " + JSON.stringify(kind));
      if (width >= 1280 && kind.clipped) fail(`The Type column clips "${kind.text}" at ${width}`);

      await explorer.getByRole("link", {name: "File types"}).click();
      await explorer.locator("#ft-types tr").first().waitFor();
      await frame().waitForFunction(() => [...document.images].every(image => image.complete));
      const length = await page.evaluate(() => history.length);
      await explorer.getByRole("link", {name: "Back to Explorer"}).click();
      await settled("Analysis");
      if (await frame().evaluate(() => navigation.activation.navigationType) !== "traverse") fail("Back to Explorer did not return through history");
      if (await page.evaluate(() => history.length) !== length) fail("Back to Explorer added history");

      await explorer.locator("#ex-back").click();
      await settled("Workspace files");
      await explorer.locator("#ex-list li", {hasText: "plate.csv"}).click();
      const modified = explorer.locator("#ex-preview dt", {hasText: "Modified"}).locator("xpath=following-sibling::dd[1]");
      await modified.waitFor();
      if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(await modified.innerText())) fail("Preview time: " + await modified.innerText());
      await explorer.locator("#ex-back").click();
      await settled("Demo workspace");
      if (!await explorer.locator("#ex-back").isDisabled() || await frame().evaluate(() => document.activeElement.id) !== "ex-list")
        fail("A disabled Back button kept focus");

      await checkLauncherFilters(page);
      await page.getByRole("button", {name: "New tab", exact: true}).click();
      await page.locator("#desk-find").fill("Supply");
      await page.locator(".desk-result").first().waitFor();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.title.startsWith("Supply inventory"));
      const focused = await page.evaluate(() => [document.activeElement.getAttribute("role"), document.activeElement.innerText]);
      if (focused.join("|") !== "tab|Supply inventory") fail("Launcher choice left focus on " + focused.join("|"));
    } finally {
      await context.close();
    }
  }
  if (errors.length) fail(errors.join("\n"));
  return "ok";
}
