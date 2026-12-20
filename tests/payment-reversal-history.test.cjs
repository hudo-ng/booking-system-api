const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const controllerPath = path.resolve(__dirname, "../src/controllers/paymentReversalHistory.controller.ts");
const source = ts.transpileModule(readFileSync(controllerPath, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;

function setup(records = []) {
  const queries = [];
  const prisma = {
    paymentReversal: {
      findMany: async (query) => { queries.push(query); return records; },
    },
  };
  const nativeRequire = createRequire(controllerPath);
  const module = { exports: {} };
  new Function("require", "module", "exports", source)(
    (name) => name === "@prisma/client"
      ? { PrismaClient: class { constructor() { return prisma; } } }
      : nativeRequire(name),
    module, module.exports,
  );
  const response = {
    statusCode: 200,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return body; },
  };
  return { handler: module.exports.getPaymentReversalHistory, response, queries };
}

test("history requires the configured service secret and validates cursors", async () => {
  const previous = process.env.REVERSAL_HISTORY_SECRET;
  process.env.REVERSAL_HISTORY_SECRET = "test-service-secret";
  try {
    for (const [secret, cursor, status] of [
      [undefined, undefined, 401],
      ["wrong", undefined, 401],
      ["test-service-secret", "invalid", 400],
    ]) {
      const state = setup();
      await state.handler({ header: () => secret, query: { cursor } }, state.response);
      assert.equal(state.response.statusCode, status);
      assert.equal(state.queries.length, 0);
    }
  } finally {
    if (previous === undefined) delete process.env.REVERSAL_HISTORY_SECRET;
    else process.env.REVERSAL_HISTORY_SECRET = previous;
  }
});

test("history is sorted newest-first and paginated without exposing full card details", async () => {
  const previous = process.env.REVERSAL_HISTORY_SECRET;
  process.env.REVERSAL_HISTORY_SECRET = "test-service-secret";
  try {
    const records = Array.from({ length: 51 }, (_, index) => ({ id: `record-${index}` }));
    const state = setup(records);
    const cursor = "12345678-1234-1234-1234-123456789012";
    await state.handler({ header: () => "test-service-secret", query: { cursor } }, state.response);
    assert.equal(state.response.body.data.length, 50);
    assert.equal(state.response.body.nextCursor, "record-49");
    assert.deepEqual(state.queries[0].orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
    assert.deepEqual(state.queries[0].cursor, { id: cursor });
    assert.equal(state.queries[0].select.trackingPayment.select.last4, true);
    assert.equal(state.queries[0].select.trackingPayment.select.first4, undefined);
  } finally {
    if (previous === undefined) delete process.env.REVERSAL_HISTORY_SECRET;
    else process.env.REVERSAL_HISTORY_SECRET = previous;
  }
});
