const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { Prisma } = require("@prisma/client");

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
  const queries = [];
  let activeQueries = 0;
  let maxActiveQueries = 0;
  const appointment = [{ id: "booking", customerName: "Example" }];
  const dateOf = (row) =>
    new Date(`${row.today_key.slice(4)}-${row.today_key.slice(0, 2)}-${row.today_key.slice(2, 4)}T00:00:00Z`);
  const withConnection = async (fn) => {
    activeQueries++;
    maxActiveQueries = Math.max(maxActiveQueries, activeQueries);
    try {
      await new Promise((resolve) => setImmediate(resolve));
      if (activeQueries > 1) throw new Error("Connection pool exhausted");
      return fn();
    } finally {
      activeQueries--;
    }
  };
  const prisma = {
    newCustomerSignIn: {
      findFirst: async (args) => {
        if (failLatest) throw new Error("Database unavailable");
        assert.deepEqual(args, {
          orderBy: { service_date: "desc" },
          select: { service_date: true },
        });
        const dates = rows.map(dateOf);
        return dates.length ? { service_date: new Date(Math.max(...dates)) } : null;
      },
    },
    appointment: { findMany: async () => withConnection(() => appointment) },
    $queryRaw: async (query) => withConnection(() => {
      queries.push(query);
      const [start, end] = query.values;
      const hasCursor = query.sql.includes('AND (s."service_date"');
      const cursor = hasCursor ? query.values.slice(2, 5) : null;
      const limitIndex = hasCursor ? 5 : 2;
      const limit = query.values[limitIndex];
      const keys = new Set(query.values.slice(limitIndex + 1));
      return rows.map((row) => ({
        ...row, service_date: dateOf(row), id: row.id ?? row.document_id,
      })).filter((row) =>
        row.service_date >= start && row.service_date <= end &&
        (!cursor || row.service_date > cursor[0] ||
          (row.service_date.getTime() === cursor[0].getTime() &&
            (row.document_id > cursor[1] ||
              (row.document_id === cursor[1] && row.id > cursor[2])))),
      ).sort((a, b) =>
        a.service_date - b.service_date ||
        a.document_id.localeCompare(b.document_id) || a.id.localeCompare(b.id),
      ).slice(0, limit).map((row) => ({
        ...row,
        original_response: row.original_response && typeof row.original_response === "object" &&
          !Array.isArray(row.original_response)
          ? Object.fromEntries(Object.entries(row.original_response).filter(([key]) => keys.has(key)))
          : row.original_response,
      }));
    }),
  };
  function load(relativePath) {
    const file = path.resolve(__dirname, relativePath);
    const source = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText;
    const nativeRequire = createRequire(file);
    const localRequire = (name) => {
      if (name === "@prisma/client") return { Prisma, PrismaClient: class { constructor() { return prisma; } } };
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
    getQueries: () => queries,
    getMaxActiveQueries: () => maxActiveQueries,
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
  const { legacy, v2, getQueries, getMaxActiveQueries } = createControllers();
  const body = { startDate: "2026-01-01", endDate: "2026-01-02", artist: "All" };
  const original = await run(legacy, body);
  const result = await run(v2, body);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.data, original.body.data.map(paymentFields));
  assert.deepEqual(result.body.tattooData, original.body.tattooData.map(paymentFields));
  assert.deepEqual(result.body.count, original.body.count);
  assert.deepEqual(result.body.bookedAppointments, original.body.bookedAppointments);
  assert.equal(getQueries()[0].values[0].toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(getQueries()[0].values[1].toISOString(), "2026-01-02T00:00:00.000Z");
  assert.equal(getMaxActiveQueries(), 1);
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
  const { v2, getQueries } = createControllers();
  for (const body of [
    { startDate: "2026-02-30", endDate: "2026-03-01", artist: "All" },
    { startDate: "2026-01-03", endDate: "2026-01-01", artist: "All" },
    { startDate: "2026-01-01", endDate: "2026-01-02" },
  ]) {
    assert.equal((await run(v2, body)).statusCode, 400);
  }
  assert.equal(getQueries().length, 0);
});

test("V2 explicitly fails when a saved snapshot is malformed", async () => {
  for (const original_response of [
    null, [], { status: 1 }, { artist: 1 }, { transactions: {} }, { transactions: [null] },
  ]) {
    const { v2 } = createControllers([{ today_key: "01012026", document_id: "a", original_response }]);
    const result = await run(v2, { startDate: "2026-01-01", endDate: "2026-01-01", artist: "All" });
    assert.equal(result.statusCode, 500);
    assert.equal(result.body.message, "Failed to fetch Payment V2 report.");
  }
});

test("V2 reads multiple pages across a year without skipping or duplicating records", async () => {
  const rows = Array.from({ length: 4501 }, (_, index) => {
    const document_id = String(index).padStart(4, "0");
    const today_key = index < 2200 ? "01012026" : index < 4500 ? "08142026" : "12202026";
    return {
      today_key, document_id,
      original_response: {
        id: document_id, status: index % 2 ? "Paid" : "done", color: "black",
        artist: "Zoe", price: index, privateField: "private",
      },
    };
  });
  const { v2, getQueries, getMaxActiveQueries } = createControllers(rows);
  const result = await run(v2, { startDate: "2026-01-01", endDate: "2026-12-20", artist: "All" });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.data.length, 4501);
  assert.equal(result.body.tattooData.length, 4501);
  assert.equal(result.body.count.totalCountTattooFormPaid, 2251);
  assert.deepEqual(result.body.data.map((item) => item.id), rows.map((row) => row.document_id));
  assert.equal(getQueries().length, 3);
  assert.equal(getMaxActiveQueries(), 1);
  assert.ok(result.body.data.every((item) => !("privateField" in item)));
});

test("V2 preserves missing and null snapshot fields", async () => {
  const { v2 } = createControllers([
    { today_key: "01012026", document_id: "a", original_response: {
      id: "a", status: "paid", color: "piercing", price: null, transactions: null,
    } },
  ]);
  const result = await run(v2, { startDate: "2026-01-01", endDate: "2026-01-01", artist: "All" });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.data[0].price, null);
  assert.equal("priceSaline" in result.body.data[0], false);
  assert.equal("transactions" in result.body.data[0], false);
});
