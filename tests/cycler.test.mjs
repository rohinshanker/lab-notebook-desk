import assert from "node:assert/strict";
import { test } from "node:test";

import { describeProgram, emptyDraft, formatDuration, holdStep, parseDuration, validate } from "../public/cycler.js";

test("durations accept bare seconds, m:ss and h:mm:ss", () => {
  assert.equal(parseDuration("90"), 90);
  assert.equal(parseDuration(" 5 "), 5);
  assert.equal(parseDuration("1:30"), 90);
  assert.equal(parseDuration("0:01"), 1);
  assert.equal(parseDuration("1:00:00"), 3600);
  assert.equal(parseDuration("359999"), 359999);
  for (const bad of ["", "1:60", "1.5", "-5", "1234567", "1:2", "a", null, undefined]) assert.equal(parseDuration(bad), null, String(bad));
});

test("bare seconds and their canonical form give the same program", () => {
  const program = (time) => validate({ ...emptyDraft(), steps: [holdStep("95", time)] });
  const bare = program("90");
  assert.deepEqual(bare.errors, []);
  assert.deepEqual(bare.program, program("1:30").program);
  assert.equal(bare.program.steps[0].seconds, 90);
  assert.match(describeProgram(bare.program), /for 1:30\./);
  assert.equal(formatDuration(parseDuration("3725")), "1:02:05");
});

test("out-of-range seconds are rejected with the accepted formats named", () => {
  for (const time of ["0", "360000"]) {
    const { errors } = validate({ ...emptyDraft(), steps: [holdStep("95", time)] });
    assert.equal(errors.length, 1, time);
    assert.equal(errors[0].path, "steps.0.time");
    assert.match(errors[0].message, /seconds \(90\), m:ss \(1:30\) or h:mm:ss/);
  }
});

test("Forever ignores the time text", () => {
  const { errors, program } = validate({ ...emptyDraft(), steps: [holdStep("4", "", true)] });
  assert.deepEqual(errors, []);
  assert.equal(program.steps[0].forever, true);
});
