// Desk shell, Explorer and File types checks, run through browser_smoke.py
// against the real desk. The workspace holds the record "Supply inventory"
// and the files Analysis/notebook.ipynb and plate.csv. `sizes` lists the
// [width, height] viewports this run-code call checks.
async (driver, base, sizes) => {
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
