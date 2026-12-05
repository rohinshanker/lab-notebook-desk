// Tab reorder checks, run through browser_smoke.py against the real desk. The
// workspace holds one record (etr_Demo); further reader tabs show "Document
// not found", so tabs are told apart by the record their frame opened.
// `part` is "mouse", "keys" or "touch"; each part is one run-code call within
// its time limit. "touch" sends a finger through Chromium's own touch input.
async (driver, base, part) => {
  const errors = [];
  const fail = message => { throw Error(message); };
  const SIZES = {mouse: [1280, 800, false], keys: [700, 800, false], touch: [768, 1024, true]};
  if (!SIZES[part]) fail("Unknown tab reorder check part: " + JSON.stringify(part));
  const [width, height, touch] = SIZES[part];
  const PINNED = ["Explorer", "Figure Creator"];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  /** Each tab's record ID (or its label for pinned tabs) with its box, strip first, and what the drag left behind. */
  const state = page => page.evaluate(() => {
    const strip = document.getElementById("desk-tabs");
    const tabs = [...strip.querySelectorAll(".desk-tab")].map(tab => {
      const button = tab.querySelector("[role=tab]");
      const src = document.getElementById(button.getAttribute("aria-controls")).querySelector("iframe").getAttribute("src") || "";
      const box = tab.getBoundingClientRect();
      return {
        name: src.includes("#doc/") ? decodeURIComponent(src.split("#doc/")[1]) : button.innerText.trim(), hidden: tab.hidden,
        x: box.left, y: box.top, width: box.width, height: box.height, active: button.getAttribute("aria-selected") === "true",
        held: tab.classList.contains("desk-tab-dragging"),
        shifted: Boolean(tab.style.getPropertyValue("--tab-drag")) || getComputedStyle(tab).transform !== "none",
      };
    });
    const shown = tabs.filter(tab => !tab.hidden);
    return {
      tabs, strip: shown.map(tab => tab.name), listed: tabs.filter(tab => tab.hidden).map(tab => tab.name),
      active: tabs.find(tab => tab.active).name, held: tabs.filter(tab => tab.held).map(tab => tab.name),
      shifted: tabs.filter(tab => tab.shifted).length, sideways: strip.scrollWidth - strip.clientWidth,
      apart: shown.slice(1).some((tab, i) => Math.abs(tab.x - (shown[i].x + shown[i].width)) > 0.5),
      page: [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight],
      status: document.getElementById("desk-status").textContent,
    };
  });
  const box = async (page, name) => (await state(page)).tabs.find(tab => tab.name === name) || fail("No tab shows " + name);
  const expect = async (page, why, strip, extra = {}) => {
    const now = await state(page);
    for (const [key, value] of Object.entries({strip, ...extra}))
      if (!same(now[key], value)) fail(`${why}: ${key} is ${JSON.stringify(now[key])}, not ${JSON.stringify(value)}`);
    return now;
  };
  /** Nothing held, shifted or overflowing, and the strip's tabs side by side. */
  const atRest = (page, why, strip, extra = {}) => expect(page, why, strip, {held: [], shifted: 0, sideways: 0, apart: false, page: [0, 0], ...extra});
  const open = async (page, missing) => {
    await page.goto(base + "/#doc/etr_Demo");
    await page.getByRole("tab", {name: "Supply inventory", selected: true}).waitFor();
    for (const id of missing) {
      await page.evaluate(h => (location.hash = h), "#doc/" + id);
      await page.waitForFunction(id => {
        const tab = document.querySelector("[role=tab][aria-selected=true]");
        return document.getElementById(tab.getAttribute("aria-controls")).querySelector("iframe").getAttribute("src").endsWith(id);
      }, id);
    }
  };
  /** Presses the mouse `at` px into `name`'s tab, at mid height; the button stays down. */
  const grab = async (page, name, at = 40) => {
    const tab = await box(page, name);
    await page.mouse.move(tab.x + at, tab.y + tab.height / 2);
    await page.mouse.down();
    return {x: tab.x + at, y: tab.y + tab.height / 2};
  };
  const saved = page => page.evaluate(() =>
    JSON.parse(sessionStorage.getItem(Object.keys(sessionStorage).find(key => key.endsWith("notebook-desk:tabs")))).map(tab => tab.url.split("#doc/")[1] || tab.kind));

  const context = await driver.context().browser().newContext({viewport: {width, height}, hasTouch: touch, isMobile: touch});
  const page = await context.newPage();
  // The missing records' 404s reach the console by design; page errors do not.
  page.on("pageerror", error => errors.push(error.message));
  try {
    if (part === "mouse") {
      await open(page, ["etr_Gone1", "etr_Gone2", "etr_Gone3"]);
      await atRest(page, "Opened in order", [...PINNED, "etr_Demo", "etr_Gone1", "etr_Gone2", "etr_Gone3"], {listed: []});

      // Far left: the held tab passes every closable tab and stops beside Figure Creator.
      let hold = await grab(page, "etr_Gone3");
      await page.mouse.move(0, hold.y, {steps: 10});
      let now = await expect(page, "Dragged to the far left", [...PINNED, "etr_Gone3", "etr_Demo", "etr_Gone1", "etr_Gone2"], {held: ["etr_Gone3"], sideways: 0});
      const pinned = now.tabs[1], held = now.tabs[2];
      if (Math.abs(held.x - (pinned.x + pinned.width)) > 0.5) fail("The held tab does not rest against the pinned tabs: " + JSON.stringify([pinned, held]));
      await page.mouse.up();
      await atRest(page, "Dropped at the far left", [...PINNED, "etr_Gone3", "etr_Demo", "etr_Gone1", "etr_Gone2"], {active: "etr_Gone3"});

      // By its icon, a pixel at a time as a hand moves (the browser must not drag the image itself), then with the
      // pointer over the tab's page: past one neighbour, and the held tab becomes the active one.
      const [demo, next] = [await box(page, "etr_Demo"), await box(page, "etr_Gone1")];
      hold = await grab(page, "etr_Demo", 12);
      for (let step = 1; step <= 12; step++) await page.mouse.move(hold.x + step, hold.y);
      await expect(page, "Dragged by its icon", [...PINNED, "etr_Gone3", "etr_Demo", "etr_Gone1", "etr_Gone2"], {held: ["etr_Demo"]});
      const crossing = next.x + next.width / 2 - demo.width + 12;
      await page.mouse.move(crossing - 2, hold.y, {steps: 4});
      await expect(page, "Short of the neighbour's middle", [...PINNED, "etr_Gone3", "etr_Demo", "etr_Gone1", "etr_Gone2"], {held: ["etr_Demo"], active: "etr_Demo"});
      await page.mouse.move(crossing - 2, hold.y + 300, {steps: 3});
      await page.mouse.move(crossing + 2, hold.y + 300);
      now = await expect(page, "Past the neighbour's middle", [...PINNED, "etr_Gone3", "etr_Gone1", "etr_Demo", "etr_Gone2"], {held: ["etr_Demo"]});
      if (Math.abs(now.tabs[4].x - (crossing + 2 - 12)) > 0.5) fail("The held tab is not under the pointer: " + JSON.stringify(now.tabs[4]));
      await page.mouse.up();
      const order = [...PINNED, "etr_Gone3", "etr_Gone1", "etr_Demo", "etr_Gone2"];
      await atRest(page, "Dropped over the page", order, {active: "etr_Demo"});
      if (!same(await saved(page), ["explorer", "figures", ...order.slice(2)])) fail("Saved order: " + JSON.stringify(await saved(page)));

      // A pinned tab does not drag, a short press is a click, and a press on X dragged away closes nothing.
      hold = await grab(page, "Figure Creator", 20);
      await page.mouse.move(hold.x + 400, hold.y, {steps: 6});
      await expect(page, "Dragging a pinned tab", order, {held: []});
      await page.mouse.up();
      hold = await grab(page, "etr_Gone1");
      await page.mouse.move(hold.x + 3, hold.y + 2);
      await page.mouse.up();
      await atRest(page, "A short press", order, {active: "etr_Gone1"});
      const close = await page.locator(".desk-tab-close").nth(2).boundingBox();
      await page.mouse.move(close.x + close.width / 2, close.y + close.height / 2);
      await page.mouse.down();
      await page.mouse.move(close.x - 80, close.y + close.height / 2, {steps: 4});
      await expect(page, "A press on X dragged away", order, {held: []});
      await page.mouse.up();
      await atRest(page, "A press on X released elsewhere", order, {active: "etr_Gone1"});

      // Refresh keeps the order: the one real record is still fifth.
      await page.reload();
      await page.getByRole("tab", {selected: true}).waitFor();
      const labels = await page.locator(".desk-tab-label").allInnerTexts();
      if (labels.length !== 6 || labels.indexOf("Supply inventory") !== 4) fail("Refresh changed the order: " + JSON.stringify(labels));
    }

    if (part === "keys") {
      await open(page, ["etr_Gone1", "etr_Gone2", "etr_Gone3", "etr_Gone4", "etr_Gone5", "etr_Gone6"]);
      const start = await state(page);
      const movable = start.strip.slice(2), listed = start.listed;
      if (movable.length < 2 || !listed.length || start.active !== "etr_Gone6") fail("700px should hold two or more closable tabs and a list: " + JSON.stringify(start));
      const count = start.strip.length;
      const order = () => [...PINNED, ...movable];
      const keys = await page.locator(".desk-tab [role=tab]").evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-keyshortcuts")));
      if (!same(keys, [null, null, ...start.tabs.slice(2).map(() => "Delete Shift+ArrowLeft Shift+ArrowRight")])) fail("Key shortcuts: " + JSON.stringify(keys));
      if (await page.getByRole("status").count() !== 1) fail("The move announcement is not one status region");

      // Shift+Arrow moves the focused tab one place, says where, and stops at the strip's end and at the pinned tabs.
      await page.getByRole("tab", {selected: true}).focus();
      await page.keyboard.press("Shift+ArrowRight");
      await atRest(page, "Shift+ArrowRight at the strip's end", order(), {listed, status: "", active: "etr_Gone6"});
      for (let at = count - 1; at > 2; at--) {
        await page.keyboard.press("Shift+ArrowLeft");
        movable.splice(at - 3, 2, movable[at - 2], movable[at - 3]);
        const now = await atRest(page, "Shift+ArrowLeft", order(), {listed, active: "etr_Gone6"});
        if (!new RegExp(` moved to position ${at} of ${count}$`).test(now.status)) fail("Announcement: " + now.status);
        if (!same(await saved(page), ["explorer", "figures", ...movable, ...listed])) fail("Saved order after a key move: " + JSON.stringify(await saved(page)));
      }
      const said = (await state(page)).status;
      await page.keyboard.press("Shift+ArrowLeft");
      await atRest(page, "Shift+ArrowLeft beside the pinned tabs", order(), {listed, status: said});
      if (await page.evaluate(() => document.activeElement.getAttribute("aria-selected")) !== "true") fail("A moved tab lost focus");
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+ArrowRight");
      await atRest(page, "Shift+ArrowRight on Explorer", order(), {listed, active: "Explorer", status: said});

      // A drag stops at the strip's last place, short of the overflow and New tab buttons; the list keeps its order.
      const hold = await grab(page, "etr_Gone6");
      await page.mouse.move(width, hold.y, {steps: 10});
      movable.push(movable.shift());
      await expect(page, "Dragged to the strip's end", order(), {listed, held: ["etr_Gone6"], sideways: 0, page: [0, 0]});
      await page.mouse.up();
      await atRest(page, "Dropped at the strip's end", order(), {listed, active: "etr_Gone6"});
      for (const id of ["desk-more-list", "desk-launcher"]) if (!(await page.locator("#" + id).isHidden())) fail("The drag opened #" + id);
    }

    if (part === "touch") {
      await open(page, ["etr_Gone1", "etr_Gone2"]);
      const order = [...PINNED, "etr_Demo", "etr_Gone1", "etr_Gone2"];
      await atRest(page, "Opened in order", order, {listed: []});
      const cdp = await context.newCDPSession(page);
      const finger = (type, x, y) => cdp.send("Input.dispatchTouchEvent", {type, touchPoints: type === "touchEnd" ? [] : [{x, y}]});
      const [demo, next] = [await box(page, "etr_Demo"), await box(page, "etr_Gone1")];
      const y = demo.y + demo.height / 2;
      await finger("touchStart", demo.x + 30, y);
      for (let step = 1; step <= 8; step++) await finger("touchMove", demo.x + 30 + step * (next.width + 10) / 8, y + step);
      await expect(page, "A finger's sideways move", [...PINNED, "etr_Gone1", "etr_Demo", "etr_Gone2"], {held: ["etr_Demo"]});
      await finger("touchEnd");
      await atRest(page, "A finger's drop", [...PINNED, "etr_Gone1", "etr_Demo", "etr_Gone2"], {active: "etr_Demo"});
    }
  } finally {
    await context.close();
  }
  if (errors.length) fail(errors.join("\n"));
  return "ok";
}
