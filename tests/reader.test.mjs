import assert from "node:assert/strict";
import test from "node:test";
import { benchlingUrl } from "../public/reader.js";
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
});
