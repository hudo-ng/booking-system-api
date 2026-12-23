const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const file = path.resolve(__dirname, "../src/jobs/dailyCustomerSignInImport.ts");
const source = ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;

function scheduler(instant, importDate, enabled = true) {
  let now = Date.parse(instant);
  let tick;
  const logs = [];
  const dayjs = require("dayjs");
  const clockDayjs = Object.assign(() => dayjs(now), dayjs);
  const nativeRequire = createRequire(file);
  const module = { exports: {} };
  new Function("require", "module", "exports", "process", "Date", "setInterval", "console", source)(
    (name) => {
      if (name === "dayjs") return { __esModule: true, default: clockDayjs };
      if (name === "../controllers/newCustomerSignInDate.controller") return { importSignInsForDate: importDate };
      return nativeRequire(name);
    },
    module, module.exports, { env: { SIGN_IN_DAILY_IMPORT_ENABLED: enabled ? "true" : "false" } },
    class extends Date { static now() { return now; } },
    (callback, interval) => {
      assert.equal(interval, 60000);
      tick = callback;
      return { unref() {} };
    },
    { info: (message) => logs.push(message), warn: (message) => logs.push(message), error: (message) => logs.push(message) },
  );
  module.exports.startDailyCustomerSignInImportScheduler();
  return {
    advanceTo: async (time) => {
      now = Date.parse(time);
      tick();
      await new Promise((resolve) => setImmediate(resolve));
    },
    flush: () => new Promise((resolve) => setImmediate(resolve)),
    logs,
    hasTimer: () => Boolean(tick),
  };
}

const success = () => ({
  statusCode: 200,
  body: {
    success: true, fetched: 2, inserted: 2, skipped: 0, invalid_amounts: 0,
    invalid_existing_amounts: 0, invalid_transaction_amounts: 0, non_array_transactions: 0,
  },
});

test("imports yesterday at 6 a.m. San Antonio time once per day", async () => {
  const calls = [];
  const job = scheduler("2026-12-22T11:59:00Z", async (date) => { calls.push(date); return success(); });
  await job.flush();
  assert.deepEqual(calls, []);
  await job.advanceTo("2026-12-22T12:00:00Z");
  assert.deepEqual(calls, ["2026-12-21"]);
  await job.advanceTo("2026-12-22T12:01:00Z");
  assert.equal(calls.length, 1);
  await job.advanceTo("2026-12-23T12:00:00Z");
  assert.deepEqual(calls, ["2026-12-21", "2026-12-22"]);
});

test("uses local calendar dates across both daylight saving changes", async () => {
  for (const [time, expected] of [
    ["2026-03-08T11:00:00Z", "2026-03-07"],
    ["2026-11-01T12:00:00Z", "2026-10-31"],
  ]) {
    const calls = [];
    const job = scheduler(time, async (date) => { calls.push(date); return success(); });
    await job.flush();
    assert.deepEqual(calls, [expected]);
  }
});

test("retries a failure after 15 minutes without overlapping active runs", async () => {
  const calls = [];
  let finish;
  const job = scheduler("2026-12-22T12:00:00Z", (date) => {
    calls.push(date);
    if (calls.length === 1) return new Promise((resolve) => { finish = resolve; });
    return Promise.resolve(success());
  });
  await job.advanceTo("2026-12-22T12:01:00Z");
  assert.equal(calls.length, 1);
  finish({ statusCode: 502, body: { success: false, message: "Source request failed" } });
  await job.flush();
  await job.advanceTo("2026-12-22T12:15:00Z");
  assert.equal(calls.length, 1);
  await job.advanceTo("2026-12-22T12:16:00Z");
  assert.deepEqual(calls, ["2026-12-21", "2026-12-21"]);
  assert.ok(job.logs.some((message) => message.includes("Source request failed")));
});

test("can disable the automatic import", async () => {
  const calls = [];
  const job = scheduler("2026-12-22T12:00:00Z", async (date) => { calls.push(date); return success(); }, false);
  await job.flush();
  assert.equal(job.hasTimer(), false);
  assert.deepEqual(calls, []);
});

test("logs warning counts without logging source values", async () => {
  const result = success();
  result.body.invalid_amounts = 1;
  result.body.invalid_amount_details = [{ value: "private source value" }];
  const job = scheduler("2026-12-22T12:00:00Z", async () => result);
  await job.flush();
  assert.ok(job.logs.some((message) => message.includes("invalid_amounts=1")));
  assert.ok(job.logs.some((message) => message.includes("needs data review")));
  assert.ok(job.logs.every((message) => !message.includes("private source value")));
});

test("unexpected errors are sanitized and retried", async () => {
  let attempts = 0;
  const job = scheduler("2026-12-22T12:00:00Z", async () => {
    attempts++;
    if (attempts === 1) throw new Error("private source value");
    return success();
  });
  await job.flush();
  assert.ok(job.logs.some((message) => message.includes("will retry")));
  assert.ok(job.logs.every((message) => !message.includes("private source value")));
  await job.advanceTo("2026-12-22T12:15:00Z");
  assert.equal(attempts, 2);
});
