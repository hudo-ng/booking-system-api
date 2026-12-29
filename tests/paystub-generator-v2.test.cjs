const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { Prisma } = require("@prisma/client");

const sales = {
  "06252026": [
    { id: "t1", artist: "Sam", status: "paid", color: "black", firstName: "A", lastName: "Customer", paid_money: 100, deposit: 20, deposit_has_been_used: true, tip: 10, appointment_id: "booked", transactions: [{ cash: 20 }, { card: 80 }, { cash: 10, voided: true }] },
    { id: "p1", artist: "Zoe", status: "done", color: "piercing", firstName: "B", lastName: "Customer", price: 40, priceJewelry: 20, priceSaline: 5, tip: 3, paid_by: "card", card: 70, tracking_payment_id: "tracking" },
    { id: "n1", artist: "Nicole", status: "paid", color: "piercing", firstName: "C", lastName: "Customer", price: 80, priceJewelry: 30, priceSaline: 10, tip: 8, paid_by: "cash" },
    { id: "y1", artist: "Yen", status: "paid", color: "piercing", firstName: "D", lastName: "*Customer", price: 20, priceJewelry: 10, priceSaline: 5, tip: 2, signedDate: "2026-06-25T10:00:00", paid_by: "cash-app" },
    { id: "ignore", artist: "Sam", status: "pending", color: "black", paid_money: 999 },
  ],
  "06262026": [
    { id: "n2", artist: "Nicole", status: "paid", color: "piercing", firstName: "E", lastName: "Customer", price: 90, priceJewelry: 10, tip: 4, paid_by: "card", card: 100 },
    { id: "t2", artist: "Sam", status: "done", color: "black", firstName: "F", lastName: "Customer", paid_money: "50", deposit: 10, deposit_has_been_used: false, tip: 5 },
  ],
};

function harness({ v2, failSales = false, failPromotion = false, oldMapping = false,
  failReceiptRender = false, browserLauncher } = {}) {
  const savedReceipts = [];
  const receiptHtml = [];
  const receiptFiles = [];
  const receiptBuffers = [];
  const renderOptions = [];
  const browserCloses = [];
  const calls = [];
  const users = {
    owner: { id: "owner", isOwner: true },
    tattoo: { id: "tattoo", name: "Sam", email: "sam@example.test", commission_service: 0.4 },
    piercing: { id: "piercing", name: "Zoe", wage: 13.5, commission_piercing: 0.1, commission_service: 0.1, commission_jewelry: 0.2, commission_saline: 0.1 },
    reception: { id: "reception", name: "Reception", position: "receptionist", wage: 10, new_wage: 12, bonus_wage: 0, extra_hour_wage: 10, booking_comission: 0.01 },
  };
  const prisma = {
    user: {
      findUnique: async ({ where }) => users[where.id] || null,
      findFirst: async ({ where }) => users[where.id] || null,
    },
    newCustomerSignIn: {
      findMany: async (args) => {
        if (failSales) throw new Error("database unavailable");
        assert.deepEqual(args.orderBy, [{ service_date: "asc" }, { document_id: "asc" }]);
        assert.equal(args.select.original_response, undefined);
        assert.equal(args.select.transactions.select.original_transaction, undefined);
        const { gte, lte } = args.where.service_date;
        const decimal = (value) => value == null ? null : new Prisma.Decimal(value);
        return Object.entries(sales).flatMap(([today_key, records]) => {
          const date = new Date(`${today_key.slice(4)}-${today_key.slice(0, 2)}-${today_key.slice(2, 4)}T00:00:00Z`);
          return date >= gte && date <= lte
            ? records.map((source) => ({
              today_key, document_id: source.id, mapping_version: oldMapping ? 1 : 2,
              status: source.status ?? null, artist: source.artist ?? null, color: source.color ?? null,
              first_name: source.firstName ?? null, last_name: source.lastName ?? null,
              signed_date: source.signedDate ?? null, appointment_id: source.appointment_id ?? null,
              tracking_payment_id: source.tracking_payment_id ?? null,
              paid_by: source.paid_by ?? null, deposit_category: source.deposit_category ?? null,
              deposit_has_been_used: source.deposit_has_been_used ?? null,
              price: decimal(source.price), price_jewelry: decimal(source.priceJewelry),
              price_saline: decimal(source.priceSaline), tax_total: decimal(source.taxTotal),
              tax_jewelry: decimal(source.taxJewelry), tax_saline: decimal(source.taxSaline),
              tip: decimal(source.tip), paid_money: decimal(source.paid_money), deposit: decimal(source.deposit),
              cash: decimal(source.cash), card: decimal(source.card),
              transactions: (source.transactions ?? []).map((transaction) => ({
                cash: decimal(transaction.cash), card: decimal(transaction.card), voided: transaction.voided ?? null,
              })),
            }))
            : [];
        });
      },
    },
    appointment: { findMany: async () => [{ id: "booked" }] },
    trackingPayment: { findMany: async () => [{ createdAt: new Date("2026-06-25T18:00:00Z") }] },
    review: { count: async () => 1 },
    paystub: { findMany: async () => [] },
    workSchedule: { findMany: async () => [] },
    contentBonus: { findMany: async () => [] },
    workShift: { findMany: async () => [] },
    tattooArtistPaystubPrint: { create: async ({ data }) => { savedReceipts.push(data); return { pdf: data.pdf }; } },
  };
  const mocks = {
    "@prisma/client": { PrismaClient: class { constructor() { return prisma; } } },
    axios: {
      post: async (url, { endDate }) => {
        calls.push(url);
        if (url.endsWith("/promotion")) {
          if (failPromotion) throw new Error("clock-in unavailable");
          return { data: { success: true, data: { Zoe: { fullTimestamp: `${endDate === "06252026" ? "2026-06-25" : "2026-06-26"}T09:00:00-05:00` } } } };
        }
        assert.equal(v2, false, "V2 must not call the legacy sign-in endpoint");
        return { data: { data: sales[endDate] || [] } };
      },
    },
    "../services/paystub.service": {
      getReceptionWeekData: async () => ({ user: users.reception, totalHours: 8, totalWorkDays: 1 }),
    },
    "../utils/imagekit": { imageKit: { upload: async ({ file, fileName }) => {
      receiptFiles.push(fileName);
      receiptBuffers.push(file);
      return { url: "https://example.test/receipt.pdf" };
    } } },
    puppeteer: { launch: browserLauncher || (async () => ({
      newPage: async () => ({
        setViewport: async () => {},
        setContent: async (html, options) => {
          receiptHtml.push(html);
          renderOptions.push(options);
          if (failReceiptRender || (v2 && options.waitUntil === "networkidle0")) {
            throw new Error("Navigation timeout");
          }
        },
        evaluate: async () => 100,
        pdf: async () => Buffer.from("pdf"),
      }),
      close: async () => { browserCloses.push(true); },
    })) },
    "../config": {},
    "../utils/sms": {},
    "../utils/time": {},
    "../utils/utils": {},
    "../services/formBookingMatcher": {},
  };
  const cache = new Map();
  function load(relative) {
    const file = path.resolve(__dirname, "..", "src", relative);
    if (cache.has(file)) return cache.get(file);
    const source = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText;
    const nativeRequire = createRequire(file);
    const localRequire = (name) => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name === "./paystubGeneratorV2Sales") return load(path.join("controllers", "paystubGeneratorV2Sales.ts"));
      if (name === "../utils/piercingPaymentBreakdown") return load(path.join("utils", "piercingPaymentBreakdown.ts"));
      return nativeRequire(name);
    };
    const module = { exports: {} };
    new Function("require", "module", "exports", "console", source)(
      localRequire, module, module.exports, { log() {}, warn() {}, error() {} },
    );
    cache.set(file, module.exports);
    return module.exports;
  }
  const auth = load(path.join("controllers", v2 ? "paystubGeneratorV2Auth.controller.ts" : "auth.controller.ts"));
  const management = load(path.join("controllers", v2 ? "paystubGeneratorV2Management.controller.ts" : "management.controller.ts"));
  return {
    controllers: {
      tattoo: management[v2 ? "generateTattooPaystubV2" : "requestTattooArtistPaymentByUserId"],
      piercing: management[v2 ? "generatePiercingPaystubV2" : "generatePaystubForNormalPiercing"],
      yen: auth[v2 ? "generateYenPaystubDataV2" : "generateYenPaystubData"],
      nicole: auth[v2 ? "generateNicolePaystubDataV2" : "generateNicolePaystubData"],
      reception: auth[v2 ? "generateReceptionPaystubPreviewV2" : "generateReceptionPaystubPreview"],
    },
    savedReceipts,
    receiptHtml,
    receiptFiles,
    receiptBuffers,
    renderOptions,
    browserCloses,
    calls,
  };
}

test("tattoo V2 renders self-contained receipts without waiting for network idle", async () => {
  const v2 = harness({ v2: true });
  const result = await run(v2.controllers.tattoo, requests.tattoo);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(v2.renderOptions, [{ waitUntil: "domcontentloaded" }]);
  assert.equal(v2.savedReceipts.length, 1);
  assert.equal(v2.browserCloses.length, 1);
});

test("tattoo V2 closes the browser and does not save when rendering fails", async () => {
  const v2 = harness({ v2: true, failReceiptRender: true });
  const result = await run(v2.controllers.tattoo, requests.tattoo);
  assert.equal(result.statusCode, 500);
  assert.equal(v2.browserCloses.length, 1);
  assert.equal(v2.savedReceipts.length, 0);
  assert.equal(v2.receiptFiles.length, 0);
});

test("tattoo V2 creates a real PDF even when an image request never finishes", {
  skip: !process.env.PAYSTUB_TEST_CHROME,
}, async () => {
  const http = require("node:http");
  const puppeteer = require("puppeteer");
  const sockets = new Set();
  let requestsStarted = 0;
  const server = http.createServer(() => { requestsStarted++; });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/slow`;
  try {
    const baseline = await puppeteer.launch({
      executablePath: process.env.PAYSTUB_TEST_CHROME,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
    try {
      const page = await baseline.newPage();
      await assert.rejects(
        page.setContent(`<html><body><img src="${url}"></body></html>`,
          { waitUntil: "networkidle0", timeout: 1500 }),
        /timeout/i,
      );
    } finally {
      await baseline.close();
    }
    assert.ok(requestsStarted > 0);
    const baselineRequests = requestsStarted;
    const launcher = async (options) => {
      const browser = await puppeteer.launch({
        ...options,
        executablePath: process.env.PAYSTUB_TEST_CHROME,
      });
      const newPage = browser.newPage.bind(browser);
      browser.newPage = async () => {
        const page = await newPage();
        const setContent = page.setContent.bind(page);
        page.setContent = (html, settings) =>
          setContent(html.replace("</body>", `<img src="${url}"></body>`), settings);
        return page;
      };
      return browser;
    };
    const v2 = harness({ v2: true, browserLauncher: launcher });
    const result = await run(v2.controllers.tattoo, requests.tattoo);
    assert.equal(result.statusCode, 200);
    assert.equal(v2.receiptBuffers.length, 1);
    assert.equal(v2.receiptBuffers[0].subarray(0, 5).toString(), "%PDF-");
    assert.equal(v2.savedReceipts.length, 1);
    assert.equal(result.body.stats.netPay, 82.4);
    assert.ok(requestsStarted > baselineRequests);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

async function run(controller, body) {
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await controller({ body, user: { userId: "owner" } }, res);
  return res;
}

const period = { start_date: "2026-06-25", end_date: "2026-06-26" };
const requests = {
  tattoo: { ...period, user_id: "tattoo" },
  piercing: { ...period, userId: "piercing" },
  yen: period,
  nicole: period,
  reception: { ...period, userId: "reception" },
};

for (const name of Object.keys(requests)) {
  test(`${name} V2 matches the legacy payroll calculation for equivalent data`, async () => {
    const legacy = harness({ v2: false });
    const v2 = harness({ v2: true });
    const original = await run(legacy.controllers[name], requests[name]);
    const result = await run(v2.controllers[name], requests[name]);
    assert.equal(original.statusCode, 200);
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.body, original.body);
    assert.ok(v2.calls.every((url) => url.endsWith("/promotion")));
    assert.equal(v2.savedReceipts.length, name === "tattoo" ? 1 : 0);
    if (name === "tattoo") {
      assert.match(v2.receiptHtml[0], /GENERATOR V2 - IMPORTED SIGN-INS/);
      assert.match(v2.receiptFiles[0], /^tattoo_receipt_v2_/);
      const entries = (html) => html.match(/<div class="receipt-grid entry">[\s\S]*?<\/div>/g);
      assert.deepEqual(entries(v2.receiptHtml[0]), entries(legacy.receiptHtml[0]));
    }
  });
}

test("V2 payroll reports fail rather than treating database errors as zero sales", async () => {
  const v2 = harness({ v2: true, failSales: true });
  for (const name of Object.keys(requests)) {
    assert.equal((await run(v2.controllers[name], requests[name])).statusCode, 500, name);
  }
  assert.equal(v2.savedReceipts.length, 0);
});

test("payroll fails when imported columns need enrichment", async () => {
  const v2 = harness({ v2: true, oldMapping: true });
  for (const name of Object.keys(requests)) {
    assert.equal((await run(v2.controllers[name], requests[name])).statusCode, 500, name);
  }
  assert.equal(v2.savedReceipts.length, 0);
});

test("piercing V2 fails when the clock-in source is unavailable", async () => {
  const v2 = harness({ v2: true, failPromotion: true });
  assert.equal((await run(v2.controllers.piercing, requests.piercing)).statusCode, 500);
});

test("Generator V2 routes enforce owner access and a valid date range", async () => {
  const file = path.resolve(__dirname, "..", "src", "routes", "paystubGeneratorV2.routes.ts");
  const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  let middleware;
  let isOwner = false;
  const router = {
    use: (...handlers) => { middleware = handlers; },
    post: () => {},
  };
  const mocks = {
    express: { Router: () => router },
    "@prisma/client": {
      PrismaClient: class {
        constructor() { return { user: { findUnique: async () => ({ isOwner }) } }; }
      },
    },
    "../middleware/auth": { authenticate() {}, authorize: () => () => {} },
    "../middleware/enforceDevice": { enforceDevice() {} },
    "../controllers/paystubGeneratorV2Auth.controller": {},
    "../controllers/paystubGeneratorV2Management.controller": {},
  };
  const nativeRequire = createRequire(file);
  const module = { exports: {} };
  new Function("require", "module", "exports", "console", compiled)(
    (name) => Object.hasOwn(mocks, name) ? mocks[name] : nativeRequire(name),
    module, module.exports, { error() {} },
  );
  const response = () => ({
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    sendStatus(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  });
  let nextCalled = false;
  const next = () => { nextCalled = true; };
  const ownerGuard = middleware[3];
  const validatePeriod = middleware[4];
  let res = response();
  await ownerGuard({ user: { userId: "employee" } }, res, next);
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);

  isOwner = true;
  res = response();
  await ownerGuard({ user: { userId: "owner" } }, res, next);
  assert.equal(nextCalled, true);

  for (const body of [
    { start_date: "2026-02-30", end_date: "2026-03-01" },
    { start_date: "2026-06-26", end_date: "2026-06-25" },
    { start_date: "2026-06-25" },
  ]) {
    res = response();
    nextCalled = false;
    validatePeriod({ body }, res, next);
    assert.equal(res.statusCode, 400);
    assert.equal(nextCalled, false);
  }
  res = response();
  nextCalled = false;
  validatePeriod({ body: period }, res, next);
  assert.equal(nextCalled, true);
});
