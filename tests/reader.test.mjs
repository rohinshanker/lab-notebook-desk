import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  benchlingUrl, buildOfflineHtml, CALCULATOR_HTML, conversion, dilutionFieldProblems, familyLabel, FORMULA_ERROR, formatNumber, layoutSection, linkedEntries,
  normalizeDocument,
  parseDecimal, readableUnit, readAmount, readLinkedCollapsed, savedRecords, scaleLabel, searchDocuments, stockDilution, UNIT_GROUPS, writeLinkedCollapsed,
} from "../public/reader.js";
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
  writeLinkedCollapsed(storage, true);
  assert.equal(readLinkedCollapsed(storage), true);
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
  assert.deepEqual(["1,000", "1e-3", "0.999999999999", "1,5", ""].map(parseDecimal), [
    { n: 1n, d: 1n, e: 3 }, { n: 1n, d: 1n, e: -3 }, { n: 999999999999n, d: 1n, e: -12 }, null, null,
  ]);
  assert.deepEqual(["", "1e15", "1e16", "1e-16", "1.5.2", "1,5", `1e-${"9".repeat(310)}`].map((v) => readAmount(v).problem ?? null), [
    null, null, "Too large: use at most 10¹⁵", "Too small: use at least 10⁻¹⁵", "Enter a number like 2.5 or 1e-3", "Use a point for decimals: 1.5",
    "Too long: use at most 40 characters",
  ]);
  assert.equal(parseDecimal(`1e-${"9".repeat(310)}`), null, "an exponent too long to hold is not a number");
  assert.deepEqual(["0.30000000000000004", "2500000", "1e12", "2.5e-7"].map((v) => formatNumber(parseDecimal(v))), ["0.3", "2,500,000", "1 × 10¹²", "2.5 × 10⁻⁷"]);
  assert.deepEqual(dilutionFieldProblems("50", "100", "0"), [null, "Use at most the stock strength", "Use a number above zero"]);
});

test("the Unit Calculator shows conversion and dilution formulas and refuses bad input", () => {
  assert.deepEqual(conversion("500", "mL", "L"), { result: "0.5 L", formula: ["500 mL ÷ 1,000 = 0.5 L", "1 L = 1,000 mL"] });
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
  for (const { value, problem } of reference.field) assert.equal(readAmount(value).problem ?? null, problem, value);
  for (const { value, from, to, ...expected } of reference.convert) assert.deepEqual(conversion(value, from, to), expected, `${value} ${from} -> ${to}`);
  for (const { stock, final, total, unit, ...expected } of reference.dilution) {
    assert.deepEqual(stockDilution(stock, final, total, unit), expected, `${stock}× -> ${final}× in ${total} ${unit}`);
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
