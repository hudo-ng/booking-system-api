const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const controllerPath = path.resolve(__dirname, "../src/controllers/management.controller.ts");
const source = ts.transpileModule(readFileSync(controllerPath, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;

function createController() {
  let writes = 0;
  const prisma = {
    user: { findUnique: async () => ({ isOwner: true }) },
    trackingPayment: {
      findUnique: async () => ({
        id: "payment",
        paymentType: "Credit",
        transactionType: "Sale",
        voided: false,
        totalAmount: 100,
      }),
      update: async () => { writes++; },
    },
  };
  const nativeRequire = createRequire(controllerPath);
  const localRequire = (name) => {
    if (name === "@prisma/client") {
      return { PrismaClient: class { constructor() { return prisma; } } };
    }
    if (name.startsWith("../")) return {};
    return nativeRequire(name);
  };
  const module = { exports: {} };
  new Function("require", "module", "exports", source)(localRequire, module, module.exports);
  return {
    controller: module.exports.returnPaymentRequest,
    voidController: module.exports.voidPaymentRequest,
    getWrites: () => writes,
  };
}

test("partial and invalid card refund amounts are rejected before processing", async () => {
  const { controller, getWrites } = createController();
  for (const amount of [50, 0, -1, 101, "invalid", 1.001]) {
    const response = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return body; },
    };
    await controller({
      user: { userId: "owner" },
      body: { tracking_payment_id: "payment", amount_override: amount },
    }, response);
    assert.equal(response.statusCode, 400, `amount ${amount}`);
    assert.equal(response.body.success, false);
  }
  assert.equal(getWrites(), 0);
});

test("unresolved Firebase records block voids and refunds before processing", async () => {
  const { controller, voidController, getWrites } = createController();
  for (const handler of [controller, voidController]) {
    const response = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return body; },
    };
    await handler({
      user: { userId: "owner" },
      body: { tracking_payment_id: "payment" },
    }, response);
    assert.equal(response.statusCode, 409);
    assert.match(response.body.error, /No (refund|void) was attempted/);
  }
  assert.equal(getWrites(), 0);
});
