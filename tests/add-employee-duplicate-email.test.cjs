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

async function addEmployee(existing, createError) {
  const prisma = {
    user: {
      findUnique: async ({ where }) => (where.id ? { isOwner: true } : existing),
      create: async () => { throw createError ?? new Error("create must not run"); },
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

  const response = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return body; },
  };
  await module.exports.addEmployee({
    user: { userId: "owner" },
    body: { email: "staff@example.com", password: "secret", name: "Staff" },
  }, response);
  return response;
}

test("adding staff with a taken email returns 409 with a clear message", async () => {
  const raceError = Object.assign(new Error("unique"), {
    code: "P2002",
    meta: { target: ["email"] },
  });
  for (const [existing, createError, message] of [
    [{ deletedAt: new Date() }, undefined, /deleted employee/],
    [{ deletedAt: null }, undefined, /already in use/],
    [null, raceError, /already in use/],
  ]) {
    const response = await addEmployee(existing, createError);
    assert.equal(response.statusCode, 409);
    assert.match(response.body.error, message);
  }
});
