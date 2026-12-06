// Tab overflow list checks, run through browser_smoke.py against the real
// desk. The workspace holds one record (etr_Demo); further reader tabs show
// "Document not found", so tabs are told apart by the record their frame opened.
// `part` is a list of [width, height, touch] for the strip checks, or "presses"
// for the 600px press checks; each part is one run-code call within its time limit.
async (driver, base, part) => {
  const errors = [];
  const fail = message => { throw Error(message); };
  if (part !== "presses" && !(Array.isArray(part) && part.length)) fail("Unknown tab overflow check part: " + JSON.stringify(part));
  const MISSING = ["etr_Gone1", "etr_Gone2", "etr_Gone3", "etr_Gone4", "etr_Gone5", "etr_Gone6"];

  /** Strip and list as shown: each tab's record ID (or its label for pinned tabs). */
  const shown = page => page.evaluate(() => {
    const name = button => {
      const src = document.getElementById(button.getAttribute("aria-controls")).querySelector("iframe").getAttribute("src") || "";
      return src.includes("#doc/") ? decodeURIComponent(src.split("#doc/")[1]) : button.innerText.trim();
    };
    const more = document.getElementById("desk-more");
    return {
      strip: [...document.querySelectorAll(".desk-tab:not([hidden]) [role=tab]")].map(name),
      listed: [...document.querySelectorAll(".desk-tab[hidden] [role=tab]")].map(name),
      rows: document.querySelectorAll("#desk-more-rows .desk-more-row").length,
      more: more.hidden ? null : more.getAttribute("aria-label"),
      active: name(document.querySelector("[role=tab][aria-selected=true]")),
    };
  });
  const openAll = async page => {
    await page.goto(base + "/#doc/etr_Demo");
    await page.getByRole("tab", {name: "Supply inventory", selected: true}).waitFor();
    for (const id of MISSING) {
      await page.evaluate(h => (location.hash = h), "#doc/" + id);
      await page.waitForFunction(id => {
        const tab = document.querySelector("[role=tab][aria-selected=true]");
        return document.getElementById(tab.getAttribute("aria-controls")).querySelector("iframe").getAttribute("src").endsWith(id);
      }, id);
    }
    await page.waitForFunction(() => globalThis.notebookDesk.tabs.every(tab =>
      tab.kind !== "reader" || tab.frame.contentDocument?.getElementById("doc")?.getAttribute("aria-busy") === "false"));
  };

  for (const [width, height, touch] of Array.isArray(part) ? part : []) {
    const context = await driver.context().browser().newContext({viewport: {width, height}, hasTouch: touch, isMobile: touch});
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    try {
      await openAll(page);
      const state = await shown(page);
      const where = ` at ${width}x${height}: ${JSON.stringify(state)}`;
      if (state.strip[0] !== "Explorer" || state.strip[1] !== "Figure Creator") fail("Pinned tabs left the strip" + where);
      if (state.active !== "etr_Gone6" || state.strip.at(-1) !== "etr_Gone6") fail("The newest tab is not the strip's last" + where);
      if (state.listed.length !== state.rows) fail("The list and the hidden tabs disagree" + where);
      if (state.listed.length ? state.more !== `${state.listed.length} more open tab${state.listed.length === 1 ? "" : "s"}` : state.more !== null)
        fail("Overflow button name" + where);
      // Least recently used first: the list holds the oldest tabs, the last one to leave on top.
      const opened = ["etr_Demo", ...MISSING];
      if (JSON.stringify(state.listed) !== JSON.stringify(opened.slice(0, state.listed.length).reverse())) fail("List order" + where);
      const metrics = await page.evaluate(() => {
        const strip = document.getElementById("desk-tabs");
        const right = strip.getBoundingClientRect().right;
        return {
          sideways: strip.scrollWidth - strip.clientWidth,
          clipped: [...strip.querySelectorAll(".desk-tab:not([hidden])")].filter(tab => tab.getBoundingClientRect().right > right + 0.5).length,
          page: [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight],
        };
      });
      if (metrics.sideways || metrics.clipped || metrics.page[0] > 0 || metrics.page[1] > 0) fail("Strip or page overflow" + where + JSON.stringify(metrics));
      if (!state.listed.length) continue;

      // Choosing the bottom row (the oldest tab) brings it to the strip's end, active and focused.
      const more = page.locator("#desk-more");
      await more.click();
      const list = page.getByRole("dialog", {name: "More open tabs"});
      const box = await list.boundingBox();
      if (box.x < 0 || box.x + box.width > width || box.y + box.height > height) fail("The list leaves the viewport" + where);

      const longTitle = "Synthetic sequence ".repeat(12).trim();
      const hiddenTab = await page.evaluate(title => {
        const tab = globalThis.notebookDesk.tabs.find(tab => tab.item.hidden);
        tab.frame.contentDocument.title = title + " - Notebook Reader";
        return tab.button.id;
      }, longTitle);
      const longRow = list.locator(".desk-more-open", {hasText: longTitle});
      await longRow.waitFor();
      if (await longRow.getAttribute("title") !== longTitle) fail("Full title hint missing");
      const metricsLong = await longRow.evaluate(node => {
        const label = node.querySelector(".desk-more-label"), close = node.nextElementSibling;
        const range = document.createRange();
        range.setStart(label.firstChild, 0);
        range.setEnd(label.firstChild, 1);
        return {height: label.clientHeight, line: range.getBoundingClientRect().height,
          close: [close.offsetWidth, close.offsetHeight], clipped: label.scrollHeight > label.clientHeight};
      });
      if (metricsLong.height > 2 * metricsLong.line + 1 || metricsLong.close.some(n => n < 32))
        fail("Long title row geometry: " + JSON.stringify(metricsLong));
      await page.evaluate(id => { const tab = globalThis.notebookDesk.tabs.find(tab => tab.button.id === id); tab.frame.contentDocument.title = "Document not found - Notebook Reader"; }, hiddenTab);
      await list.locator(".desk-more-open").last().click();
      const chosen = await shown(page);
      if (chosen.active !== "etr_Demo" || chosen.strip.at(-1) !== "etr_Demo") fail("Chosen tab is not last and active: " + JSON.stringify(chosen));
      if (chosen.listed[0] !== state.strip[2]) fail("The least recently used strip tab is not on top of the list: " + JSON.stringify(chosen));
      if (await page.evaluate(() => document.activeElement.getAttribute("aria-selected")) !== "true") fail("Focus did not land on the chosen tab");

      // X in the list closes that tab only; the list stays open on the neighbouring row.
      await more.click();
      const count = chosen.listed.length;
      await list.locator(".desk-more-close").first().click();
      const closed = await shown(page);
      if (closed.listed.length !== count - 1 || closed.active !== "etr_Demo") fail("List X: " + JSON.stringify(closed));
      if (count > 1 && !(await page.evaluate(() => document.activeElement.classList.contains("desk-more-close")))) fail("List X left focus off the list");
      await page.keyboard.press("Escape");

      // Refresh keeps the order, the split and the active tab.
      await page.reload();
      await page.getByRole("tab", {name: "Supply inventory", selected: true}).waitFor();
      const after = await page.evaluate(() => [...document.querySelectorAll(".desk-tab")].map(tab => [tab.querySelector("[role=tab]").title, tab.hidden]));
      const before = await page.evaluate(() => JSON.parse(sessionStorage.getItem(Object.keys(sessionStorage).find(key => key.endsWith("notebook-desk:tabs")))).length);
      if (after.length !== before || after.filter(([, hidden]) => !hidden).length !== closed.strip.length) fail("Refresh changed the split: " + JSON.stringify(after));
    } finally {
      await context.close();
    }
  }
  // WebKit's mouse order, the measured floor, and a refused session-storage read.
  if (part === "presses") {
    const context = await driver.context().browser().newContext({viewport: {width: 600, height: 800}});
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      if (window === window.top) Storage.prototype.getItem = () => { throw new DOMException("refused", "SecurityError"); };
    });
    try {
      await openAll(page);
      const state = await shown(page);
      if (!state.listed.length) fail("600px should overflow: " + JSON.stringify(state));

      // Each tab's floor is the smaller of its natural width and --tab-min; the list's top tab does not fit beside the strip at its floor.
      const sizes = await page.evaluate(() => {
        const strip = document.getElementById("desk-tabs");
        const px = value => (value.endsWith("px") ? parseFloat(value) : NaN);
        const tabMin = px(getComputedStyle(strip).getPropertyValue("--tab-min").trim());
        const tabs = [...strip.querySelectorAll(".desk-tab")].map(tab => ({
          hidden: tab.hidden, natural: px(tab.style.getPropertyValue("--tab-natural")),
          floor: px(getComputedStyle(tab).minWidth), width: tab.getBoundingClientRect().width,
        }));
        const row = document.querySelector(".desk-strip"), style = getComputedStyle(row);
        const buttons = [...document.querySelectorAll("#desk-more:not([hidden]), #desk-new")];
        const room = row.getBoundingClientRect().width - 2 * parseFloat(style.paddingLeft) -
          buttons.reduce((sum, button) => sum + button.getBoundingClientRect().width + parseFloat(style.columnGap), 0);
        return {tabMin, tabs, room};
      });
      const visible = sizes.tabs.filter(tab => !tab.hidden);
      if (sizes.tabs.some(tab => !(Math.abs(tab.floor - Math.min(tab.natural, sizes.tabMin)) < 0.01)) || visible.some(tab => tab.width < tab.floor - 0.5))
        fail("Tab floors: " + JSON.stringify(sizes));
      const floors = visible.reduce((sum, tab) => sum + tab.floor, 0);
      if (floors > sizes.room + 0.5 || floors + sizes.tabs.find(tab => tab.hidden).floor <= sizes.room - 0.5) fail("Strip capacity: " + JSON.stringify(sizes));

      // WebKit: an uncancelled mousedown blurs the focused element and focuses nothing, even on a button.
      await page.evaluate(() => window.addEventListener("mousedown", event => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        document.activeElement.blur();
      }));
      await page.locator("#desk-more").click();
      const target = page.getByRole("dialog", {name: "More open tabs"}).locator(".desk-more-open").last();
      const box = await target.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(50);
      if (await page.evaluate(() => document.activeElement === document.body || document.getElementById("desk-more-list").hidden))
        fail("A press on a row in WebKit's order blurred the focused row or closed the list");
      await page.mouse.up();
      const chosen = await shown(page);
      if (chosen.active !== state.listed.at(-1) || chosen.strip.at(-1) !== chosen.active) fail("WebKit-order click did not choose the row: " + JSON.stringify(chosen));
      if (await page.evaluate(() => document.activeElement.getAttribute("aria-selected")) !== "true") fail("WebKit-order click left focus off the chosen tab");
    } finally {
      await context.close();
    }
  }
  // However a press on the list ends, Tab out of it closes it, at the step focus leaves.
  if (part === "presses") {
    const context = await driver.context().browser().newContext({viewport: {width: 600, height: 800}});
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    const pressOn = async (locator, options) => {
      const box = await locator.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down(options);
    };
    const tabAway = async why => {
      for (let step = 0; step < 12; step++) {
        await page.keyboard.press("Tab");
        const state = await page.evaluate(() => {
          const node = document.activeElement, button = document.getElementById("desk-more");
          return {inside: document.getElementById("desk-more-list").contains(node) || node === button,
            open: !document.getElementById("desk-more-list").hidden, expanded: button.getAttribute("aria-expanded")};
        });
        if (state.inside) continue;
        if (state.open || state.expanded !== "false") fail(why + ": " + JSON.stringify(state));
        return;
      }
      fail(why + ": Tab never left the list");
    };
    const more = page.locator("#desk-more");
    const last = page.getByRole("dialog", {name: "More open tabs"}).locator(".desk-more-row").last();
    try {
      await openAll(page);
      for (const button of ["right", "middle"]) {
        await more.click();
        await pressOn(last.locator(button === "right" ? ".desk-more-close" : ".desk-more-open"), {button});
        await page.mouse.up({button});
        await tabAway(button + "-click on a row, then Tab");
      }
      await more.click();
      await pressOn(last.locator(".desk-more-open"));
      await page.mouse.move(5, 790, {steps: 4});
      await page.mouse.up();
      await tabAway("A press on a row released outside the list, then Tab");
      await more.click();
      await last.locator(".desk-more-close").click();
      await tabAway("X closed a row's tab, then Tab from the next row");
    } finally {
      await context.close();
    }
  }
  if (errors.length) fail(errors.join("\n"));
  return "ok";
}
