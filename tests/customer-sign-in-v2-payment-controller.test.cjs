const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

class PaymentPlanError extends Error {}
let quote;
let execute;
let findResult;
let cancel;
const file = path.resolve(__dirname, "../src/controllers/customerSignInV2Payment.controller.ts");
const source = ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;
const loaded = { exports: {} };
const nativeRequire = createRequire(file);
new Function("require", "module", "exports", "console", source)((name) => {
  if (name === "../services/customerSignInV2Prisma") return { customerSignInV2Prisma: {} };
  if (name === "../services/customerSignInV2PaymentPlan") return { PaymentPlanError };
  if (name === "../services/customerSignInV2PaymentQuote") return {
    createPaymentQuoteService: () => ({ quote: (...args) => quote(...args) }),
  };
  if (name === "../services/customerSignInV2CashGift") return {
    createCashGiftService: () => ({
      execute: (...args) => execute(...args), findResult: (...args) => findResult(...args),
      cancel: (...args) => cancel(...args),
    }),
  };
  return nativeRequire(name);
}, loaded, loaded.exports, { error() {} });

function response() {
  return {
    statusCode: 200,
    locals: { customerSignInV2StaffId: "staff-1" },
    status(code) { this.statusCode = code; return this; },
    sendStatus(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test("payment quote endpoint accepts only customer identities and returns service errors", async () => {
  let res = response();
  await loaded.exports.quoteCustomerSignInV2Payment({ body: { customers: [], amount: 1 } }, res);
  assert.equal(res.statusCode, 400);
  quote = async () => [{ documentId: "one", dueCents: 5000 }];
  res = response();
  await loaded.exports.quoteCustomerSignInV2Payment({ body: { customers: [{}] } }, res);
  assert.deepEqual(res.body, { customers: [{ documentId: "one", dueCents: 5000 }] });
  quote = async () => { throw new PaymentPlanError("Queue mismatch"); };
  res = response();
  await loaded.exports.quoteCustomerSignInV2Payment({ body: { customers: [{}] } }, res);
  assert.equal(res.statusCode, 400);
});

test("cash and gift card endpoint requires staff identity and propagates validation errors", async () => {
  let res = response();
  res.locals = {};
  await loaded.exports.payCustomerSignInV2CashGift({ body: {} }, res);
  assert.equal(res.statusCode, 401);
  execute = async (_body, staffId) => ({ operationId: "op", staffId });
  res = response();
  await loaded.exports.payCustomerSignInV2CashGift({ body: {} }, res);
  assert.equal(res.body.staffId, "staff-1");
  execute = async () => { throw new PaymentPlanError("Gift card unavailable"); };
  res = response();
  await loaded.exports.payCustomerSignInV2CashGift({ body: {} }, res);
  assert.equal(res.statusCode, 400);
});

test("payment recovery is staff-only and does not report unknown operations as successful", async () => {
  let res = response();
  res.locals = {};
  await loaded.exports.getCustomerSignInV2Payment({ params: { operationId: "op" } }, res);
  assert.equal(res.statusCode, 401);
  findResult = async () => null;
  res = response();
  await loaded.exports.getCustomerSignInV2Payment({ params: { operationId: "op" } }, res);
  assert.equal(res.statusCode, 404);
  findResult = async () => ({ operationId: "op", customers: [] });
  res = response();
  await loaded.exports.getCustomerSignInV2Payment({ params: { operationId: "op" } }, res);
  assert.equal(res.body.operationId, "op");
});

test("payment cancellation requires staff identity and reports whether it already completed", async () => {
  let res = response();
  res.locals = {};
  await loaded.exports.cancelCustomerSignInV2Payment({ params: { operationId: "op" } }, res);
  assert.equal(res.statusCode, 401);
  cancel = async (operationId) => ({ operationId, status: "cancelled" });
  res = response();
  await loaded.exports.cancelCustomerSignInV2Payment({ params: { operationId: "op" } }, res);
  assert.deepEqual(res.body, { operationId: "op", status: "cancelled" });
  cancel = async () => ({ operationId: "op", status: "completed", result: { customers: [] } });
  res = response();
  await loaded.exports.cancelCustomerSignInV2Payment({ params: { operationId: "op" } }, res);
  assert.equal(res.body.status, "completed");
});
