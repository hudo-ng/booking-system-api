const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const fixtures = [
  {
    today_key: "01012026", document_id: "a",
    original_response: {
      id: "a", status: "paid", color: "piercing", artist: "Nicole",
      firstName: "Example", lastName: "Customer", price: 40, priceJewelry: 12,
      priceSaline: 3, taxTotal: 1.24, paid_by: "card", card: 56,
      signedDate: "01-01-2026 10:00 am", medicalCondition: "private",
    },
  },
  {
    today_key: "01012026", document_id: "b",
    original_response: {
      id: "b", status: "Paid", color: "black", artist: "Zoe", price: "100",
      paid_money: 80, deposit: 20, deposit_has_been_used: true, appointment_id: "booking",
      transactions: [{ id: "tx", total: 80, cash: 0, card: 80, created_at: { _seconds: 1 }, internal: "private" }],
    },
  },
  {
    today_key: "01022026", document_id: "c",
    original_response: { id: "c", status: "done", color: "black", artist: "Zoe", price: 50 },
  },
  {
    today_key: "01022026", document_id: "d",
    original_response: { id: "d", status: "pending", color: "black", artist: "Zoe" },
  },
];

function createControllers(rows = fixtures, { failLatest = false } = {}) {
  let query;
  const appointment = [{ id: "booking", customerName: "Example" }];
  const prisma = {
    newCustomerSignIn: {
      findFirst: async (args) => {
        if (failLatest) throw new Error("Database unavailable");
        assert.deepEqual(args, {
          orderBy: { service_date: "desc" },
          select: { service_date: true },
        });
        const dates = rows.map((row) =>
          new Date(`${row.today_key.slice(4)}-${row.today_key.slice(0, 2)}-${row.today_key.slice(2, 4)}T00:00:00Z`));
        return dates.length ? { service_date: new Date(Math.max(...dates)) } : null;
      },
      findMany: async (args) => {
        query = args;
        const { gte, lte } = args.where.service_date;
        return rows.filter((row) => {
          const date = new Date(`${row.today_key.slice(4)}-${row.today_key.slice(0, 2)}-${row.today_key.slice(2, 4)}T00:00:00Z`);
          return date >= gte && date <= lte;
        });
      },
    },
    appointment: { findMany: async () => appointment },
  };
  function load(relativePath) {
    const file = path.resolve(__dirname, relativePath);
    const source = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText;
    const nativeRequire = createRequire(file);
    const localRequire = (name) => {
      if (name === "@prisma/client") return { PrismaClient: class { constructor() { return prisma; } } };
      if (name === "axios") return {
        post: async (_url, { endDate }) => ({
          data: { data: rows.filter((row) => row.today_key === endDate).map((row) => row.original_response) },
        }),
      };
      if (name.startsWith("../")) return {};
      return nativeRequire(name);
    };
    const module = { exports: {} };
    new Function("require", "module", "exports", "console", source)(
      localRequire, module, module.exports, { error: () => {} },
    );
    return module.exports;
  }
  return {
    v2: load("../src/controllers/paymentReportV2.controller.ts").getPaymentReportV2,
    latest: load("../src/controllers/paymentReportV2.controller.ts").getLatestPaymentReportDate,
    legacy: load("../src/controllers/workShift.controller.ts").getPaymentReport,
    getQuery: () => query,
  };
}

async function run(controller, body) {
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return body; },
  };
  await controller({ body }, response);
  return response;
}

function paymentFields(item) {
  const result = { ...item };
  delete result.medicalCondition;
  if (result.transactions) {
    result.transactions = result.transactions.map(({ id, created_at, total, cash, card }) =>
      ({ id, created_at, total, cash, card }));
  }
  return result;
}

test("latest imported date covers all sign-ins, independent of report filters", async () => {
  const { latest, v2 } = createControllers();
  const result = await run(latest);
  assert.equal(result.body.latest_date, "2026-01-02");
  const report = await run(v2, {
    startDate: "2026-01-01", endDate: "2026-01-01", artist: "Nicole",
  });
  assert.equal(report.body.data.length, 1);
  assert.equal((await run(latest)).body.latest_date, "2026-01-02");
});

test("latest imported date is null when no sign-ins exist", async () => {
  const { latest } = createControllers([]);
  const result = await run(latest);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body, { latest_date: null });
});

test("latest imported date reports database failures", async () => {
  const { latest } = createControllers(fixtures, { failLatest: true });
  const result = await run(latest);
  assert.equal(result.statusCode, 500);
  assert.deepEqual(result.body, { message: "Failed to fetch latest imported sign-in date." });
});

test("V2 matches legacy payment results, counts, dates and transaction fields", async () => {
  const { legacy, v2, getQuery } = createControllers();
  const body = { startDate: "2026-01-01", endDate: "2026-01-02", artist: "All" };
  const original = await run(legacy, body);
  const result = await run(v2, body);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.data, original.body.data.map(paymentFields));
  assert.deepEqual(result.body.tattooData, original.body.tattooData.map(paymentFields));
  assert.deepEqual(result.body.count, original.body.count);
  assert.deepEqual(result.body.bookedAppointments, original.body.bookedAppointments);
  assert.equal(getQuery().where.service_date.gte.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(getQuery().where.service_date.lte.toISOString(), "2026-01-02T00:00:00.000Z");
  assert.equal(result.body.data[0].medicalCondition, undefined);
  assert.equal(result.body.data[1].transactions[0].internal, undefined);
});

test("V2 preserves case-insensitive artist filtering and unfiltered tattoo counts", async () => {
  const { legacy, v2 } = createControllers();
  const body = { startDate: "2026-01-01", endDate: "2026-01-02", artist: "zOe" };
  const original = await run(legacy, body);
  const result = await run(v2, body);
  assert.deepEqual(result.body.data, original.body.data.map(paymentFields));
  assert.deepEqual(result.body.count, original.body.count);
});

test("V2 rejects invalid dates and missing artists before querying", async () => {
  const { v2, getQuery } = createControllers();
  for (const body of [
    { startDate: "2026-02-30", endDate: "2026-03-01", artist: "All" },
    { startDate: "2026-01-03", endDate: "2026-01-01", artist: "All" },
    { startDate: "2026-01-01", endDate: "2026-01-02" },
  ]) {
    assert.equal((await run(v2, body)).statusCode, 400);
  }
  assert.equal(getQuery(), undefined);
});

test("V2 explicitly fails when a saved snapshot is malformed", async () => {
  const { v2 } = createControllers([
    { today_key: "01012026", document_id: "a", original_response: null },
  ]);
  const result = await run(v2, { startDate: "2026-01-01", endDate: "2026-01-01", artist: "All" });
  assert.equal(result.statusCode, 500);
  assert.equal(result.body.message, "Failed to fetch Payment V2 report.");
});
