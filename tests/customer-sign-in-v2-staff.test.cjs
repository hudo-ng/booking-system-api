const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

class InputError extends Error {}
class NotFoundError extends Error {}
class ConflictError extends Error {}
let employee;
let dbError;
let transition;
let token = { email: "staff@example.test", email_verified: true };
let tokenError;
const prisma = {
  user: {
    async findUnique() {
      if (dbError) throw dbError;
      return employee;
    },
  },
};
const file = path.resolve(__dirname, "../src/controllers/customerSignInV2Staff.controller.ts");
const source = ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;
const loaded = { exports: {} };
const nativeRequire = createRequire(file);
new Function("require", "module", "exports", "console", source)((name) => {
  if (name === "../services/customerSignInV2Prisma") return { customerSignInV2Prisma: prisma };
  if (name === "firebase-admin") return {
    __esModule: true,
    default: {
      apps: [],
      initializeApp: () => ({}),
      auth: () => ({ async verifyIdToken() { if (tokenError) throw tokenError; return token; } }),
    },
  };
  if (name === "../services/customerSignInV2") return {
    createCustomerSignInV2Service: () => ({ transitionStaffStatus: (...args) => transition(...args) }),
    SignInV2InputError: InputError, SignInV2NotFoundError: NotFoundError, SignInV2ConflictError: ConflictError,
  };
  return nativeRequire(name);
}, loaded, loaded.exports, { error() {} });

function response() {
  return {
    statusCode: 200,
    locals: {},
    status(code) { this.statusCode = code; return this; },
    sendStatus(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test("staff access requires a verified Firebase identity and a current authorized user", async () => {
  const request = { header: () => "Bearer test-token" };
  try {
    let res = response();
    await loaded.exports.requireCustomerSignInV2Staff({ header: () => undefined }, res, () => assert.fail());
    assert.equal(res.statusCode, 401);
    tokenError = { code: "auth/id-token-expired" };
    res = response();
    await loaded.exports.requireCustomerSignInV2Staff(request, res, () => assert.fail());
    assert.equal(res.statusCode, 401);
    tokenError = undefined;
    token = { email: "staff@example.test", email_verified: false };
    res = response();
    await loaded.exports.requireCustomerSignInV2Staff(request, res, () => assert.fail());
    assert.equal(res.statusCode, 403);
    token = { email: "staff@example.test", email_verified: true };
    for (employee of [
      null,
      { deletedAt: new Date(), isOwner: true, isAdmin: false, position: "piercing", role: "admin" },
      { deletedAt: null, isOwner: false, isAdmin: false, position: "general", role: "admin" },
    ]) {
      res = response();
      await loaded.exports.requireCustomerSignInV2Staff(request, res, () => assert.fail());
      assert.equal(res.statusCode, 403);
    }
    employee = { id: "staff-1", deletedAt: null, isOwner: false, isAdmin: false, position: "receptionist", role: "employee" };
    let called = false;
    await loaded.exports.requireCustomerSignInV2Staff(request, response(), () => { called = true; });
    assert.equal(called, true);
    dbError = new Error("database down");
    res = response();
    await loaded.exports.requireCustomerSignInV2Staff(request, res, () => assert.fail());
    assert.equal(res.statusCode, 503);
  } finally {
    dbError = undefined;
    tokenError = undefined;
  }
});

test("status endpoint accepts only the staff status contract and surfaces conflicts", async () => {
  const params = { todayKey: "08142026", documentId: "doc-1" };
  const body = { queueId: "1", expectedStatus: "pending", status: "In-progress", operationId: "op-1" };
  transition = async (...args) => ({ documentId: args[1], queueId: args[2].queueId, revision: 1 });
  let res = response();
  await loaded.exports.changeCustomerSignInV2Status({ params, body: { ...body, paid_money: 100 } }, res);
  assert.equal(res.statusCode, 400);
  res = response();
  await loaded.exports.changeCustomerSignInV2Status({ params, body }, res);
  assert.equal(res.body.documentId, "doc-1");
  transition = async () => { throw new ConflictError("Status changed"); };
  res = response();
  await loaded.exports.changeCustomerSignInV2Status({ params, body }, res);
  assert.equal(res.statusCode, 409);
});
