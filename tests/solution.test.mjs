import assert from "node:assert/strict";
import test from "node:test";
import { prepareSolution } from "../public/reader.js";

const dry = {dry: true, solute: "4", soluteUnit: "µg", target: "50", targetUnit: "ng/µL"};
const stock = {dry: false, volume: "40", volumeUnit: "µL", start: "100", startUnit: "ng/µL",
  target: "50", targetUnit: "ng/µL", mix: false, added: "10", addedUnit: "µg/mL"};

test("dry solute uses the final volume and the appropriate concentration basis", () => {
  assert.equal(prepareSolution(dry).volume, "80 µL");
  for (const [input, volume] of [
    [{targetUnit: "µg/mL"}, "80 µL"],
    [{solute: "1", soluteUnit: "g", target: "1", targetUnit: "g/L"}, "1 L"],
    [{solute: "5", soluteUnit: "nmol", targetUnit: "µM"}, "100 µL"],
    [{solute: "1", soluteUnit: "mg", target: "1", targetUnit: "mM", mw: "100"}, "10 mL"],
    [{solute: "5", soluteUnit: "nmol", target: "1", targetUnit: "mg/mL", mw: "1000"}, "5 µL"],
  ]) assert.equal(prepareSolution({...dry, ...input}).volume, volume);
  assert.deepEqual(prepareSolution(dry).formula, ["Read: solute 4 µg, target 50 ng/µL", "0.000004 g ÷ 0.05 g/L = 80 µL"]);
  assert.equal(prepareSolution({...dry, solute: "1,5", soluteUnit: "mg", targetUnit: "mM", mw: "180,16"}).formula[0],
    "Read: solute 1.5 mg, target 50 mM, molecular weight 180.16 g/mol", "comma inputs show with a point");
});

test("fixed starting volume gives added liquid and final volume, including a second solution", () => {
  const diluted = prepareSolution(stock);
  assert.equal(diluted.volume, "40 µL");
  assert.match(prepareSolution({...stock, start: "50.00000000001"}).formula[1], /× \(1 × 10⁻¹¹\) ÷/);
  assert.match(prepareSolution({...stock, mix: true, added: "49.99999999999"}).formula[1], /÷ \(1 × 10⁻¹¹\) =/);
  assert.match(diluted.detail, /Final volume 80 µL/);
  assert.deepEqual(diluted.formula, ["Read: starting 100 ng/µL, volume 40 µL, target 50 ng/µL", "40 µL × (100 − 50) ÷ (50 − 0) = 40 µL"]);
  assert.deepEqual(prepareSolution({...stock, start: "50", mix: true, added: "0,5"}).formula, [
    "Read: starting 50 ng/µL, volume 40 µL, target 50 ng/µL, added liquid 0.5 µg/mL", "The starting solution already has the target concentration."]);
  for (const [changes, expected] of [
    [{mix: true}, "50 µL"],
    [{start: "10", added: "100", mix: true}, "32 µL"],
    [{start: "0", added: "100", mix: true}, "40 µL"],
    [{start: "1", startUnit: "mM", target: "500", targetUnit: "µM"}, "40 µL"],
    [{start: "50", mix: true, added: "50"}, "0 µL"],
    [{start: "50.00000000001"}, "8 × 10⁻¹² µL"],
  ]) assert.equal(prepareSolution({...stock, ...changes}).volume, expected);
});

test("invalid inputs never leave a numerical answer", () => {
  for (const input of [
    {...dry, solute: ""}, {...dry, target: "0"}, {...dry, solute: "-1"}, {...dry, solute: "NaN"},
    {...dry, soluteUnit: "mL"}, {...dry, targetUnit: "g"}, {...dry, targetUnit: "M"},
    {...dry, solute: "1e-15", soluteUnit: "ng", target: "1e15", targetUnit: "mg/mL"},
    {...stock, target: "101"}, {...stock, mix: true, added: "50"}, {...stock, mix: true, added: "60"},
    {...stock, startUnit: "µM"}, {...stock, mix: true, addedUnit: "M"}, {...stock, volumeUnit: "µg"},
    {...stock, volume: "0"}, {...stock, mix: true, added: "-1"}, {...stock, start: "1e16"},
  ]) {
    const result = prepareSolution(input);
    assert.ok(result.problem);
    assert.equal(result.volume, undefined);
  }
});
