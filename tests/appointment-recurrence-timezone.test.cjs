const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const file = path.resolve(__dirname, "../src/utils/generateOccurrences.ts");
const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2015, esModuleInterop: true },
}).outputText;
const moduleUnderTest = { exports: {} };
new Function("require", "module", "exports", compiled)(
  createRequire(file), moduleUnderTest, moduleUnderTest.exports,
);
const { generateOccurrences, RecurrenceTimeError } = moduleUnderTest.exports;

test("recurring appointments retain San Antonio wall time across DST on any server timezone", () => {
  const previous = process.env.TZ;
  try {
    for (const zone of ["America/Chicago", "America/Los_Angeles", "Asia/Tokyo", "UTC"]) {
      process.env.TZ = zone;
      const start = "2030-03-03T16:00:00.000Z";
      const occurrences = generateOccurrences({
        startDate: new Date(start),
        endDate: new Date("2030-03-18T04:59:59Z"),
        frequency: "weekly",
        byWeekday: [0],
      }, start, "2030-03-03T17:00:00.000Z", "America/Chicago");
      assert.deepEqual(occurrences.map((x) => x.start.toISOString()), [
        "2030-03-03T16:00:00.000Z",
        "2030-03-10T15:00:00.000Z",
        "2030-03-17T15:00:00.000Z",
      ], zone);
      assert.deepEqual(occurrences.map((x) => x.end.toISOString()), [
        "2030-03-03T17:00:00.000Z",
        "2030-03-10T16:00:00.000Z",
        "2030-03-17T16:00:00.000Z",
      ], zone);
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("recurrences reject nonexistent spring-forward wall times", () => {
  assert.throws(() => generateOccurrences({
    startDate: new Date("2030-03-03T08:30:00Z"),
    endDate: new Date("2030-03-11T04:59:59Z"),
    frequency: "weekly",
  }, "2030-03-03T08:30:00Z", "2030-03-03T09:30:00Z", "America/Chicago"), RecurrenceTimeError);
});

test("weekly recurrences without selected weekdays use the start day and preserve overnight duration", () => {
  const start = "2030-11-02T04:30:00Z";
  const occurrences = generateOccurrences({
    startDate: new Date(start),
    frequency: "weekly",
    count: 2,
  }, start, "2030-11-02T06:30:00Z", "America/Chicago");
  assert.deepEqual(occurrences.map((x) => [x.start.toISOString(), x.end.toISOString()]), [
    ["2030-11-02T04:30:00.000Z", "2030-11-02T06:30:00.000Z"],
    ["2030-11-09T05:30:00.000Z", "2030-11-09T07:30:00.000Z"],
  ]);
});
