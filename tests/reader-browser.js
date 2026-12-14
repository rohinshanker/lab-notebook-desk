// Reader checks, run through browser_smoke.py against the real desk. The
// workspace holds the invented records "Bench diary" (etr_DemoLog, three dated
// days with headings), "Assay protocol" (prt_DemoAssay, linking to the diary)
// and "Supply inventory" (etr_Demo, one day). `part` names the checks of this
// run-code call: "calculator", "solution", "back", "outline", "search",
// "protocols" or "linked".
async (driver, base, part) => {
  const errors = [];
  const SEARCH_PAUSE_MS = 250; // the reader's SEARCH_DELAY_MS
  const fail = message => { throw Error(message); };
  const expect = (actual, expected, what) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) fail(`${what}: ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  };
  const open = async ({width = 1280, height = 800, touch = false, locale = "en-US"} = {}) => {
    const context = await driver.context().browser().newContext({viewport: {width, height}, hasTouch: touch, isMobile: touch, locale, acceptDownloads: true});
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    // A status the test asks for on purpose (404, 400, 500) is logged as a failed load.
    page.on("console", message => message.type() === "error" && !/status of (404|400|500)/.test(message.text()) && errors.push(message.text()));
    return {context, page};
  };
  const reader = async (page, hash) => {
    await page.goto(base + "/reader.html" + hash);
    await page.locator("#doc[aria-busy=false]").waitFor();
  };
  /** Whether the element `selector` lies wholly inside the reader sidebar. */
  const inPane = (view, selector) => view.evaluate(s => {
    const pane = document.getElementById("library").getBoundingClientRect();
    const box = document.querySelector(s).getBoundingClientRect();
    return box.height > 0 && box.top >= pane.top && box.bottom <= pane.bottom;
  }, selector);
  /** Whether `row` lies wholly inside the list `list` scrolls it within, to a pixel. */
  const insideList = (view, list, row) => view.evaluate(([l, r]) => {
    const box = document.querySelector(r).getBoundingClientRect();
    const bounds = document.querySelector(l).getBoundingClientRect();
    return box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1;
  }, [list, row]);
  const showing = (view, title) => view.locator("#doc-title", {hasText: title}).waitFor();
  const selection = (view, id) => view.locator("#" + id).evaluate(n => [n.selectionStart, n.selectionEnd, n.value.length]);

  /** The Convert and Stock dilution fields read a comma, say how, and select on focus. */
  const calculator = async (view, press) => {
    await view.locator("#calc-tab-convert").click();
    await view.fill("#unit-value", "1,5");
    expect(await view.locator("#unit-result").textContent(), "0.0015 L", "a decimal comma");
    expect(await view.locator("#unit-formula").innerText(), "1.5 mL ÷ 1,000 = 0.0015 L\n1 L = 1,000 mL", "the formula shows the input with a point");
    expect(await view.locator("#unit-value-hint").innerText(), "Read as 1.5", "the reading beside the field");
    expect(await view.locator("#calc-status").textContent(), "Value: Read as 1.5", "the announced reading");
    await view.fill("#unit-value", "1,000.5");
    expect(await view.locator("#unit-value-hint").innerText(), "Read as 1000.5", "a pasted grouped number");
    await view.fill("#unit-value", "1.234,5");
    expect([await view.locator("#unit-value-hint").innerText(), await view.locator("#unit-value").getAttribute("aria-invalid")],
      ["Enter a number like 2.5 or 1e-3", "true"], "a point group with a decimal comma is refused");
    await view.fill("#unit-value", "250");
    await view.locator("#unit-family").focus();
    await press(view.locator("#unit-value"));
    await view.waitForTimeout(50);
    expect(await selection(view, "unit-value"), [0, 3, 3], "focus by pointer selects the entry");
    await view.keyboard.type("75");
    expect(await view.locator("#unit-value").inputValue(), "75", "typing replaces the entry");
    await view.locator("#calc-tab-stock").click();
    await view.fill("#stock-strength", "1");
    await view.fill("#final-strength", "1,5");
    expect([await view.locator("#final-strength-hint").innerText(), await view.locator("#calc-status").textContent()],
      ["Use at most the stock strength. Read as 1.5", "Final strength: Read as 1.5"], "a problem never hides a comma's reading");
    await view.fill("#stock-strength", "50");
    await view.fill("#final-strength", "1");
    await view.fill("#total-volume", "12,5");
    expect(await view.locator("#total-volume-hint").innerText(), "Read as 12.5", "a dilution field's reading");
    expect((await view.locator("#stock-output").innerText()).split("\n")[0], "= 250 µL of 50× stock", "the dilution reads the comma");
    await view.locator("#calc-tab-convert").click();
  };

  /** Make solution: a dry solute's final volume, then solvent or a second solution added to a sample. */
  const solution = async view => {
    const result = () => view.locator("#solution-result").innerText();
    const unit = (id, value) => view.selectOption("#" + id + "-unit", value);
    expect(await view.getByRole("tab", {selected: true}).innerText(), "Make solution", "the tab shown first");
    expect(await result(), "80 µL", "4 µg at 50 ng/µL");
    await view.locator("#solution-steps summary").click();
    expect(await view.locator("#solution-formula").innerText(), "Read: solute 4 µg, target 50 ng/µL\n0.000004 g ÷ 0.05 g/L = 80 µL", "the arithmetic, inputs as read");
    await view.fill("#solute", "4,0");
    expect([await result(), await view.locator("#solute-hint").innerText(), await view.locator("#calc-status").textContent()],
      ["80 µL", "Read as 4", "Solute amount: Read as 4"], "a decimal comma in a solution field");
    await view.fill("#solute", "4");
    expect(await view.locator("#solute-hint").isHidden(), true, "no reading without a comma");
    await view.getByLabel("Existing solution", {exact: true}).check();
    expect(await result(), "40 µL", "solvent to add to 40 µL at 100 ng/µL");
    expect(/Final volume 80 µL/.test(await view.locator("#solution-detail").innerText()), true, "the final volume beside the answer");
    await view.locator("#mix").check();
    expect(await result(), "50 µL", "a second solution at 10 ng/µL");
    await view.fill("#target", "110");
    expect(/between the two concentrations/.test(await result()), true, "an unreachable target is refused in words");
    expect(await view.locator("#solution-steps").isVisible(), false, "no arithmetic beside a refusal");
    await view.locator("#mix").uncheck();
    await unit("starting", "mM");
    await unit("target", "µM");
    expect(await view.locator("#target-unit option[value='ng/µL']").count(), 0, "a molar start offers molar targets only");
    await view.fill("#starting", "1");
    await view.fill("#target", "500");
    expect(await result(), "40 µL", "1 mM to 500 µM");
    await view.getByLabel("Dry solute", {exact: true}).check();
    expect(await view.locator("#mw").isVisible(), true, "mass to molar asks for the molecular weight");
    await view.fill("#mw", "100");
    expect(await result(), "80 µL", "with a molecular weight of 100");
    await unit("target", "ng/µL");
    await view.fill("#target", "50");
    expect([await result(), await view.locator("#mw").isVisible()], ["80 µL", false], "mass to mass needs no molecular weight");
  };

  try {
    if (part === "calculator") {
      for (const touch of [false, true]) {
        const {context, page} = await open(touch ? {width: 375, height: 812, touch} : {});
        await reader(page, "#doc/etr_DemoLog");
        await page.locator("#units-toggle").click();
        await calculator(page, touch ? locator => locator.tap() : locator => locator.click());
        if (!touch) {
          const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#download").click()]);
          // run-code has no module loader, so the file is read through Playwright's stream.
          const stream = await download.createReadStream();
          stream.setEncoding("utf8");
          let html = "";
          for await (const chunk of stream) html += chunk;
          const offline = await driver.context().browser().newContext({offline: true});
          const view = await offline.newPage();
          view.on("pageerror", error => errors.push("offline: " + error.message));
          await view.setContent(html);
          await calculator(view, locator => locator.click());
          expect(await view.locator("#back, #outline, #search").count(), 0, "the saved copy has no Back, Outline or search");
          await offline.close();
        }
        await context.close();
      }
      for (const [locale, reading] of [["en-US", "Read as 1234"], ["de-DE", "Read as 1.234"]]) {
        const {context, page} = await open({locale});
        await reader(page, "#doc/etr_DemoLog");
        await page.locator("#units-toggle").click();
        await page.locator("#calc-tab-convert").click();
        await page.fill("#unit-value", "1,234");
        expect(await page.locator("#calc-status").textContent(), "Value: " + reading, `"1,234" in ${locale}`);
        await page.locator("#calc-tab-stock").click();
        await page.fill("#stock-strength", "1");
        await page.fill("#final-strength", "1,234");
        expect(await page.locator("#final-strength-hint").innerText(), "Use at most the stock strength. " + reading, `a problem keeps the reading in ${locale}`);
        await context.close();
      }
    } else if (part === "solution") {
      const {context, page} = await open();
      await reader(page, "#doc/etr_DemoLog");
      await page.locator("#units-toggle").click();
      expect(await page.evaluate(() => document.activeElement.id), "solute", "opening focuses the first solution field");
      expect(await page.getByRole("tab").allInnerTexts(), ["Convert units", "Stock dilution", "Make solution"], "the three tabs");
      await solution(page);
      const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#download").click()]);
      const stream = await download.createReadStream();
      stream.setEncoding("utf8");
      let html = "";
      for await (const chunk of stream) html += chunk;
      const offline = await driver.context().browser().newContext({offline: true});
      const view = await offline.newPage();
      view.on("pageerror", error => errors.push("offline: " + error.message));
      await view.setContent(html);
      await solution(view);
      await offline.close();
      // The window and its three tabs fit a tablet, a short landscape phone and a small phone.
      await page.reload();
      await page.locator("#doc[aria-busy=false]").waitFor();
      await page.locator("#units-toggle").click();
      await page.getByLabel("Existing solution", {exact: true}).check();
      await page.locator("#mix").check();
      for (const [width, height] of [[600, 780], [840, 390], [375, 667]]) {
        await page.setViewportSize({width, height});
        const box = await page.locator("#units").boundingBox();
        expect([box.x >= 0 && box.y >= 0, box.width <= 438 && box.x + box.width <= width, box.y + box.height <= height],
          [true, true, true], `the calculator window fits ${width}x${height}`);
        const tabs = await page.getByRole("tab").evaluateAll(items => items.map(tab => {
          const {width, bottom} = tab.getBoundingClientRect();
          return [Math.round(width), Math.round(bottom)];
        }));
        expect([tabs[1], tabs[2]], [tabs[0], tabs[0]], `equal tabs at ${width}x${height}`);
        expect(await page.locator("#solution-result").innerText(), "50 µL", `the answer shows at ${width}x${height}`);
      }
      await context.close();
      const phone = await open({width: 375, height: 812, touch: true});
      await reader(phone.page, "#doc/etr_DemoLog");
      await phone.page.locator("#units-toggle").tap();
      expect([await phone.page.getByRole("tab", {selected: true}).innerText(), await phone.page.locator("#solution-result").innerText()],
        ["Make solution", "80 µL"], "the phone opens on Make solution");
      await phone.page.getByLabel("Existing solution", {exact: true}).tap();
      expect(await phone.page.locator("#solution-result").innerText(), "40 µL", "a tapped choice recalculates");
      const fields = await phone.page.locator(".solution-field input:visible, .solution-field select:visible").evaluateAll(items =>
        items.map(item => [Math.round(item.getBoundingClientRect().height) >= 32, getComputedStyle(item).fontSize]));
      expect(fields, Array(6).fill([true, "16px"]), "touch fields and unit menus are 32 px tall with 16 px text");
      expect(await phone.page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, "no sideways scroll on the phone");
      await phone.context.close();
    } else if (part === "back") {
      const {context, page} = await open({width: 1280, height: 500});
      await page.goto(base + "/#doc/prt_DemoAssay");
      const tab = page.frameLocator("iframe[src*=reader]");
      const frame = () => page.frames().find(f => f.url().includes("reader.html"));
      const back = tab.locator("#back");
      await showing(tab, "Assay protocol");
      expect([await back.isVisible(), await back.isDisabled(), await back.getAttribute("aria-label")], [true, true, "Back"], "Back on the first record");
      const link = tab.locator(".doc-ref", {hasText: "Bench diary"}).last();
      await link.scrollIntoViewIfNeeded();
      const place = await frame().evaluate(() => document.getElementById("doc").scrollTop);
      await link.click();
      await showing(tab, "Bench diary");
      expect([await back.isDisabled(), await back.getAttribute("aria-label")], [false, "Back to Assay protocol"], "Back after a link");
      await back.click();
      await showing(tab, "Assay protocol");
      expect(await frame().evaluate(() => document.getElementById("doc").scrollTop), place, "Back returns to the place it was left");
      expect(await back.isDisabled(), true, "nowhere further back");
      expect(await page.locator("[role=tab]").count(), 3, "Back stays in its tab");
      await reader(page, "#doc/etr_DemoLog");
      expect(await page.locator("#back").isHidden(), true, "the standalone reader leaves Back to the browser");
      await context.close();
    } else if (part === "outline") {
      for (const [width, height, touch] of [[1280, 800, false], [375, 812, true]]) {
        const {context, page} = await open({width, height, touch});
        await reader(page, "#doc/etr_DemoLog");
        if (touch) await page.locator("#library-toggle").tap();
        const items = page.locator("#outline-list .outline-link");
        expect(await items.allInnerTexts(), ["2026-02-01 · Setup", "Harvest", "2026-02-02 · Growth", "Plates", "2026-02-03"], "the diary's outline");
        const item = items.nth(3);
        touch ? await item.tap() : await item.click();
        expect(await page.evaluate(() => document.activeElement.textContent.trim()), "Plates", "focus moves to the section");
        expect(await page.locator('#outline-list [aria-current="location"]').allInnerTexts(), ["Plates"], "the chosen section is current");
        if (touch) expect(await page.locator("#library").isHidden(), true, "the drawer closes first");
        await page.evaluate(() => (location.hash = "#doc/etr_Demo"));
        await showing(page, "Supply inventory");
        expect(await page.locator("#outline").isHidden(), true, "a one-day record has no outline");
        await context.close();
      }
    } else if (part === "search") {
      const {context, page} = await open();
      await reader(page, "#doc/etr_Demo");
      const heading = () => page.locator("#results-heading").innerText();
      await page.fill("#search", "band observed");
      await page.waitForFunction(() => document.getElementById("results-heading").textContent === "1 match");
      expect(await page.locator(".result-where").allInnerTexts(), ["Bench diary"], "the server finds a record not yet opened");
      expect(await page.locator(".result-text mark").allInnerTexts(), ["Band", "observed"], "marked matches");
      await page.locator(".result-link").click();
      await page.waitForFunction(() => document.activeElement?.closest(".line")?.textContent.includes("Band at 3 kb"));
      const answer = () => page.waitForResponse(response => response.url().includes("/api/search?"));
      const shown = text => page.waitForFunction(t => document.getElementById("results-heading").textContent === t, text);
      // A result focused before a late answer keeps focus on its record's hit, and Enter opens it.
      // A fresh page has loaded only the inventory, so "assay" matches the protocol's title alone until the answer.
      await page.goto("about:blank");
      await reader(page, "#doc/etr_Demo");
      await page.route("**/api/search?**", async route => {
        await page.waitForTimeout(500);
        await route.continue();
      });
      await page.fill("#search", "assay");
      await shown("1 match");
      await page.locator(".result-link", {hasText: "Assay protocol"}).focus();
      await shown("2 matches");
      expect(await page.evaluate(() => document.activeElement.dataset.doc), "prt_DemoAssay", "focus stays on the record's hit");
      await page.keyboard.press("Enter");
      await showing(page, "Assay protocol");
      await page.unroute("**/api/search?**");
      // An answer that looks like the title match keeps the focused link, which then opens at the match.
      await page.goto("about:blank");
      await reader(page, "#doc/etr_Demo");
      await page.route("**/api/search?**", async route => {
        await page.waitForTimeout(500);
        await route.fulfill({contentType: "application/json", body: JSON.stringify({query: "bench diary", total: 1, truncated: false,
          hits: [{id: "etr_DemoLog", title: "Bench diary", kind: "Note", snippets: []}]})});
      });
      await page.fill("#search", "bench diary");
      const diary = page.locator(".result-link", {hasText: "Bench diary"});
      await diary.focus();
      await diary.evaluate(node => (node.marked = true));
      const listed = await page.locator("#results").innerHTML();
      await answer();
      await page.waitForTimeout(100);
      expect([await page.locator("#results").innerHTML() === listed, await page.evaluate(() => document.activeElement.marked)], [true, true],
        "the same-looking answer keeps the focused link");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.closest(".line")?.textContent.includes("Bench wiped down"));
      await page.unroute("**/api/search?**");
      // An answer the reader cannot route falls back quietly; an oversized one is cut.
      const fulfil = hit => page.route("**/api/search?**", route => route.fulfill({contentType: "application/json",
        body: JSON.stringify({query: "x", hits: [hit], total: 1, truncated: false})}));
      await fulfil({id: "\ud800", title: "Broken", kind: "Note", snippets: []});
      await Promise.all([answer(), page.fill("#search", "broken id")]);
      expect([await heading(), await page.locator(".result-link").count()], ["No matches", 0], "an unroutable id");
      await page.unroute("**/api/search?**");
      await fulfil({id: "etr_DemoLog", title: "Bench diary", kind: "Note", snippets: [Array(150000).fill({text: "ab", match: true})]});
      await page.fill("#search", "oversized");
      await page.waitForFunction(() => document.querySelectorAll(".result-text mark").length === 200);
      await page.unroute("**/api/search?**");
      // A 404 means an old server, which ends server search for the page, so it comes last.
      for (const [status, wanted] of [[500, "Search of all records failed. Titles and opened records: no matches"], [400, "No matches"], [404, "No matches"]]) {
        await page.route("**/api/search?**", route => route.fulfill({status, contentType: "application/json", body: "{}"}));
        await Promise.all([answer(), page.fill("#search", `absent words ${status}`)]);
        await shown(wanted);
        await page.unroute("**/api/search?**");
      }
      const asked = [];
      page.on("request", request => request.url().includes("/api/search?") && asked.push(request.url()));
      await page.fill("#search", "after the old server");
      await page.waitForTimeout(SEARCH_PAUSE_MS * 3);
      expect(asked, [], "after a 404 the page asks no more");
      await context.close();
    } else if (part === "linked") {
      // Thirty invented incoming links scroll inside Linked Entries' 40vh cap.
      const linkedFrom = Array.from({length: 30}, (_, i) => ({id: `etr_Many${i}`, title: `Invented source ${String(i).padStart(2, "0")}`, kind: "Note"}));
      const {context, page} = await open();
      await page.route("**/api/document?id=etr_Demo", async route => {
        const body = await (await route.fetch()).json();
        await route.fulfill({json: {...body, linkedFrom}});
      });
      await reader(page, "#doc/etr_Demo");
      expect(await page.locator("#linked-toggle").innerText(), "Linked Entries (30)", "thirty incoming links");
      expect(await page.locator("#linked-list").evaluate(n => [n.scrollHeight > n.clientHeight, n.clientHeight <= innerHeight * 0.4 + 1]),
        [true, true], "a long list scrolls inside its 40vh cap");
      expect(await inPane(page, "#library > .pane-heading"), true, "the Library heading stays in view");
      await page.locator("#linked-list a").last().focus();
      expect([await inPane(page, "#linked-list li:last-child a"), await insideList(page, "#linked-list", "#linked-list li:last-child a")],
        [true, true], "keyboard focus scrolls the row into the list");
      await page.fill("#search", "bench diary");
      expect(await inPane(page, "#result-list li"), true, "a search result stays in view");
      await context.close();
    } else if (part === "protocols") {
      const {context, page} = await open();
      await page.goto(base + "/#protocols");
      const tab = page.frameLocator("iframe[src*=reader]");
      await tab.locator("#protocol-list a").first().waitFor();
      expect([await tab.locator("#protocols-toggle").innerText(), await tab.locator("#protocol-list li").allInnerTexts()],
        ["Protocols (1)", ["Assay protocol"]], "every active protocol");
      expect(new URL(page.url()).hash, "#protocols", "the desk keeps the shareable address");
      // Reopening the link on its reused tab, left mid-search, shows the list afresh.
      await tab.locator("#search").fill("bench diary");
      await page.getByRole("tab", {name: "Explorer", exact: true}).click();
      await page.evaluate(() => (location.hash = "#protocols"));
      await tab.locator("#protocol-group:not([hidden])").waitFor();
      expect([await page.locator("[role=tab]").count(), await tab.locator("#search").inputValue()], [3, ""], "the reused tab drops its search");
      await tab.locator("#protocol-list a").click();
      await showing(tab, "Assay protocol");
      expect([new URL(page.url()).hash, await page.locator("[role=tab]").count()], ["#doc/prt_DemoAssay", 3], "a row opens in the same tab");
      // Invented protocols added to, or every protocol removed from, the real library answer.
      const extra = Array.from({length: 35}, (_, i) => ({id: `prt_Many${i}`, title: `Invented step list ${String(i).padStart(2, "0")}`, kind: "Protocol"}));
      let reshape = index => [...index, ...extra];
      await page.route("**/api/library", async route => {
        const body = await (await route.fetch()).json();
        await route.fulfill({json: {...body, index: reshape(body.index)}});
      });
      await reader(page, "#protocols");
      expect([await page.locator("#doc .message h2").innerText(), await page.evaluate(() => document.activeElement.id)],
        ["Protocols", "protocols-toggle"], "#protocols opens no record and focuses the group");
      expect(await page.locator("#protocol-list li").count(), 36, "thirty-six protocols");
      expect(await page.locator("#protocol-list").evaluate(n => [n.scrollHeight > n.clientHeight, n.clientHeight <= innerHeight * 0.3 + 1]),
        [true, true], "a long list scrolls inside its 30vh cap");
      await page.locator("#protocol-list a").last().focus();
      expect(await insideList(page, "#protocol-list", "#protocol-list li:last-child a"), true, "keyboard focus scrolls the row into the list");
      await page.fill("#search", "bench diary");
      expect([await page.locator("#protocol-group").isHidden(), await inPane(page, "#result-list li")], [true, true], "search results take the group's place");
      reshape = index => index.filter(header => header.kind !== "Protocol");
      await page.goto("about:blank");
      await reader(page, "#protocols");
      expect([await page.locator("#protocol-list li").allInnerTexts(), await page.locator("#doc .message p").innerText()],
        [["No saved protocols."], "No active protocols are saved."], "a library without protocols says so");
      // A saved collapse holds on a cold load; the stable link expands the group.
      const cold = async hash => {
        await page.goto("about:blank");
        await reader(page, hash);
        return page.locator("#protocols-toggle").getAttribute("aria-expanded");
      };
      await page.locator("#protocols-toggle").click();
      expect([await cold(""), await cold("#protocols")], ["false", "true"], "collapse holds; #protocols expands");
      await context.close();
      // A phone reaches a protocol in two taps from a cold load, and #protocols opens the drawer on the list.
      const phone = await open({width: 375, height: 812, touch: true});
      await reader(phone.page, "#doc/etr_DemoLog");
      await phone.page.locator("#library-toggle").tap();
      expect(await inPane(phone.page, "#protocol-list li:first-child a"), true, "the first protocol shows in the drawer");
      await phone.page.locator("#protocol-list a").first().tap();
      await showing(phone.page, "Assay protocol");
      expect(await phone.page.locator("#library").isHidden(), true, "the drawer closes on a row");
      await phone.page.goto("about:blank");
      await reader(phone.page, "#protocols");
      expect([await phone.page.locator("#library").isVisible(), await inPane(phone.page, "#protocol-list li:first-child a")], [true, true], "#protocols opens the drawer");
      // In the desk, reopening the link on its reused tab reopens a drawer that was closed.
      await phone.page.goto(base + "/#protocols");
      const phoneTab = phone.page.frameLocator("iframe[src*=reader]");
      await phoneTab.locator("#protocol-list a").first().waitFor();
      await phoneTab.locator("#protocols-toggle").focus();
      await phone.page.keyboard.press("Escape");
      expect(await phoneTab.locator("#library").isHidden(), true, "the drawer is closed");
      await phone.page.getByRole("tab", {name: "Explorer", exact: true}).tap();
      await phone.page.evaluate(() => (location.hash = "#protocols"));
      await phoneTab.locator("#library").waitFor();
      expect(await phone.page.locator("iframe[src*=reader]").count(), 1, "the reader tab is reused");
      await phone.context.close();
    } else {
      fail("Unknown reader check part: " + JSON.stringify(part));
    }
  } finally {
    if (errors.length) fail("Page errors: " + errors.join(" | "));
  }
  return "ok";
}
