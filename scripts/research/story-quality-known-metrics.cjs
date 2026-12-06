const assert = require("node:assert/strict");
const { metrics } = require("./story-quality-benchmark.cjs");

const cases = [
  { labelStatus: "actionable", expectedPositive: true, actualPositive: true },
  { labelStatus: "actionable", expectedPositive: true, actualPositive: false },
  { labelStatus: "actionable", expectedPositive: false, actualPositive: true },
  { labelStatus: "actionable", expectedPositive: false, actualPositive: false },
  { labelStatus: "insufficient", expectedPositive: false, actualPositive: true },
];

const result = metrics(cases);
assert.deepEqual(
  { tp: result.tp, tn: result.tn, fp: result.fp, fn: result.fn },
  { tp: 1, tn: 1, fp: 1, fn: 1 },
);
assert.equal(result.accuracy, 0.5);
assert.equal(result.precision, 0.5);
assert.equal(result.recall, 0.5);
assert.equal(result.f1, 0.5);
assert.equal(result.specificity, 0.5);
console.log("PASS: known 2x2 metrics and insufficient-evidence denominator.");
