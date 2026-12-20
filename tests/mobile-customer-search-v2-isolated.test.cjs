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
const serviceModule = load("../src/services/mobileCustomerSearchV2.service.ts", {
  "./mobileCustomerVisitV2": shared,
});
const { createMobileCustomerSearchV2Service } = serviceModule;
const { createMobileCustomerSearchV2Controller } = load(
  "../src/controllers/mobileCustomerSearchV2.controller.ts",
  { "../services/mobileCustomerSearchV2.service": serviceModule },
);

function row(id, date, fields = {}) {
  return {
    id, document_id: `doc-${id}`, service_date: new Date(date),
    name: null, first_name: "Jane", last_name: "Doe", email: "Jane@Example.test",
    phone: null, phone_number: null, dob: null, date_of_birth: null,
    service: "piercing", address_one: null, city: null, state: null,
    postal_code: null, appointment_id: null, ...fields,
  };
}

function setup(rows = []) {
  let args;
  const db = { newCustomerSignIn: { findMany: async (value) => { args = value; return rows; } } };
  return { search: createMobileCustomerSearchV2Service(db), args: () => args };
}

test("groups matched visits by normalized phone, then email, then id and flags unavailable parity", async () => {
  const { search, args } = setup([
    row("a", "2026-12-01", { phone: "+1 (512) 555-1234", medical_condition: "private" }),
    row("b", "2026-11-01", { phone: "5125551234", email: "other@example.test" }),
    row("c", "2026-10-01", { email: " A@EXAMPLE.TEST " }),
    row("d", "2026-09-01", { email: "a@example.test" }),
    row("e", "2026-08-01", { email: null }),
    row("f", "2026-07-01", { email: null }),
  ]);
  const result = await search("Jane", "name", new Date("2026-12-20"));
  assert.deepEqual(result.data.map((group) => group.visitCount), [2, 2, 1, 1]);
  assert.deepEqual(result.data.map((group) => group.type_of_customer), ["normal", "normal", "risk", "risk"]);
  assert.equal(result.data[0].name, "Jane Doe");
  assert.equal(result.data[0].latestVisit.id, "a");
  assert.equal(result.data[0].signInCustomer.id, "a");
  assert.equal(result.data[0].totalSpent, null);
  assert.equal(result.data[0].visits[0].spending_amount, null);
  assert.equal(result.data[0].visits[0].medical_condition, undefined);
  assert.equal(result.parity.spending, "unavailable");
  assert.match(result.parity.visitDate, /not_legacy/);
  assert.match(result.parity.scope, /not_complete_history/);
  assert.equal(args().take, 100);
  assert.deepEqual(args().orderBy, [{ service_date: "desc" }, { id: "desc" }]);
  assert.equal(args().select.original_response, undefined);
});

test("search filters normalize fields, support split names, and never query for empty or wildcard input", async () => {
  const db = setup();
  await db.search(" +1 (512) 555-1234 ", "phone");
  assert.deepEqual(db.args().where.OR[0], { phone: { contains: "5125551234", mode: "insensitive" } });
  assert.deepEqual(db.args().where.OR[1], { phone_number: { contains: "5125551234", mode: "insensitive" } });
  await db.search("Jane@EXAMPLE.test", "email");
  assert.deepEqual(db.args().where, { email: { contains: "jane@example.test", mode: "insensitive" } });
  await db.search(" ane Do ", "name");
  assert.deepEqual(db.args().where.OR[3].AND, [
    { first_name: { endsWith: "ane", mode: "insensitive" } },
    { last_name: { startsWith: "Do", mode: "insensitive" } },
  ]);
  await db.search("Jane", undefined);
  assert.equal(db.args().where.OR.length, 4);
  for (const bad of [null, "", "  ", "(-) ", "%", "_", "\\", "a".repeat(201)]) {
    await assert.rejects(() => db.search(bad, "phone"), serviceModule.MobileCustomerSearchInputError);
  }
});

test("customer type thresholds match existing search using the service date approximation", async () => {
  for (const [count, expected] of [[1, "new"], [2, "normal"], [3, "regular"], [9, "regular"], [10, "vip"]]) {
    const rows = Array.from({ length: count }, (_, i) => row(String(i), "2026-12-01"));
    const result = await setup(rows).search("jane", "name", new Date("2026-12-20"));
    assert.equal(result.data[0].type_of_customer, expected);
  }
  const now = new Date("2026-12-20T12:00:00Z");
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - 4);
  for (const [date, expected] of [[cutoff, "new"], [new Date(cutoff.getTime() - 1), "risk"]]) {
    const result = await setup([row("boundary", date)]).search("jane", "name", now);
    assert.equal(result.data[0].type_of_customer, expected);
  }
});

function response() {
  return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
}

test("unmounted controller delegates to caller-injected service and handles errors", async () => {
  const db = setup([]);
  const handler = createMobileCustomerSearchV2Controller(db.search);
  const ok = response();
  await handler({ body: { query: "jane", searchType: "name" } }, ok);
  assert.equal(ok.body.success, true);
  const invalid = response();
  await handler({ body: {} }, invalid);
  assert.equal(invalid.statusCode, 400);
  const failed = response();
  await createMobileCustomerSearchV2Controller(async () => { throw new Error("secret"); })({ body: {} }, failed);
  assert.deepEqual(failed.body, { error: "Internal server error" });
  assert.equal(failed.statusCode, 500);
});
