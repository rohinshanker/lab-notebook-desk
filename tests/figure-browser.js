// Run through the repository's Playwright CLI smoke harness against the real desk.
async (page, base, directory) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  for (const width of [1280, 375]) {
    await page.setViewportSize({width, height: 860});
    await page.goto(base);
    const explorer = page.getByRole("tab", {name: "Explorer", exact: true});
    const creator = page.getByRole("tab", {name: "Figure Creator", exact: true});
    await explorer.waitFor();
    if (await explorer.getAttribute("aria-selected") !== "true" || await page.getByRole("tab").nth(1).textContent() !== "Figure Creator")
      throw Error("Explorer and Figure Creator must start pinned in order");
    await creator.click();
    await creator.press("Delete");
    await creator.click({button:"middle"});
    const frame = page.frameLocator('iframe[data-desk-frame="figures"]');
    const pick = frame.getByRole("link", { name: /PCR cycle/ });
    await pick.waitFor();
    await page.screenshot({path: directory + "/home-" + width + ".png"});
    await pick.click();
    await page.waitForURL("**/#figures/pcr-cycle");
    const name = frame.locator("#cy-name");
    await name.fill("Figure " + width);
    if (await frame.locator("#cy-steps li").count() === 0) {
      await frame.getByRole("button", {name:"Add temperature step"}).click();
      await frame.getByLabel("Temperature (°C)", {exact:true}).fill("20");
      await frame.getByLabel("Time (m:ss)", {exact:true}).fill("0:01");
      await frame.getByRole("button", {name:"Add GOTO"}).click();
      await frame.getByLabel("GOTO step", {exact:true}).fill("1");
      await frame.getByLabel("Extra repeats").fill("19");
    }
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
    await page.screenshot({path: directory + "/editor-" + width + ".png"});
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      frame.getByRole("button", {name:"Download PNG"}).click(),
    ]);
    if (download.suggestedFilename() !== "cycler-figure-" + width + ".png") throw Error("Unexpected PNG filename");
    await download.saveAs(directory + "/download-" + width + ".png");
    await frame.getByRole("link", {name:"All figure tools"}).click();
    await page.waitForURL("**/#figures");
    await pick.waitFor();
  }
  await page.goto(base + "/#cycler");
  await page.waitForURL("**/#figures/pcr-cycle");
  await page.frameLocator('iframe[data-desk-frame="figures"]').getByText("= 20 passes total").waitFor();
  if (errors.length) throw Error(errors.join("\n"));
  return "ok";
}
