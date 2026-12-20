const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function load(relative, overrides = {}) {
  const file = path.resolve(__dirname, relative);
  const js = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const nativeRequire = createRequire(file);
  const module = { exports: {} };
  new Function("require", "module", "exports", js)(
    (name) => overrides[name] || nativeRequire(name), module, module.exports,
  );
  return module.exports;
}

const shared = load("../src/services/mobileCustomerVisitV2.ts");
const service = load("../src/services/mobileCustomerListV2.service.ts", {
  "./mobileCustomerVisitV2": shared,
});
const { createMobileCustomerListV2Controller } = load(
  "../src/controllers/mobileCustomerListV2.controller.ts",
  { "../services/mobileCustomerListV2.service": service },
);

function row(id, date, fields = {}) {
  return {
    id, document_id: `doc-${id}`, service_date: new Date(date),
    name: null, first_name: "Jane", last_name: "Doe", email: null,
    phone: null, phone_number: null, dob: null, date_of_birth: null,
    service: "piercing", address_one: null, city: null, state: null,
    postal_code: null, appointment_id: null, ...fields,
  };
}

function setup(rows = []) {
  let args;
  let calls = 0;
  const db = { newCustomerSignIn: { findMany: async (value) => {
    calls++;
    args = value;
    return rows;
  } } };
  return { list: service.createMobileCustomerListV2Service(db), args: () => args, calls: () => calls };
}

test("groups by legacy email-first identity, projects list fields and documents gaps", async () => {
  const db = setup([
    row("a", "2026-12-01", { email: " Jane@Example.test ", phone: "5125551234", medical_condition: "private" }),
    row("b", "2026-11-01", { email: "jane@example.test", phone: "9999999999" }),
    row("c", "2026-10-01", { phone: "+1 (512) 555-1234" }),
    row("d", "2026-09-01", { phone_number: "5125551234" }),
    row("e", "2026-08-01", { phone: "123" }),
    row("f", "2026-07-01", { phone: "123" }),
  ]);
  const result = await db.list({}, new Date("2026-12-20T12:00:00Z"));
  assert.deepEqual(result.data.map((item) => item.visitCount), [2, 2, 1, 1]);
  assert.deepEqual(result.data.map((item) => item.type_of_customer), ["normal", "normal", "risk", "risk"]);
  assert.deepEqual(result.customerTypeCounts, { new: 0, normal: 2, regular: 0, vip: 0, risk: 2 });
  assert.equal(result.data[0].name, "Jane Doe");
  assert.equal(result.data[0].latestVisit.id, "a");
  assert.equal(result.data[0].signInCustomer.id, "a");
  assert.equal(result.data[0].totalSpent, null);
  assert.equal(result.data[0].visits[0].spending_amount, null);
  assert.equal(result.data[0].visits[0].updatedAt, null);
  assert.equal(result.data[0].visits[0].medical_condition, undefined);
  assert.equal(result.data[0].visits[0].createdAt.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(result.summaryAnalytics, null);
  assert.deepEqual(result.array_of_form_bookings, []);
  assert.match(result.parity.visitDate, /not_legacy/);
  assert.match(result.parity.scope, /not_complete/);
  assert.match(result.parity.spending, /unavailable/);
  assert.equal(result.parity.formBookings, "not_included");
  assert.equal(result.parity.truncated, false);
  assert.deepEqual(db.args().where, {});
  assert.deepEqual(db.args().orderBy, [{ service_date: "desc" }, { id: "desc" }]);
  assert.equal(db.args().take, 101);
  assert.equal(db.args().select.original_response, undefined);
});

test("bounds visits before grouping and detects truncation without claiming complete counts", async () => {
  const rows = Array.from({ length: 101 }, (_, i) =>
    row(String(i), "2026-12-01", { email: "a@example.test" }));
  const result = await setup(rows).list({}, new Date("2026-12-20T12:00:00Z"));
  assert.equal(result.data[0].visitCount, 100);
  assert.equal(result.data[0].type_of_customer, "vip");
  assert.equal(result.parity.truncated, true);
  assert.match(result.parity.customerType, /not_complete_history/);
});

test("validates paired inclusive UTC service-date filters before querying", async () => {
  const db = setup();
  await db.list({ start_date: "2026-01-01", end_date: "2026-01-31T23:59:59.999-02:00" });
  assert.deepEqual(db.args().where.service_date, {
    gte: new Date("2026-01-01T00:00:00Z"),
    lte: new Date("2026-02-01T00:00:00Z"),
  });
  for (const query of [
    { start_date: "2026-01-01" },
    { end_date: "2026-01-01" },
    { start_date: "", end_date: "2026-01-01" },
    { start_date: ["2026-01-01"], end_date: "2026-01-01" },
    { start_date: "2026-02-30", end_date: "2026-03-01" },
    { start_date: "2026-01-01T01:00:00", end_date: "2026-01-02" },
    { start_date: "2026-01-02", end_date: "2026-01-01" },
  ]) {
    await assert.rejects(() => db.list(query), service.MobileCustomerListV2InputError);
  }
  assert.equal(db.calls(), 1);
});

test("classification thresholds and four-month cutoff use returned service dates", async () => {
  const now = new Date("2026-12-20T12:00:00Z");
  for (const [count, expected] of [[1, "new"], [2, "normal"], [3, "regular"], [9, "regular"], [10, "vip"]]) {
    const rows = Array.from({ length: count }, (_, i) => row(String(i), "2026-12-01", { email: "a@example.test" }));
    assert.equal((await setup(rows).list({}, now)).data[0].type_of_customer, expected);
  }
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - 4);
  for (const [date, expected] of [[cutoff, "new"], [new Date(cutoff.getTime() - 1), "risk"]]) {
    assert.equal((await setup([row("a", date)]).list({}, now)).data[0].type_of_customer, expected);
  }
});

function response() {
  return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
}

test("unmounted controller delegates and handles invalid inputs and internal errors", async () => {
  const handler = createMobileCustomerListV2Controller(setup().list);
  const ok = response();
  await handler({ query: {} }, ok);
  assert.equal(ok.body.success, true);
  const invalid = response();
  await handler({ query: { start_date: "bad" } }, invalid);
  assert.equal(invalid.statusCode, 400);
  const failed = response();
  await createMobileCustomerListV2Controller(async () => { throw new Error("secret"); })({ query: {} }, failed);
  assert.equal(failed.statusCode, 500);
  assert.deepEqual(failed.body, { error: "Internal server error" });
});
