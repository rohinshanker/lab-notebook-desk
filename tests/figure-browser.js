// Run through the repository's Playwright CLI smoke harness against the real desk.
async (driver, base, directory) => {
  const errors = [];
  for (const width of [1280, 375]) {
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
  if (errors.length) throw Error(errors.join("\n"));
  return "ok";
}
