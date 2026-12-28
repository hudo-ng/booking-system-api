const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { Prisma: realPrisma } = require("@prisma/client");

const amountPath = path.resolve(__dirname, "../src/utils/signInAmount.ts");
const amountSource = ts.transpileModule(readFileSync(amountPath, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;
const controllerPath = path.resolve(__dirname, "../src/controllers/newCustomerSignIn.controller.ts");
const source = ts.transpileModule(readFileSync(controllerPath, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;
const dailyPath = path.resolve(__dirname, "../src/controllers/newCustomerSignInDate.controller.ts");
const dailySource = ts.transpileModule(readFileSync(dailyPath, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;
const refreshPath = path.resolve(__dirname, "../src/controllers/newCustomerSignInRefresh.controller.ts");
const refreshSource = ts.transpileModule(readFileSync(refreshPath, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;

function createController() {
  const rows = new Map();
  const transactions = new Map();
  const requested = [];
  const events = [];
  const refreshErrors = [];
  const signInBatches = [];
  const transactionBatches = [];
  let fetch = async () => ({ success: true, data: [] });
  let failSave = false;
  let failSaveAt = 0;
  let saveCalls = 0;
  let failTransactions = false;
  const tx = {
    newCustomerSignIn: {
      create: async ({ data }) => {
        const key = `${data.today_key}:${data.document_id}`;
        if (rows.has(key)) throw Object.assign(new Error("Duplicate sign-in"), { code: "P2002" });
        rows.set(key, { ...data, id: key });
        return { id: key };
      },
      createMany: async ({ data, skipDuplicates }) => {
        assert.equal(skipDuplicates, true);
        signInBatches.push(data.length);
        saveCalls++;
        if (failSave || saveCalls === failSaveAt) {
          throw Object.assign(new Error("private database detail"), { code: "P2028", meta: { code: "22021" } });
        }
        let count = 0;
        for (const row of data) {
          const key = `${row.today_key}:${row.document_id}`;
          if (!rows.has(key)) {
            rows.set(key, { ...row, id: key });
            count++;
          }
        }
        return { count };
      },
      findMany: async ({ where }) => [...rows.values()].filter((row) =>
        row.today_key === where.today_key).map((row) => ({
          ...row,
          transactions: [...transactions.values()].filter((entry) => entry.customer_sign_in_id === row.id),
        })),
      update: async ({ where, data }) => {
        const row = rows.get(where.id);
        if (!row) throw new Error("Missing row");
        rows.set(where.id, { ...row, ...data });
      },
      updateMany: async ({ where, data }) => {
        const row = rows.get(where.id);
        if (!row || row.mapping_version !== where.mapping_version) return { count: 0 };
        rows.set(where.id, { ...row, ...data });
        return { count: 1 };
      },
    },
    newCustomerSignInTransaction: {
      upsert: async ({ where, create, update }) => {
        if (failTransactions) {
          throw Object.assign(new Error("private customer detail"), {
            name: "PrismaClientKnownRequestError", code: "P2028", meta: { code: "22021" },
          });
        }
        const { customer_sign_in_id, source_index } = where.customer_sign_in_id_source_index;
        const key = `${customer_sign_in_id}:${source_index}`;
        transactions.set(key, transactions.has(key) ? { ...transactions.get(key), ...update } : create);
      },
      createMany: async ({ data, skipDuplicates }) => {
        assert.equal(skipDuplicates, true);
        transactionBatches.push(data.length);
        if (failTransactions) throw new Error("transaction save failed");
        let count = 0;
        for (const row of data) {
          const key = `${row.customer_sign_in_id}:${row.source_index}`;
          if (!transactions.has(key)) {
            transactions.set(key, row);
            count++;
          }
        }
        return { count };
      },
    },
  };
  const prisma = {
    $transaction: async (run) => {
      const oldRows = new Map(rows);
      const oldTransactions = new Map(transactions);
      try {
        return await run(tx);
      } catch (error) {
        rows.clear();
        transactions.clear();
        oldRows.forEach((value, key) => rows.set(key, value));
        oldTransactions.forEach((value, key) => transactions.set(key, value));
        throw error;
      }
    },
  };
  const nativeRequire = createRequire(controllerPath);
  const mocks = {
    "@prisma/client": {
      PrismaClient: class { constructor() { return prisma; } },
      Prisma: { Decimal: realPrisma.Decimal, JsonNull: Symbol("JsonNull"), DbNull: Symbol("DbNull") },
    },
    axios: {
      post: async (_url, { endDate }, options) => {
        assert.equal(options.timeout, 20000);
        requested.push(endDate);
        events.push(`fetch:${endDate}`);
        return { data: await fetch(endDate) };
      },
    },
  };
  const amountModule = { exports: {} };
  new Function("require", "module", "exports", amountSource)(
    (name) => name === "@prisma/client" ? mocks[name] : nativeRequire(name),
    amountModule, amountModule.exports,
  );
  const localRequire = (name) =>
    name === "../utils/signInAmount" ? amountModule.exports :
      Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : nativeRequire(name);
  const module = { exports: {} };
  new Function("require", "module", "exports", "console", "setTimeout", source)(
    localRequire, module, module.exports, { error: () => {} }, (callback, milliseconds) => {
      events.push(`delay:${milliseconds}`);
      queueMicrotask(callback);
    },
  );
  const dailyModule = { exports: {} };
  new Function("require", "module", "exports", "console", dailySource)(
    localRequire, dailyModule, dailyModule.exports, { error: () => {} },
  );
  const refreshModule = { exports: {} };
  new Function("require", "module", "exports", "console", "setTimeout", refreshSource)(
    (name) => name === "./newCustomerSignInDate.controller" ? dailyModule.exports : localRequire(name),
    refreshModule, refreshModule.exports, { error: (message) => refreshErrors.push(message) }, (callback, milliseconds) => {
      events.push(`delay:${milliseconds}`);
      queueMicrotask(callback);
    },
  );
  return {
    controller: module.exports.importMonthlyCustomerSignIns,
    dailyController: dailyModule.exports.importCustomerSignInsForDate,
    refreshController: refreshModule.exports.refreshCustomerSignInsForDate,
    refreshMonthlyController: refreshModule.exports.refreshMonthlyCustomerSignIns,
    rows,
    transactions,
    requested,
    events,
    refreshErrors,
    signInBatches,
    transactionBatches,
    setFetch: (fn) => { fetch = fn; },
    setFailSave: (value) => { failSave = value; },
    setFailSaveAt: (value) => { failSaveAt = value; },
    setFailTransactions: (value) => { failTransactions = value; },
  };
}

test("monthly imports wait two seconds between successful days, not before or after", async () => {
  const context = createController();
  const result = await run(context.controller, { year: 2026, month: 2 });
  assert.equal(result.statusCode, 200);
  const expected = [];
  for (let day = 1; day <= 28; day++) {
    if (day > 1) expected.push("delay:2000");
    expected.push(`fetch:02${String(day).padStart(2, "0")}2026`);
  }
  assert.deepEqual(context.events, expected);
});

test("monthly imports do not wait or fetch more days after a failed day", async () => {
  const context = createController();
  context.setFetch(async () => { throw new Error("source unavailable"); });
  const result = await run(context.controller, { year: 2026, month: 2 });
  assert.equal(result.statusCode, 502);
  assert.deepEqual(context.events, ["fetch:02012026"]);
});

async function run(controller, body) {
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return body; },
  };
  await controller({ body }, response);
  return response;
}

test("monthly imports preserve source data and are idempotent by day and document ID", async () => {
  const context = createController();
  const record = {
    id: "document",
    service: "piercing",
    phone: "example",
    price: "12.34",
    priceSaline: 3.25,
    priceJewelry: 6.50,
    priceService: "N-AA- Service($5), Jew6($5.5427)",
    paid_by: "card",
    paid_money: "unparseable",
    city: { name: "example" },
    state: { name: "Texas", isoCode: "TX" },
    tracking_cart: [{ items: [{ name: "item" }] }],
    transactions: [{ id: "payment-1", cash: 12.34, card: 5, voided: true, paid_by: "card", created_at: { _seconds: 1 } }],
  };
  context.setFetch(async (date) => ({
    success: true,
    data: ["02012024", "02022024"].includes(date) ? [record] : [],
  }));
  const first = await run(context.controller, { year: 2024, month: 2 });
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.days.length, 29);
  assert.deepEqual(first.body.totals, {
    fetched: 2, inserted: 2, skipped: 0, invalid_amounts: 2,
    invalid_existing_amounts: 0, invalid_transaction_amounts: 0,
    non_array_transactions: 0, transactions_inserted: 2, existing_rows_enriched: 0,
  });
  const saved = context.rows.get("02012024:document");
  assert.equal(saved.price, "12.34");
  assert.equal(saved.price_saline, "3.25");
  assert.equal(saved.price_jewelry, "6.5");
  assert.equal(saved.price_service, "N-AA- Service($5), Jew6($5.5427)");
  assert.equal(saved.paid_by, "card");
  assert.equal(saved.city, "example");
  assert.equal(saved.state, "Texas");
  assert.deepEqual(saved.tracking_cart, record.tracking_cart);
  assert.equal(saved.paid_money, null);
  assert.deepEqual(saved.original_response, record);
  const transaction = context.transactions.get("02012024:document:0");
  assert.equal(transaction.source_id, "payment-1");
  assert.equal(transaction.cash, "12.34");
  assert.equal(transaction.voided, true);
  assert.deepEqual(transaction.source_created_at, { _seconds: 1 });
  assert.deepEqual(transaction.original_transaction, record.transactions[0]);
  assert.equal(saved.service_date.toISOString(), "2024-02-01T00:00:00.000Z");
  record.price = "99.00";
  const second = await run(context.controller, { year: 2024, month: 2 });
  assert.equal(second.body.totals.inserted, 0);
  assert.equal(second.body.totals.skipped, 2);
  assert.equal(second.body.totals.transactions_inserted, 0);
  assert.equal(saved.price, "12.34");
});

test("invalid month or year is rejected before fetching", async () => {
  const context = createController();
  for (const body of [{ year: 2026, month: 0 }, { year: "2026", month: 2 }, {}]) {
    assert.equal((await run(context.controller, body)).statusCode, 400);
  }
  assert.equal(context.requested.length, 0);
});

test("failed day reports prior progress and can be retried without duplicates", async () => {
  const context = createController();
  context.setFetch(async (date) => date === "02022026"
    ? { name: "Failed" }
    : { success: true, data: [{ id: "document" }] });
  const failed = await run(context.controller, { year: 2026, month: 2 });
  assert.equal(failed.statusCode, 502);
  assert.equal(failed.body.failed_day, "02022026");
  assert.equal(failed.body.completed_days.length, 1);
  context.setFetch(async () => ({ success: true, data: [{ id: "document" }] }));
  const retry = await run(context.controller, { year: 2026, month: 2 });
  assert.equal(retry.body.totals.inserted, 27);
  assert.equal(retry.body.totals.skipped, 1);
});

test("missing and duplicate document IDs fail before writing that day", async () => {
  for (const data of [[{ name: "missing id" }], [{ id: "same" }, { id: "same" }]]) {
    const context = createController();
    context.setFetch(async () => ({ success: true, data }));
    const response = await run(context.controller, { year: 2026, month: 1 });
    assert.equal(response.statusCode, 502);
    assert.equal(context.rows.size, 0);
  }
});

test("source request failure is reported rather than treated as an empty day", async () => {
  const context = createController();
  context.setFetch(async () => { throw new Error("network failure"); });
  const response = await run(context.controller, { year: 2026, month: 1 });
  assert.equal(response.statusCode, 502);
  assert.equal(response.body.failed_day, "01012026");
  assert.equal(response.body.message, "Source request failed");
  assert.equal(context.rows.size, 0);
});

test("database failure is reported without leaking source data", async () => {
  const context = createController();
  context.setFetch(async () => ({ success: true, data: [{ id: "document" }] }));
  context.setFailSave(true);
  const response = await run(context.controller, { year: 2026, month: 1 });
  assert.equal(response.statusCode, 500);
  assert.equal(response.body.message, "Database write failed");
  assert.equal(response.body.completed_days.length, 0);
});

test("reimport enriches previous rows and transactions from the saved snapshot", async () => {
  const context = createController();
  const original = {
    id: "document",
    priceJewelry: 5,
    city: { name: "Old city" },
    transactions: [{ id: "old-payment", total: 5 }],
  };
  context.rows.set("02012026:document", {
    id: "02012026:document", today_key: "02012026", document_id: "document",
    mapping_version: 1, original_response: original,
  });
  context.setFetch(async (date) => ({
    success: true,
    data: date === "02012026"
      ? [{ id: "document", priceJewelry: 99, transactions: [{ id: "new-payment" }] }]
      : [],
  }));
  const response = await run(context.controller, { year: 2026, month: 2 });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.totals.existing_rows_enriched, 1);
  assert.equal(response.body.totals.transactions_inserted, 1);
  assert.equal(context.rows.get("02012026:document").price_jewelry, "5");
  assert.equal(context.rows.get("02012026:document").city, "Old city");
  assert.equal(context.transactions.get("02012026:document:0").source_id, "old-payment");
  const retry = await run(context.controller, { year: 2026, month: 2 });
  assert.equal(retry.body.totals.existing_rows_enriched, 0);
  assert.equal(retry.body.totals.transactions_inserted, 0);
});

test("reimport enriches saved snapshots even when the source record is gone", async () => {
  const context = createController();
  context.rows.set("02012026:document", {
    id: "02012026:document", today_key: "02012026", document_id: "document",
    mapping_version: 1,
    original_response: { id: "document", city: { name: "Old city" }, transactions: [{ id: "payment" }] },
  });
  const response = await run(context.controller, { year: 2026, month: 2 });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.totals.fetched, 0);
  assert.equal(response.body.totals.existing_rows_enriched, 1);
  assert.equal(context.rows.get("02012026:document").city, "Old city");
  assert.equal(context.transactions.get("02012026:document:0").source_id, "payment");
});

test("transaction insertion failure rolls back the day's sign-ins", async () => {
  const context = createController();
  context.setFetch(async () => ({
    success: true, data: [{ id: "document", transactions: [{ id: "payment" }] }],
  }));
  context.setFailTransactions(true);
  const response = await run(context.controller, { year: 2026, month: 1 });
  assert.equal(response.statusCode, 500);
  assert.equal(response.body.failed_day, "01012026");
  assert.equal(context.rows.size, 0);
});

test("unusual transaction data is retained and mapping problems are reported", async () => {
  const context = createController();
  const records = [
    { id: "array", transactions: [null, { id: "same", total: "invalid" }, { id: "same" }] },
    { id: "non-array", transactions: { unexpected: true } },
  ];
  context.setFetch(async (date) => ({
    success: true, data: date === "01012026" ? records : [],
  }));
  const response = await run(context.controller, { year: 2026, month: 1 });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.totals.transactions_inserted, 3);
  assert.equal(response.body.totals.invalid_transaction_amounts, 1);
  assert.equal(response.body.totals.non_array_transactions, 1);
  assert.equal(context.transactions.get("01012026:array:1").total, null);
  assert.deepEqual(context.rows.get("01012026:non-array").original_response, records[1]);
});

test("single-date import matches monthly mapping, batches records, and is idempotent", async () => {
  const records = Array.from({ length: 130 }, (_, index) => ({
    id: `document-${index}`,
    firstName: "Example",
    city: { name: "Example city" },
    state: { name: "Example state" },
    price: "12.34",
    priceJewelry: 8,
    priceSaline: "2.50",
    priceService: "N-AA- Service($5), Jew6($5.5427)",
    paid_by: "card",
    tracking_cart: [{ items: ["example"] }],
    unknownField: { keep: true },
    transactions: [{ id: `transaction-${index}`, total: 12.34, created_at: { _seconds: 1 } }],
  }));
  records[1].priceService = "";
  records[2].priceService = null;
  records[3].priceService = "   ";
  records[4].priceService = 42.5;
  records[0].tax_total = "1.25";
  records[0].tax_jewelry = "0.66";
  records[0].tax_saline = "0.59";
  records[0].transactions[0].voided = true;
  records[1].taxTotal = 0;
  records[1].tax_total = 10;
  const daily = createController();
  const monthly = createController();
  const fetch = async (date) => ({ success: true, data: date === "03132026" ? records : [] });
  daily.setFetch(fetch);
  monthly.setFetch(fetch);

  const result = await run(daily.dailyController, { date: "2026-03-13" });
  const monthlyResult = await run(monthly.controller, { year: 2026, month: 3 });
  assert.equal(result.statusCode, 200);
  assert.equal(monthlyResult.statusCode, 200);
  assert.deepEqual(daily.requested, ["03132026"]);
  assert.deepEqual(daily.signInBatches, [50, 50, 30]);
  assert.deepEqual(daily.transactionBatches, [50, 50, 30]);
  assert.equal(result.body.today_key, "03132026");
  assert.equal(result.body.fetched, 130);
  assert.equal(result.body.inserted, 130);
  assert.equal(result.body.transactions_inserted, 130);
  assert.deepEqual(daily.rows, monthly.rows);
  assert.deepEqual(daily.transactions, monthly.transactions);
  assert.equal(daily.rows.get("03132026:document-0").price_service, records[0].priceService);
  assert.equal(daily.rows.get("03132026:document-1").price_service, "");
  assert.equal(daily.rows.get("03132026:document-2").price_service, null);
  assert.equal(daily.rows.get("03132026:document-3").price_service, "   ");
  assert.equal(daily.rows.get("03132026:document-4").price_service, "42.5");
  assert.equal(daily.rows.get("03132026:document-0").tax_total, "1.25");
  assert.equal(daily.rows.get("03132026:document-0").tax_jewelry, "0.66");
  assert.equal(daily.rows.get("03132026:document-0").tax_saline, "0.59");
  assert.equal(daily.rows.get("03132026:document-1").tax_total, "0");
  assert.equal(daily.transactions.get("03132026:document-0:0").voided, true);
  assert.equal(result.body.invalid_amounts, 0);

  records[0].price = "99.00";
  const retry = await run(daily.dailyController, { date: "2026-03-13" });
  assert.equal(retry.body.inserted, 0);
  assert.equal(retry.body.skipped, 130);
  assert.equal(retry.body.transactions_inserted, 0);
  assert.equal(daily.rows.get("03132026:document-0").price, "12.34");
});

test("single-date import validates dates before fetching", async () => {
  const context = createController();
  for (const body of [
    {}, { date: "03132026" }, { date: "2026-02-29" },
    { date: "1899-12-31" }, { date: "2026-03-13T00:00:00Z" },
  ]) {
    assert.equal((await run(context.dailyController, body)).statusCode, 400);
  }
  assert.deepEqual(context.requested, []);
  const leapDay = await run(context.dailyController, { date: "2024-02-29" });
  assert.equal(leapDay.statusCode, 200);
  assert.equal(leapDay.body.today_key, "02292024");
});

test("single-date import explains each invalid source amount, including on retry", async () => {
  const context = createController();
  context.setFetch(async () => ({ success: true, data: [
    { id: "doc-1", price: "$5", paid_money: "12.12345", tip: "", priceService: "Service($5)" },
    { id: "doc-2", taxTotal: { private: "not returned" }, cash: " ", card: "12345678901234567" },
  ] }));
  const response = await run(context.dailyController, { date: "2026-03-13" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.invalid_amounts, 4);
  assert.deepEqual(response.body.invalid_amount_details, [
    { document_id: "doc-1", field: "price", value_type: "string", value: "$5" },
    { document_id: "doc-2", field: "cash", value_type: "string", value: " " },
    { document_id: "doc-2", field: "card", value_type: "string", value: "12345678901234567" },
    { document_id: "doc-2", field: "taxTotal", value_type: "object" },
  ]);
  assert.equal(context.rows.get("03132026:doc-1").paid_money, "12.1235");
  assert.equal(JSON.stringify(response.body).includes("not returned"), false);
  const retry = await run(context.dailyController, { date: "2026-03-13" });
  assert.equal(retry.body.skipped, 2);
  assert.deepEqual(retry.body.invalid_amount_details, response.body.invalid_amount_details);
});

test("imports and refresh round decimal amounts without duplicating records", async () => {
  const context = createController();
  const record = {
    id: "existing", priceJewelry: 40.64660000000001, price: "1.23445",
    deposit: "-1.23445", paid_money: "9999999999999999.99995",
    transactions: [{ id: "payment", total: "9.99995" }],
  };
  context.setFetch(async (date) => ({
    success: true, data: date === "03132026" ? [record] : [],
  }));
  const imported = await run(context.controller, { year: 2026, month: 3 });
  assert.equal(imported.body.totals.invalid_amounts, 1);
  assert.equal(context.rows.get("03132026:existing").price_jewelry, "40.6466");
  assert.equal(context.rows.get("03132026:existing").price, "1.2345");
  assert.equal(context.rows.get("03132026:existing").deposit, "-1.2345");
  assert.equal(context.rows.get("03132026:existing").paid_money, null);
  assert.equal(context.transactions.get("03132026:existing:0").total, "10.0000");

  const first = await run(context.refreshMonthlyController, { year: 2026, month: 3 });
  const second = await run(context.refreshMonthlyController, { year: 2026, month: 3 });
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(first.body.days[12].invalid_amounts, 1);
  assert.equal(context.rows.size, 1);
  assert.equal(context.transactions.size, 1);
  assert.equal(context.rows.get("03132026:existing").price_jewelry, "40.6466");
  assert.equal(context.transactions.get("03132026:existing:0").total, "10.0000");
});

test("single-date import limits long invalid values in diagnostic output", async () => {
  const context = createController();
  context.setFetch(async () => ({ success: true, data: [{ id: "doc", price: "x".repeat(201) }] }));
  const response = await run(context.dailyController, { date: "2026-03-13" });
  assert.equal(response.body.invalid_amount_details[0].value.length, 200);
  assert.equal(response.body.invalid_amount_details[0].value_truncated, true);
});

test("refresh updates existing sign-ins and inserts missing sign-ins and transactions", async () => {
  const context = createController();
  const original = {
    id: "existing", city: { name: "Old" }, tracking_cart: ["old"],
    transactions: [{ id: "payment", total: 5 }],
  };
  context.setFetch(async () => ({ success: true, data: [original, { id: "missing-from-source" }] }));
  await run(context.dailyController, { date: "2026-03-13" });
  const refreshed = {
    id: "existing", firstName: "Updated", priceService: "Service($5), Jewelry($9.25)",
    city: { name: "New", latitude: "10" }, state: { name: "State", isoCode: "ST" },
    shared: { flag: true }, newField: "preserved",
    transactions: [{ id: "payment", total: 7, voided: true }, { id: "new-payment", total: 8 }],
  };
  context.setFetch(async () => ({ success: true, data: [
    refreshed, { id: "not-imported", priceJewelry: 40.64660000000001, transactions: [{ id: "new", cash: 3 }] },
  ] }));
  const result = await run(context.refreshController, { date: "2026-03-13" });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.updated, 1);
  assert.equal(result.body.inserted, 1);
  assert.equal(result.body.not_imported, 0);
  assert.equal(result.body.missing_from_source, 1);
  assert.equal(result.body.transactions_upserted, 3);
  assert.equal(result.body.invalid_amounts, 0);
  assert.equal(result.body.unmapped_source_fields.newField, 1);
  assert.deepEqual(Object.keys(result.body.unmapped_source_fields), ["newField"]);
  const saved = context.rows.get("03132026:existing");
  assert.equal(saved.first_name, "Updated");
  assert.equal(saved.price_service, refreshed.priceService);
  assert.deepEqual(saved.source_city, refreshed.city);
  assert.deepEqual(saved.source_state, refreshed.state);
  assert.deepEqual(saved.shared, refreshed.shared);
  assert.deepEqual(saved.original_response, refreshed);
  assert.equal(typeof saved.tracking_cart, "symbol");
  assert.equal(context.rows.get("03132026:not-imported").price_jewelry, "40.6466");
  assert.equal(context.transactions.get("03132026:not-imported:0").cash, "3");
  assert.equal(context.transactions.get("03132026:existing:0").total, "7");
  assert.equal(context.transactions.get("03132026:existing:0").voided, true);
  assert.equal(context.transactions.get("03132026:existing:1").total, "8");
  const retry = await run(context.refreshController, { date: "2026-03-13" });
  assert.equal(retry.body.updated, 2);
  assert.equal(retry.body.inserted, 0);
  assert.equal(context.rows.size, 3);
  assert.equal(context.transactions.size, 3);
});

test("refresh rejects removed transactions and rolls back earlier updates", async () => {
  const context = createController();
  const original = [
    { id: "first", firstName: "Original" },
    { id: "second", transactions: [{ id: "payment", total: 5 }] },
  ];
  context.setFetch(async () => ({ success: true, data: original }));
  await run(context.dailyController, { date: "2026-03-13" });
  context.setFetch(async () => ({ success: true, data: [
    { id: "new", transactions: [{ id: "new-payment", total: 4 }] },
    { id: "first", firstName: "Changed" }, { id: "second", transactions: [] },
  ] }));
  const result = await run(context.refreshController, { date: "2026-03-13" });
  assert.equal(result.statusCode, 409);
  assert.equal(context.rows.has("03132026:new"), false);
  assert.equal(context.transactions.has("03132026:new:0"), false);
  assert.equal(context.rows.get("03132026:first").first_name, "Original");
  assert.equal(context.transactions.get("03132026:second:0").total, "5");
  context.setFetch(async () => ({ success: true, data: [
    { id: "second", transactions: [{ id: "different-payment", total: 5 }] },
  ] }));
  assert.equal((await run(context.refreshController, { date: "2026-03-13" })).statusCode, 409);
  assert.equal(context.transactions.get("03132026:second:0").source_id, "payment");
});

test("monthly refresh fills entirely missing days without duplicating retries", async () => {
  const context = createController();
  context.setFetch(async (date) => ({
    success: true,
    data: date === "03132026"
      ? [{ id: "missing", paid_money: 5, transactions: [{ id: "payment", total: 5 }] }]
      : [],
  }));
  const first = await run(context.refreshMonthlyController, { year: 2026, month: 3 });
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.days[12].inserted, 1);
  assert.equal(first.body.days[12].updated, 0);
  assert.equal(context.rows.get("03132026:missing").paid_money, "5");
  assert.equal(context.transactions.get("03132026:missing:0").total, "5");
  const retry = await run(context.refreshMonthlyController, { year: 2026, month: 3 });
  assert.equal(retry.body.days[12].inserted, 0);
  assert.equal(retry.body.days[12].updated, 1);
  assert.equal(context.rows.size, 1);
  assert.equal(context.transactions.size, 1);
});

test("refresh rejects invalid source data and rolls back transaction failures", async () => {
  const context = createController();
  assert.equal((await run(context.refreshController, { date: "2026-02-29" })).statusCode, 400);
  context.setFetch(async () => ({ success: true, data: [{ id: "same" }, { id: "same" }] }));
  assert.equal((await run(context.refreshController, { date: "2026-03-13" })).statusCode, 502);
  context.setFetch(async () => ({ success: true, data: [{ id: "same", firstName: "Old" }] }));
  await run(context.dailyController, { date: "2026-03-13" });
  context.setFetch(async () => ({ success: true, data: [
    { id: "same", firstName: "New", transactions: [{ total: 5 }] },
  ] }));
  context.setFailTransactions(true);
  const failed = await run(context.refreshController, { date: "2026-03-13" });
  assert.equal(failed.statusCode, 500);
  assert.equal(failed.body.operation, "upsert_transactions");
  assert.equal(failed.body.database_error_code, "P2028");
  assert.equal(failed.body.database_sqlstate, "22021");
  assert.equal(failed.body.database_error_type, "PrismaClientKnownRequestError");
  assert.match(context.refreshErrors.at(-1), /operation: upsert_transactions; code: P2028; SQLSTATE: 22021/);
  assert.doesNotMatch(JSON.stringify(failed.body) + context.refreshErrors.join(" "), /private customer detail/);
  assert.equal(context.rows.get("03132026:same").first_name, "Old");
});

test("monthly refresh processes each day with a delay and reports prior progress on failure", async () => {
  const context = createController();
  assert.equal((await run(context.refreshMonthlyController, { year: 2026, month: 13 })).statusCode, 400);
  context.setFetch(async (date) => date === "02032026"
    ? { success: false }
    : { success: true, data: [] });
  const failed = await run(context.refreshMonthlyController, { year: 2026, month: 2 });
  assert.equal(failed.statusCode, 502);
  assert.equal(failed.body.failed_day, "02032026");
  assert.equal(failed.body.completed_days.length, 2);
  assert.deepEqual(context.events, [
    "fetch:02012026", "delay:2000", "fetch:02022026", "delay:2000", "fetch:02032026",
  ]);
  context.setFetch(async () => ({ success: true, data: [] }));
  const completed = await run(context.refreshMonthlyController, { year: 2024, month: 2 });
  assert.equal(completed.statusCode, 200);
  assert.equal(completed.body.days.length, 29);
  assert.equal(completed.body.days[28].date, "2024-02-29");
});

test("single-date import rolls back batches and exposes only safe database diagnostics", async () => {
  const context = createController();
  context.setFetch(async () => ({
    success: true, data: Array.from({ length: 51 }, (_, index) => ({ id: `document-${index}` })),
  }));
  context.setFailSaveAt(2);
  const failed = await run(context.dailyController, { date: "2026-03-13" });
  assert.equal(failed.statusCode, 500);
  assert.equal(failed.body.failed_day, "03132026");
  assert.equal(failed.body.stage, "insert_signins");
  assert.equal(failed.body.batch_number, 2);
  assert.equal(failed.body.database_error_code, "P2028");
  assert.equal(failed.body.database_sqlstate, "22021");
  assert.equal(JSON.stringify(failed.body).includes("private database detail"), false);
  assert.equal(context.rows.size, 0);
  context.setFailSaveAt(0);
  const retry = await run(context.dailyController, { date: "2026-03-13" });
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.body.inserted, 51);
});

test("single-date transaction failures roll back the whole day", async () => {
  const context = createController();
  context.setFetch(async () => ({
    success: true, data: [{ id: "document", transactions: [{ id: "payment" }] }],
  }));
  context.setFailTransactions(true);
  const failed = await run(context.dailyController, { date: "2026-03-13" });
  assert.equal(failed.statusCode, 500);
  assert.equal(failed.body.stage, "insert_transactions");
  assert.equal(failed.body.database_error_code, null);
  assert.equal(context.rows.size, 0);
  assert.equal(context.transactions.size, 0);
});

test("single-date import enriches saved snapshots no longer in the source", async () => {
  const context = createController();
  context.rows.set("03132026:document", {
    id: "03132026:document", today_key: "03132026", document_id: "document",
    mapping_version: 1,
    original_response: { id: "document", priceJewelry: 5, transactions: [{ id: "payment" }] },
  });
  const result = await run(context.dailyController, { date: "2026-03-13" });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.fetched, 0);
  assert.equal(result.body.existing_rows_enriched, 1);
  assert.equal(result.body.transactions_inserted, 1);
  assert.equal(context.rows.get("03132026:document").price_jewelry, "5");
});
