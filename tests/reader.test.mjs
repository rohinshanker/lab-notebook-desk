import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  benchlingUrl, buildOfflineHtml, CALCULATOR_HTML, commaReading, conversion, dilutionFieldProblems, familyLabel, FORMULA_ERROR, formatNumber, layoutSection, linkedEntries,
  normalizeDocument,
  LINKED_COLLAPSED_KEY, parseDecimal, readableUnit, readAmount, readCollapsed, savedRecords, scaleLabel, searchDocuments, stockDilution, UNIT_GROUPS, writeCollapsed,
} from "../public/reader.js";
import * as R from "../public/reader.js";
import { evaluateGrid } from "../public/sheet.js";
import { emptyDraft, gotoStep, holdStep, holdTime, passCounts, TEMPLATES, validate } from "../public/cycler.js";

test("record links keep the HTTPS tenant and drop foreign or credentialed links", () => {
  for (const host of ["benchling.com", "team.benchling.com"]) {
    const url = `https://${host}/study/etr_Demo`;
    assert.equal(benchlingUrl(url), url);
  }
  for (const url of ["https://benchling.com.example/entry", "http://benchling.com/", "https://x@benchling.com/"]) {
    assert.equal(benchlingUrl(url), null);
  }
});

test("search lists every title match first and caps only text matches", () => {
  const log = { id: "etr_Log", title: "Daily log", sections: [{ title: "", lines: Array.from({ length: 60 }, (_, i) => `plate ${i}`) }] };
  const { results, capped } = searchDocuments([log, { id: "etr_Map", title: "Plate map", sections: null }], "plate", 50);
  assert.equal(results[0].docId, "etr_Map");
  assert.deepEqual([results.length, capped], [51, true]);
});

test("linked entries list tenant links and incoming records once each", () => {
  const url = (id) => `https://team.benchling.com/f/${id}-x/edit`;
  const doc = normalizeDocument({
    id: "prt_Here", title: "Here", kind: "Protocol",
    sections: [{ title: "", lines: ["Box and gel"], blocks: [{ type: "text", links: [
      { start: 0, end: 3, url: url("etr_Box"), record: "etr_Box" },
      { start: 8, end: 11, url: url("prt_Gel"), record: "prt_Gel" },
    ] }] }],
    linkedFrom: [{ id: "etr_Box", title: "Box log", kind: "Note" }],
  });
  const saved = new Map([["etr_Box", { id: "etr_Box", title: "Box log", kind: "Note" }]]);
  assert.deepEqual(linkedEntries(doc, saved).map((e) => [e.title, e.direction, e.saved, e.saved ? e.id : e.url]), [
    ["Box log", "both", true, "etr_Box"],
    ["gel", "from", false, url("prt_Gel")],
  ]);
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  writeCollapsed(storage, LINKED_COLLAPSED_KEY, true);
  assert.equal(readCollapsed(storage, LINKED_COLLAPSED_KEY), true);
});

test("record links count as saved until a loaded library rules them out", () => {
  const headers = [{ id: "etr_A", title: "A", kind: "Note" }];
  assert.deepEqual([...savedRecords("loaded", headers).keys()], ["etr_A"]);
  assert.equal(savedRecords("loaded", []).size, 0, "a loaded empty library rules every record out");
  assert.equal(savedRecords("pending", headers), null, "a pending library cannot rule a record out");
  assert.equal(savedRecords("failed", []), null);
  const doc = normalizeDocument({ id: "prt_A", title: "A", kind: "Protocol", sections: [{ title: "S", lines: ["see B"], blocks: [{ type: "text", links: [{ start: 4, end: 5, url: "https://team.benchling.com/x/etr_B/edit", record: "etr_B" }] }] }] });
  assert.equal(linkedEntries(doc, savedRecords("pending", headers))[0].saved, true, "the panel treats a pending library like a failed one");
  assert.equal(linkedEntries(doc, savedRecords("loaded", headers))[0].saved, false);
});

test("the Unit Calculator names families and scales and reads entries exactly within its range", () => {
  assert.deepEqual(UNIT_GROUPS.map(familyLabel), ["Liter (L)", "Gram (g)", "Mole (mol)", "Molar (M)"]);
  assert.deepEqual(UNIT_GROUPS[1].units.map(([u]) => scaleLabel(u)), ["nano (n)", "micro (µ)", "milli (m)", "no prefix (g)", "kilo (k)"]);
  const decimal = (n, e) => ({ n: BigInt(n), d: 1n, e });
  // [entry, read in a point locale, read in a decimal-comma locale]
  const entries = [
    ["1e-3", decimal(1, -3)], ["0.999999999999", decimal(999999999999, -12)], ["", null],
    ["1,000", decimal(1, 3), decimal(1, 0)], ["1,000.5", decimal(10005, -1)], ["12,345,678", decimal(12345678, 0)],
    ["1,000e3", decimal(1, 6), decimal(1, 3)], ["1,5", decimal(15, -1)], ["0,25", decimal(25, -2)], [",5", decimal(5, -1)],
    ["5,", decimal(5, 0)], ["12,5", decimal(125, -1)], ["1,50", decimal(15, -1)], ["1,2345", decimal(12345, -4)], ["1234,5", decimal(12345, -1)],
    ["1,5e-3", decimal(15, -4)], ["1,234", decimal(1234, 0), decimal(1234, -3)], ["12,345", decimal(12345, 0), decimal(12345, -3)],
    ["123,456", decimal(123456, 0), decimal(123456, -3)], ["0,123", decimal(123, -3)], ["00,123", decimal(123, -3)],
    ["1.234,5", null], ["1,2,3", null], ["1,23,456", null], ["1.5,5", null],
  ];
  for (const [entry, point, comma = point] of entries) {
    assert.deepEqual(parseDecimal(entry, { decimalComma: false }), point, `${entry} in a point locale`);
    assert.deepEqual(parseDecimal(entry, { decimalComma: true }), comma, `${entry} in a decimal-comma locale`);
  }
  assert.deepEqual(parseDecimal("1,234"), decimal(1234, 0), "a point locale by default");
  assert.deepEqual([R.localeDecimalComma("en-US"), R.localeDecimalComma("de-DE")], [false, true]);
  assert.deepEqual([decimal(1, 3), decimal(-15, -4), decimal(-12345, -2), decimal(0, 0)].map(R.plainDecimal), ["1000", "-0.0015", "-123.45", "0"]);
  assert.deepEqual(["", "1e15", "1e16", "1e-16", "1.5.2", "1.234,5", `1e-${"9".repeat(310)}`].map((v) => readAmount(v).problem ?? null), [
    null, null, "Too large: use at most 10¹⁵", "Too small: use at least 10⁻¹⁵", "Enter a number like 2.5 or 1e-3", "Enter a number like 2.5 or 1e-3",
    "Too long: use at most 40 characters",
  ]);
  assert.deepEqual(["1,000", "1,234", " -,25 ", "5,", "1,5E3", "1.5", "1,2,3", "1,5e99", null].map((v) => commaReading(v)), [
    "Read as 1000", "Read as 1234", "Read as -0.25", "Read as 5", "Read as 1500", null, null, null, null,
  ], "a comma is never applied silently");
  assert.equal(commaReading("1,234", { decimalComma: true }), "Read as 1.234");
  assert.equal(parseDecimal(`1e-${"9".repeat(310)}`), null, "an exponent too long to hold is not a number");
  assert.deepEqual(["0.30000000000000004", "2500000", "1e12", "2.5e-7"].map((v) => formatNumber(parseDecimal(v))), ["0.3", "2,500,000", "1 × 10¹²", "2.5 × 10⁻⁷"]);
  assert.deepEqual(dilutionFieldProblems("50", "100", "0"), [null, "Use at most the stock strength", "Use a number above zero"]);
  assert.deepEqual(dilutionFieldProblems("2", "1,234", "5"), [null, "Use at most the stock strength", null], "1234 in a point locale");
  assert.deepEqual(dilutionFieldProblems("2", "1,234", "5", { decimalComma: true }), [null, null, null], "1.234 in a decimal-comma locale");
});

test("the Unit Calculator shows conversion and dilution formulas and refuses bad input", () => {
  assert.deepEqual(conversion("500", "mL", "L"), { result: "0.5 L", formula: ["500 mL ÷ 1,000 = 0.5 L", "1 L = 1,000 mL"] });
  assert.deepEqual(conversion("2,5", "mL", "mL"), { result: "2.5 mL", formula: ["2.5 mL = 2.5 mL", "Same unit, nothing to convert."] }, "inputs show with a point");
  assert.deepEqual(conversion("1,234", "L", "mL", { decimalComma: true }).formula, ["1.234 L × 1,000 = 1,234 mL", "1 L = 1,000 mL"]);
  assert.deepEqual(conversion("1e308", "L", "nL"), { problem: "Enter a number" });
  assert.deepEqual(conversion("1e15", "L", "nL"), { problem: "More than 10¹⁵ nL. Choose a larger unit." });
  assert.equal(readableUnit(parseDecimal("999.5"), "µL").unit, "µL");
  assert.deepEqual(stockDilution("100", "99.9999", "500", "mL").formula[2], "diluent = 500 mL − 499.9995 mL = 0.0005 mL");
  assert.match(stockDilution(50, 100, 500, "mL").problem, /^A 50× stock cannot make a 100× solution\./);
  assert.match(stockDilution(50, 1, 0, "mL").problem, /above zero/);
});

test("the Unit Calculator matches the independent decimal reference (tests/calculator_reference.py)", () => {
  const reference = JSON.parse(readFileSync(new URL("./calculator-reference.json", import.meta.url), "utf8"));
  assert.ok(reference.field.length > 25 && reference.convert.length > 500 && reference.dilution.length > 22);
  for (const { value, decimalComma, problem, reading } of reference.field) {
    assert.equal(readAmount(value, { decimalComma }).problem ?? null, problem, `${value} ${decimalComma}`);
    assert.equal(commaReading(value, { decimalComma }), reading, `${value} ${decimalComma}`);
  }
  assert.ok(reference.field.filter(({ reading }) => reading).length >= 60, "comma cases are checked in both modes");
  for (const { value, from, to, decimalComma, ...expected } of reference.convert) {
    assert.deepEqual(conversion(value, from, to, { decimalComma }), expected, `${value} ${from} -> ${to} ${decimalComma}`);
  }
  for (const { stock, final, total, unit, decimalComma, ...expected } of reference.dilution) {
    assert.deepEqual(stockDilution(stock, final, total, unit, { decimalComma }), expected, `${stock}× -> ${final}× in ${total} ${unit} ${decimalComma}`);
  }
});

test("saved files carry the Unit Calculator as one module-free script", () => {
  const html = buildOfflineHtml(normalizeDocument({ id: "d", title: "T", sections: [{ title: "S", lines: ["Add 5 mL"] }] }));
  assert.ok(html.includes("<legend>Unit Calculator</legend>\n" + CALCULATOR_HTML));
  const script = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));
  assert.doesNotThrow(() => new Function(script));
  assert.ok(!/\bimport\b|\bexport\b/.test(script));
});

test("an empty public desk has no owner programs and counts additional passes", () => {
  assert.deepEqual(TEMPLATES, []);
  const draft = emptyDraft();
  draft.steps = [holdStep("20", "0:01"), gotoStep("1", "19")];
  const { program, errors } = validate(draft);
  assert.deepEqual(errors, []);
  assert.equal(passCounts(program)[0], 20);
  assert.equal(holdTime(program).seconds, 20);
});

test("formula tables recalculate and retain errors", () => {
  const grid = [["4", "2", "=A1/B1"]];
  assert.equal(evaluateGrid(grid)[0][2].display, "2");
  assert.equal(evaluateGrid(grid, {"B1": "0"})[0][2].display, "#DIV/0!");
  assert.deepEqual(grid, [["4", "2", "=A1/B1"]]);
  const blank = evaluateGrid([["2", "", "=A1*B1", "=SUM(A1:B1)", "=B1"]])[0];
  assert.deepEqual(blank.slice(2).map((cell) => cell.display), ["#VALUE!", "2", "0"], "a blank is an error under an operator, as in Benchling");
  assert.equal(blank[2].message, "B1 is blank, not a number");
  const [signs] = evaluateGrid([["2", "", "=+A1", "=+B1", "=-B1", "=SUM(+B1)", "=A1+", "=SUM(A1", "=IF(A1,1,2)"]]);
  assert.deepEqual(signs.slice(2).map((cell) => cell.display), ["2", "#VALUE!", "#VALUE!", "#VALUE!", "#ERROR!", "#ERROR!", "#NAME?"],
    "a unary sign needs a number; a formula that stops short is #ERROR!, one this calculator cannot read #NAME?");
});

test("formula cells keep their source and saved errors; results Benchling did not save are computed", () => {
  const cell = (text, extra = {}) => ({ text, bold: false, rowSpan: 1, colSpan: 1, ...extra });
  const table = (block) => normalizeDocument({ id: "x", sections: [{ lines: ["row"], blocks: [{ type: "table", ...block }] }] }).sections[0];
  const saved = table({
    caption: "Saved",
    rows: [{ cells: [
      { text: "0.580", formula: "=B2*C2" },
      { text: "#VALUE!", formula: "=B4*C4", error: true, bold: true },
      { text: "x", formula: "", error: "yes" },
      { text: "y", formula: 5, error: 1, precision: 2 },
    ] }],
  });
  assert.deepEqual(saved.blocks[0].rows[0].cells, [
    cell("0.580", { formula: "=B2*C2" }), cell("#VALUE!", { bold: true, formula: "=B4*C4", error: true }), cell("x"), cell("y"),
  ]);
  assert.ok(!("computed" in saved.blocks[0]) && !("rawGrid" in saved.blocks[0]));
  const [shown] = layoutSection(saved, 0);
  assert.equal(shown.caption, "Saved");
  assert.deepEqual(shown.body[0].cells.slice(0, 2), [
    cell("0.580", { formula: "=B2*C2", header: null }), cell("#VALUE!", { bold: true, formula: "=B4*C4", error: true, header: null }),
  ]);

  const sources = ["=A1*3", "=A1/3", "=A1/3", "=A1/3", "=A1*B1", "=IF(A1,1,2)", "=A1/0", '=CONCATENATE(A1," µL")', "=A1*2", "=A1*2", "=A1*2", "=A1*2", "=A1+"];
  const precisions = [undefined, undefined, 2, 0, 2, 2, undefined, 2, 20, 21, -1, "2", 2];
  const rawGrid = [["4", "", ...sources]];
  const unsaved = (source, i) => ({
    text: `${source} (formula, see original)`, formula: source, uncachedFormula: true, ...(precisions[i] === undefined ? {} : { precision: precisions[i] }),
  });
  const rows = [{ cells: [{ text: "4" }, { text: "" }, ...sources.map(unsaved)] }];
  const texts = ["12", "1.3333333333", "1.33", "1", "#VALUE!", "=IF(A1,1,2) (formula, see original)", "#VALUE!", "4 µL", `8.${"0".repeat(20)}`, "8", "8", "8", "#VALUE!"];
  const errors = new Set([4, 6, 12]);
  const computed = [cell("4"), cell(""), ...sources.map((formula, i) => cell(texts[i], { formula, ...(errors.has(i) ? { error: true } : {}) }))];
  assert.equal(FORMULA_ERROR, "#VALUE!");

  const reading = table({ caption: "Mix", calculator: false, rawGrid, rows });
  assert.deepEqual(reading.blocks[0].rows[0].cells, computed);
  assert.equal(reading.blocks[0].computed, true);
  assert.ok(!("rawGrid" in reading.blocks[0]), "the grid only computed the unsaved results");
  const [item] = layoutSection(reading, 0);
  assert.equal(item.caption, "Mix · Calculated from saved inputs");
  assert.ok(!("rawGrid" in item), "no calculator");
  assert.equal(layoutSection(table({ calculator: false, rawGrid, rows }), 0)[0].caption, "Calculated from saved inputs");

  const calculator = table({ caption: "Mix", rawGrid, rows });
  assert.deepEqual(calculator.blocks[0].rows[0].cells, computed, "a calculator table computes the same results");
  assert.deepEqual([calculator.blocks[0].computed, calculator.blocks[0].rawGrid], [true, rawGrid]);
  assert.deepEqual(layoutSection(calculator, 0)[0].rawGrid, rawGrid);

  const savedCalculator = table({ caption: "Mix", rawGrid, rows: [{ cells: [{ text: "4" }, { text: "" }, { text: "12", formula: "=A1*3" }] }] });
  assert.ok(!("computed" in savedCalculator.blocks[0]), "saved results are not recomputed");
  const [offered] = layoutSection(savedCalculator, 0);
  assert.deepEqual([offered.caption, offered.rawGrid], ["Mix", rawGrid]);

  const source = cell("=A1*3 (formula, see original)", { formula: "=A1*3" });
  for (const grid of [undefined, "x", [["4", "", "12"]], [["4"]], []]) {
    const block = table({ rawGrid: grid, calculator: false, rows: [{ cells: [{ text: "4" }, null, unsaved("=A1*3", 0)] }] }).blocks[0];
    assert.deepEqual(block.rows[0].cells, [cell("4"), null, source], `no grid to compute from: ${JSON.stringify(grid)}`);
    assert.ok(!("computed" in block) && !("rawGrid" in block));
  }
  const short = table({ rawGrid: [["4", "=A1*3"]], calculator: false, rows: [{ cells: [{ text: "4" }, null, unsaved("=A1*3", 0)] }] }).blocks[0];
  assert.deepEqual(short.rows[0].cells, [cell("4"), null, source], "a cell outside the grid keeps its source");
});

test("a number reads alike whether Benchling saved it or the reader computed it", () => {
  // The same rows bind catalog.py (tests/test_records.py), the other source of a shown number.
  const rows = JSON.parse(readFileSync(new URL("./number-display.json", import.meta.url), "utf8"));
  assert.ok(Math.min(rows.plain.length, rows.fixed.length) > 15);
  const cases = [...rows.plain.map(([number, text]) => [number, undefined, text]), ...rows.fixed];
  const rawGrid = cases.map(([number], r) => [number, `=A${r + 1}*1`]);
  const block = {
    type: "table", calculator: false, rawGrid,
    rows: cases.map(([number, precision], r) => ({
      cells: [{ text: number }, { text: "unsaved", formula: rawGrid[r][1], uncachedFormula: true, ...(precision === undefined ? {} : { precision }) }],
    })),
  };
  const shown = normalizeDocument({ id: "x", sections: [{ lines: cases.map(() => "row"), blocks: [block] }] }).sections[0].blocks[0];
  assert.deepEqual(shown.rows.map((row) => row.cells[1].text), cases.map(([, , text]) => text));
});

test("buildOfflineHtml marks formula cells with their source and tints errors", () => {
  const doc = normalizeDocument({
    id: "d",
    title: "Formulas",
    sections: [{
      title: "S",
      lines: ["4  |  12  |  #VALUE!  |  4 <µL>"],
      blocks: [{
        type: "table",
        rows: [{ cells: [
          { text: "4" },
          { text: "12", formula: "=A1*3" },
          { text: "#VALUE!", formula: "=A1*B9", error: true },
          { text: "4 <µL>", formula: '=CONCATENATE(A1," <µL>")', bold: true },
        ] }],
      }],
    }],
  });
  const html = buildOfflineHtml(doc);
  assert.ok(html.includes('<td>4</td><td class="formula" title="=A1*3">12</td><td class="formula error" title="=A1*B9">#VALUE!</td>'));
  assert.ok(html.includes('<td class="bold formula" title="=CONCATENATE(A1,&quot; &lt;µL&gt;&quot;)">4 &lt;µL&gt;</td>'));
  assert.ok(html.includes(".formula{cursor:help}tr>.error{background:#ffe4e4}"));
});

test("the Back trail keeps where a desk tab has been, without repeats of the record showing", () => {
  const a = { id: "etr_A", title: "Alpha", scroll: 120 };
  const b = { id: "prt_B", title: "Beta", scroll: 0 };
  assert.deepEqual(R.followTrail([], null, "etr_A"), [], "nothing to go back to from the first record");
  assert.deepEqual(R.followTrail([], a, "prt_B"), [a]);
  assert.deepEqual(R.followTrail([a], b, "etr_A"), [a, b], "a link back to an earlier record still adds a step");
  assert.deepEqual(R.followTrail([a, b], null, "prt_B"), [a], "arriving at the record Back would open drops it");
  assert.deepEqual(R.followTrail([a], a, "etr_A"), [], "the same record is never a step");
  assert.deepEqual(R.followTrail([a], b, null), [a, b], "a route to no record keeps the step");
  const long = Array.from({ length: R.MAX_TRAIL }, (_, i) => ({ id: `etr_${i}`, title: `${i}`, scroll: 0 }));
  assert.deepEqual(R.followTrail(long, b, "etr_X").map((e) => e.id), [...long.slice(1).map((e) => e.id), "prt_B"], "the oldest drops off");
  assert.equal(R.backLabel([a, b]), "Back to Beta");
  assert.equal(R.backLabel([]), "Back");
});

test("readTrail accepts only a well-formed trail from the frame's history entry", () => {
  assert.deepEqual(R.readTrail(null), []);
  assert.deepEqual(R.readTrail({ readerTrail: "x" }), []);
  assert.deepEqual(R.readTrail({ readerTrail: [{ id: "etr_A", title: "A", scroll: 5 }, { id: "", title: "B" }, { id: "etr_C" }, null, { id: "etr_D", title: "D", scroll: -3 }, { id: "etr_E", title: "E", scroll: "9" }] }),
    [{ id: "etr_A", title: "A", scroll: 5 }, { id: "etr_D", title: "D", scroll: 0 }, { id: "etr_E", title: "E", scroll: 0 }]);
  const many = Array.from({ length: R.MAX_TRAIL + 5 }, (_, i) => ({ id: `etr_${i}`, title: "", scroll: 0 }));
  assert.equal(R.readTrail({ readerTrail: many }).length, R.MAX_TRAIL);
});

test("outlineEntries lists titled sections and heading lines in reading order", () => {
  const doc = R.normalizeDocument({
    id: "etr_Day", title: "Day log", kind: "Note",
    sections: [
      { title: "2026-01-02", lines: ["Plan", "  Harvest  ", "", "a | b"], blocks: [
        { type: "text", role: "text" }, { type: "text", role: "heading", level: 2 }, { type: "text", role: "heading", level: 1 },
        { type: "table", columns: null, rows: [{ cells: [{ text: "a" }, { text: "b" }] }] },
      ] },
      { title: "  ", lines: ["Untitled day"], blocks: [{ type: "text", role: "heading", level: 9 }] },
    ],
  });
  assert.deepEqual(R.outlineEntries(doc), [
    { sectionIndex: 0, lineIndex: -1, title: "2026-01-02", level: 0 },
    { sectionIndex: 0, lineIndex: 1, title: "Harvest", level: 2 },
    { sectionIndex: 1, lineIndex: 0, title: "Untitled day", level: 1 },
  ], "blank titles and blank headings are skipped; an unknown heading level reads as 1");
  assert.deepEqual(R.outlineEntries(R.normalizeDocument({ id: "etr_A", title: "A" })), [], "a summary without sections");
  assert.deepEqual(R.outlineEntries(null), []);
  assert.equal(R.OUTLINE_MIN_ENTRIES, 2);
});

test("currentOutlineIndex picks the last section that starts at or above the reading line", () => {
  assert.equal(R.currentOutlineIndex([0, 100, 200], 48), 0);
  assert.equal(R.currentOutlineIndex([-300, -50, 40, 400], 48), 2);
  assert.equal(R.currentOutlineIndex([100, 200], 48), 0, "above the first section, the first");
  assert.equal(R.currentOutlineIndex([-900, -800, -700], 48), 2);
  assert.equal(R.currentOutlineIndex([5], 48), 0);
});

test("each sidebar group's collapse state round-trips under its own key and survives broken storage", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const keys = [R.PROTOCOLS_COLLAPSED_KEY, R.LINKED_COLLAPSED_KEY, R.OUTLINE_COLLAPSED_KEY];
  assert.equal(new Set(keys).size, 3);
  for (const key of keys) {
    assert.equal(R.readCollapsed(storage, key), false);
    assert.equal(R.writeCollapsed(storage, key, true), true);
    assert.deepEqual([...store.keys()], [key]);
    assert.equal(R.readCollapsed(storage, key), true);
    R.writeCollapsed(storage, key, false);
    assert.equal(store.size, 0, "expanded is the default and stores nothing");
  }
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } };
  assert.equal(R.readCollapsed(broken, R.PROTOCOLS_COLLAPSED_KEY), false);
  assert.equal(R.writeCollapsed(broken, R.PROTOCOLS_COLLAPSED_KEY, true), false);
  assert.equal(R.writeCollapsed(broken, R.PROTOCOLS_COLLAPSED_KEY, false), false);
});

test("the Protocols group lists the index's protocols in its title order", () => {
  const index = [
    { id: "prt_B", title: "alpha", kind: "Protocol" },
    { id: "etr_A", title: "Beta", kind: "Note" },
    { id: "prt_A", title: "Gamma", kind: "Protocol" },
    { id: "seq_A", title: "Zeta", kind: "Sequence" },
    { id: "prt_C", title: "zeta", kind: "protocol" },
  ];
  assert.deepEqual(R.protocolHeaders(index).map((h) => h.id), ["prt_B", "prt_A"], "kept in order; the kind must match exactly");
  assert.deepEqual(R.protocolHeaders([]), []);
});

test("the #protocols route names the group and its document pane text fits the library state", () => {
  assert.deepEqual(R.parseRoute(R.PROTOCOLS_HASH), { type: "protocols" });
  assert.deepEqual(R.parseRoute("#protocols/x"), { type: "unknown" });
  assert.deepEqual(R.parseRoute("#Protocols"), { type: "unknown" });
  assert.equal(R.protocolsDetail("loaded", 3), "Choose a protocol from the Protocols list.");
  assert.equal(R.protocolsDetail("loaded", 0), "No active protocols are saved.");
  assert.equal(R.protocolsDetail("failed", 0), "The library has not loaded, so the protocols cannot be listed.");
  assert.equal(R.protocolsDetail("pending", 0), R.protocolsDetail("failed", 0));
});

test("server search answers are validated, and only a 200 that follows the contract is shown", () => {
  const answer = {
    query: "Band  Observed", total: 3, truncated: true,
    hits: [{ id: "etr_A", title: "", kind: "Note", titleMatch: false, matches: 2, snippets: [[{ text: "…a ", match: false }, { text: "band", match: true }]], extra: 1 }],
  };
  assert.deepEqual(R.normalizeSearchResults(answer), {
    query: "Band  Observed", terms: ["band", "observed"], total: 3, truncated: true,
    hits: [{ id: "etr_A", title: "etr_A", kind: "Note", snippets: [[{ text: "…a ", match: false }, { text: "band", match: true }]] }],
  });
  for (const broken of [null, {}, { ...answer, hits: "x" }, { ...answer, total: 0 }, { ...answer, total: 1.5 }, { ...answer, truncated: "no" }, { ...answer, query: 3 },
    { ...answer, hits: [{ ...answer.hits[0], id: "" }] }, { ...answer, hits: [{ ...answer.hits[0], snippets: [[{ text: "<b>", match: "yes" }]] }] },
    { ...answer, hits: [{ ...answer.hits[0], snippets: ["text"] }] }, { ...answer, hits: [{ ...answer.hits[0], kind: null }] }]) {
    assert.equal(R.normalizeSearchResults(broken), null, JSON.stringify(broken)?.slice(0, 80));
  }
  assert.equal(R.searchOutcome(200, answer).action, "show");
  assert.deepEqual(R.searchOutcome(200, { error: "x" }), { action: "fallback" }, "an unreadable answer");
  for (const status of [400, 404, 403]) assert.deepEqual(R.searchOutcome(status, null), { action: "fallback" }, String(status));
  for (const status of [500, 503]) assert.deepEqual(R.searchOutcome(status, answer), { action: "fail" }, String(status));
});

test("searchTerms and firstMatch find where a server hit's terms first occur", () => {
  assert.deepEqual(R.searchTerms("  Band\tµg  ﬁle "), ["band", "μg", "file"], "NFKC and lower case, as the server reads it");
  const doc = R.normalizeDocument({ id: "etr_A", title: "A", sections: [
    { title: "Day one", lines: ["Plan", "Band seen"] }, { title: "Band day", lines: ["x"] }, { title: "", lines: ["", "5 µg loaded"] },
  ] });
  assert.deepEqual(R.firstMatch(doc, ["band"]), { sectionIndex: 0, lineIndex: 1 });
  assert.deepEqual(R.firstMatch(doc, ["day"]), { sectionIndex: 0, lineIndex: -1 }, "a section title counts");
  assert.deepEqual(R.firstMatch(doc, ["μg"]), { sectionIndex: 2, lineIndex: 1 }, "the micro sign matches Greek mu");
  assert.equal(R.firstMatch(doc, ["absent"]), null);
  assert.equal(R.firstMatch({ sections: null }, ["band"]), null);
});

test("isRouteId accepts ids a route can carry and refuses the rest", () => {
  for (const id of ["etr_A", "prt_Ab12", "slow-doc", "notes/extra note 1", "x".repeat(R.MAX_ID_LENGTH)]) assert.equal(R.isRouteId(id), true, id);
  for (const id of ["", " ", " etr_A", "etr_A ", "\ud800", "a\udc00b", "a\nb", "tab\tid", "\u0085", "x".repeat(R.MAX_ID_LENGTH + 1), 42, null, undefined, {}]) {
    assert.equal(R.isRouteId(id), false, JSON.stringify(id));
  }
});

test("a search hit must carry a routable id; nothing thrown later can come from one", () => {
  const hit = { id: "etr_A", title: "A", kind: "Note", snippets: [] };
  for (const id of ["\ud800", "", " ", "a\u0000b", "x".repeat(R.MAX_ID_LENGTH + 1), 7]) {
    assert.equal(R.normalizeSearchResults({ query: "ab", hits: [{ ...hit, id }], total: 1, truncated: false }), null, JSON.stringify(id));
  }
  const kept = R.normalizeSearchResults({ query: "ab", hits: [hit], total: 1, truncated: false });
  assert.equal(R.docHash(kept.hits[0].id), "#doc/etr_A");
});

test("a search answer is cut to SEARCH_MAX_* hits, snippets, parts and characters", () => {
  const part = { text: "ab", match: true };
  const hit = { id: "etr_A", title: "A", kind: "Note", snippets: [[part]] };
  const many = R.normalizeSearchResults({ query: "ab", hits: Array(150000).fill(hit), total: 150000, truncated: false });
  assert.equal(many.hits.length, R.SEARCH_MAX_HITS);
  assert.equal(many.truncated, true, "dropped hits mark the answer cut");
  const one = (snippets) => R.normalizeSearchResults({ query: "ab", hits: [{ ...hit, snippets }], total: 1, truncated: false }).hits[0].snippets;
  assert.equal(one(Array(500).fill([part])).length, R.SEARCH_MAX_SNIPPETS);
  assert.equal(one([Array(150000).fill(part)])[0].length, R.SEARCH_MAX_PARTS);
  assert.equal(one([[{ text: "x".repeat(100000), match: false }]])[0][0].text.length, R.SEARCH_MAX_PART_CHARS);
  assert.ok(one([Array(R.SEARCH_MAX_PARTS + 1).fill(part).map((p, i) => (i === R.SEARCH_MAX_PARTS ? "broken" : p))]), "only kept parts are read");
  const real = { query: "ab", hits: Array(50).fill({ ...hit, snippets: Array(3).fill([{ text: "x".repeat(160), match: false }, part]) }), total: 50, truncated: false };
  assert.deepEqual(R.normalizeSearchResults(real).hits, real.hits, "an answer the server can send is never cut");
  assert.equal(R.normalizeSearchResults(real).truncated, false);
});

/** A stand-in document with just the element features showResults and resultLink use. */
function fakeDocument() {
  const escape = (text) => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  const doc = { activeElement: null };
  class Element {
    constructor(tag) {
      Object.assign(this, { tag, attributes: {}, children: [], handlers: {}, dataset: {} });
    }
    set className(value) {
      this.setAttribute("class", value);
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
      if (name.startsWith("data-")) this.dataset[name.slice(5)] = String(value);
    }
    append(...nodes) {
      for (const node of nodes) node?.tag === "#fragment" ? this.append(...node.children) : this.children.push(node);
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    get firstElementChild() {
      return this.children.find((node) => node instanceof Element) ?? null;
    }
    get textContent() {
      return this.children.map((node) => (node instanceof Element ? node.textContent : node)).join("");
    }
    set textContent(value) {
      this.children = [String(value)];
    }
    get innerHTML() {
      return this.children.map((node) => (node instanceof Element ? node.outerHTML : escape(node))).join("");
    }
    get outerHTML() {
      const attributes = Object.entries(this.attributes).map(([name, value]) => ` ${name}="${escape(value)}"`).join("");
      return `<${this.tag}${attributes}>${this.innerHTML}</${this.tag}>`;
    }
    addEventListener(type, handler) {
      this.handlers[type] = handler;
    }
    click() {
      this.handlers.click?.({ type: "click" });
    }
    contains(node) {
      return node === this || this.children.some((child) => child instanceof Element && child.contains(node));
    }
    closest(selector) {
      return selector === ".result-link" && this.attributes.class === "result-link" ? this : null;
    }
    focus() {
      doc.activeElement = this;
    }
  }
  doc.createElement = (tag) => new Element(tag);
  doc.createDocumentFragment = () => new Element("#fragment");
  return doc;
}

test("a result list that looks the same keeps its nodes and focus, and its links open the new targets", (t) => {
  const saved = globalThis.document;
  globalThis.document = fakeDocument();
  t.after(() => (globalThis.document = saved));
  const opened = [];
  const open = (event, target) => opened.push(target);
  const view = { heading: document.createElement("h2"), list: document.createElement("ol"), search: document.createElement("input") };
  const kept = () => view.list.children.map((row) => row.firstElementChild);
  const header = { docId: "prt_A", sectionIndex: -1, lineIndex: -1 };
  const hit = { docId: "prt_A", sectionIndex: -1, lineIndex: -1, terms: ["materials"] };

  const local = R.resultLink("prt_A", header, open, "Materials checklist");
  R.showResults(view, "1 match", [local]);
  local.focus();
  R.showResults(view, "1 match", [R.resultLink("prt_A", hit, open, "Materials checklist")]);
  assert.deepEqual(kept(), [local], "the same node stays");
  assert.equal(document.activeElement, local, "and keeps focus");
  local.click();
  assert.deepEqual(opened, [hit], "the kept link opens the newer target");

  const other = R.resultLink("prt_B", { docId: "prt_B" }, open, "Other");
  const moved = R.resultLink("prt_A", { docId: "prt_A" }, open, "Materials checklist, revised");
  R.showResults(view, "2 matches", [other, moved]);
  assert.equal(document.activeElement, moved, "focus follows the same record into a new list");
  const third = R.resultLink("prt_C", { docId: "prt_C" }, open, "Third");
  R.showResults(view, "1 match", [third]);
  assert.equal(document.activeElement, third, "else the first result");
  R.showResults(view, "No matches", []);
  assert.equal(document.activeElement, view.search, "else the search field");
  view.heading.focus();
  R.showResults(view, "1 match", [R.resultLink("prt_C", { docId: "prt_C" }, open, "Third")]);
  assert.equal(document.activeElement, view.heading, "focus outside the list is left alone");
});

/** A stand-in number field whose events the test delivers by hand. */
function fakeField(value) {
  const handlers = {};
  const ownerDocument = { activeElement: null };
  const input = {
    value, selectionStart: value.length, selectionEnd: value.length, ownerDocument,
    addEventListener(type, handler) {
      (handlers[type] ??= []).push(handler);
    },
    setSelectionRange(start, end) {
      Object.assign(this, { selectionStart: start, selectionEnd: end });
    },
  };
  const fire = (type) => handlers[type]?.forEach((handler) => handler());
  /** A pointer press that focuses the field; WebKit then puts the caret at the end. */
  const focusingClick = () => {
    fire("pointerdown");
    ownerDocument.activeElement = input;
    fire("focus");
    fire("click");
    input.setSelectionRange(input.value.length, input.value.length);
  };
  const caret = (at) => input.setSelectionRange(at, at);
  return { input, ownerDocument, fire, focusingClick, caret };
}

test("selectOnFocus selects again after a focusing click only when nothing happened in between", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const run = (between) => {
    const field = fakeField("250");
    R.selectOnFocus(field.input);
    field.focusingClick();
    between(field);
    t.mock.timers.tick(1);
    return [field.input.selectionStart, field.input.selectionEnd];
  };
  assert.deepEqual(run(() => {}), [0, 3], "the deferred select");
  assert.deepEqual(run((f) => { f.fire("keydown"); f.input.value = "7"; f.caret(1); f.fire("input"); }), [1, 1], "typed text is kept");
  assert.deepEqual(run((f) => { f.input.value = "7"; f.caret(1); }), [1, 1], "a changed value is kept");
  assert.deepEqual(run((f) => { f.fire("pointerdown"); f.caret(1); f.fire("click"); }), [1, 1], "a second press places the caret");
  assert.deepEqual(run((f) => { f.fire("keydown"); f.caret(1); }), [1, 1], "a key places the caret");
  assert.deepEqual(run((f) => {
    f.fire("blur");
    f.ownerDocument.activeElement = null;
    f.ownerDocument.activeElement = f.input;
    f.fire("focus");
    f.caret(2);
  }), [2, 2], "blur then refocus drops the deferred select");
  assert.deepEqual(run((f) => { f.ownerDocument.activeElement = null; }), [3, 3], "a field that lost focus is left alone");
});
