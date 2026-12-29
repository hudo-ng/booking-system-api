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

const previousTpn = process.env.DEJAVOO_TPN;
const previousAuthKey = process.env.DEJAVOO_AUTH_KEY;
test.before(() => {
  process.env.DEJAVOO_TPN = "test-terminal";
  process.env.DEJAVOO_AUTH_KEY = "test-key";
});
test.after(() => {
  if (previousTpn === undefined) delete process.env.DEJAVOO_TPN;
  else process.env.DEJAVOO_TPN = previousTpn;
  if (previousAuthKey === undefined) delete process.env.DEJAVOO_AUTH_KEY;
  else process.env.DEJAVOO_AUTH_KEY = previousAuthKey;
});

function setup({ paymentType = "Credit", terminal = "approved", sync = "success", verified = true } = {}) {
  const payment = {
    id: "payment", paymentType, transactionType: "Sale", voided: false,
    totalAmount: 100, amount: 100, item_service: "piercing", document_id: "doc",
    referenceId: "reference",
  };
  const calls = [];
  const prisma = {
    user: { findUnique: async () => ({ isOwner: true }) },
    trackingPayment: {
      findUnique: async () => ({ ...payment }),
      updateMany: async ({ where, data }) => {
        if (payment.transactionType !== where.transactionType || payment.voided !== where.voided) return { count: 0 };
        Object.assign(payment, data);
        return { count: 1 };
      },
      update: async ({ data }) => { Object.assign(payment, data); return { ...payment }; },
    },
  };
  const axios = {
    post: async (url, body) => {
      if (url.includes("hyperinkersform.com")) {
        calls.push(["preflight", body]);
        if (!verified) throw new Error("not found");
        return { data: { success: true } };
      }
      calls.push(["terminal", body]);
      if (terminal === "timeout") throw new Error("timeout");
      if (terminal === "unknown") return { data: {} };
      return { data: { GeneralResponse: { StatusCode: terminal === "approved" ? "0000" : "9999" } } };
    },
    patch: async (url, body) => {
      calls.push(["sync", body]);
      if (sync === "failure") throw new Error("sync failed");
      return { data: { success: true } };
    },
  };
  const nativeRequire = createRequire(controllerPath);
  const localRequire = (name) => {
    if (name === "@prisma/client") return { PrismaClient: class { constructor() { return prisma; } } };
    if (name === "axios") return axios;
    if (name.startsWith("../")) return {};
    return nativeRequire(name);
  };
  const module = { exports: {} };
  new Function("require", "module", "exports", source)(localRequire, module, module.exports);
  const request = {
    user: { userId: "owner" },
    body: { tracking_payment_id: "payment", extra_data: { documentId: "doc", collectionId: "01012026", id: "row" } },
  };
  function response() {
    return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return body; } };
  }
  return { payment, calls, request, response, handlers: module.exports };
}

test("card reversals confirm synchronization before reporting success", async () => {
  for (const [handler, status] of [["voidPaymentRequest", "voided"], ["returnPaymentRequest", "refunded"]]) {
    const state = setup();
    const res = state.response();
    await state.handlers[handler](state.request, res);
    assert.equal(res.body.success, true);
    assert.deepEqual(state.calls.map(([kind]) => kind), ["preflight", "terminal", "sync"]);
    assert.equal(state.calls[2][1].status, status);
    assert.deepEqual(state.payment.reversal, { create: { type: status, amount: 100 } });
    const second = state.response();
    await state.handlers[handler](state.request, second);
    assert.equal(second.statusCode, 409);
    assert.equal(state.calls.filter(([kind]) => kind === "terminal").length, 1);
  }
});

test("requests carrying only documentId are verified using the payment time", async () => {
  const state = setup();
  state.payment.createdAt = new Date("2026-01-01T18:00:00.000Z");
  state.request.body.extra_data = { documentId: "doc" };
  const res = state.response();
  await state.handlers.voidPaymentRequest(state.request, res);
  assert.equal(res.body.success, true);
  assert.equal(state.calls[0][1].payment_created_at, state.payment.createdAt);
});

test("unverified records never reach the terminal", async () => {
  const state = setup({ verified: false });
  const res = state.response();
  await state.handlers.returnPaymentRequest(state.request, res);
  assert.equal(res.statusCode, 409);
  assert.deepEqual(state.calls.map(([kind]) => kind), ["preflight"]);
  assert.equal(state.payment.transactionType, "Sale");
});

test("terminal rejection releases the claim, while unknown or unsynchronized outcomes do not", async () => {
  for (const [options, expectedStatus, expectedType] of [
    [{ terminal: "rejected" }, 422, "Sale"],
    [{ terminal: "timeout" }, 500, "ReversalPending"],
    [{ terminal: "unknown" }, 500, "ReversalPending"],
    [{ sync: "failure" }, 500, "ReversalPending"],
  ]) {
    const state = setup(options);
    const res = state.response();
    await state.handlers.returnPaymentRequest(state.request, res);
    assert.equal(res.statusCode, expectedStatus);
    assert.equal(state.payment.transactionType, expectedType);
    assert.equal(state.payment.reversal, undefined);
    if (expectedType === "ReversalPending") {
      assert.match(res.body.error, /Do not retry/);
      const again = state.response();
      await state.handlers.returnPaymentRequest(state.request, again);
      assert.equal(again.statusCode, 409);
    }
  }
});

test("concurrent reversal attempts issue at most one terminal request", async () => {
  const state = setup();
  const first = state.response();
  const second = state.response();
  await Promise.all([
    state.handlers.returnPaymentRequest(state.request, first),
    state.handlers.returnPaymentRequest(state.request, second),
  ]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 409]);
  assert.equal(state.calls.filter(([kind]) => kind === "terminal").length, 1);
});

test("partial cash refunds synchronize the refund status without contacting the terminal", async () => {
  const state = setup({ paymentType: "Cash" });
  state.request.body.amount_override = 25;
  const res = state.response();
  await state.handlers.returnPaymentRequest(state.request, res);
  assert.equal(res.body.refundedAmount, 25);
  assert.deepEqual(state.calls.map(([kind]) => kind), ["preflight", "sync"]);
  assert.equal(state.calls[1][1].status, "refunded");
  assert.deepEqual(state.payment.reversal, { create: { type: "refunded", amount: 25 } });
});
