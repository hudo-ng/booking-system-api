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
  const visits = [
    { id: "1", name: "Jessica Smith", email: "j@example.test", phone: "1234567890", createdAt: new Date(), spending_amount: 10 },
    { id: "2", name: "Other", email: "ica@example.test", phone: "9876543210", createdAt: new Date(), spending_amount: 5 },
  ];
  let where;
  const prisma = {
    user: { findUnique: async () => ({ isOwner: true }) },
    signInCustomer: {
      findMany: async (args) => {
        where = args.where;
        const [field, condition] = Object.entries(where)[0];
        return visits.filter((visit) =>
          visit[field].toLowerCase().includes(condition.contains.toLowerCase()),
        );
      },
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
  new Function("require", "module", "exports", source)(
    localRequire,
    module,
    module.exports,
  );
  return { controller: module.exports.searchSignInCustomers, getWhere: () => where };
}

async function search(controller, query, searchType) {
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return body; },
  };
  await controller({ user: { userId: "owner" }, body: { query, searchType } }, response);
  return response;
}

test("name searches match substrings case-insensitively without matching email", async () => {
  const { controller, getWhere } = createController();
  const response = await search(controller, " IcA ", "name");
  assert.deepEqual(getWhere(), { name: { contains: "IcA", mode: "insensitive" } });
  assert.deepEqual(response.body.data.map((customer) => customer.name), ["Jessica Smith"]);
});

test("name search preserves spaces and punctuation inside the query", async () => {
  const { controller, getWhere } = createController();
  await search(controller, "  ica Smith  ", "name");
  assert.deepEqual(getWhere(), { name: { contains: "ica Smith", mode: "insensitive" } });
  await search(controller, "Anne-Marie", "name");
  assert.deepEqual(getWhere(), { name: { contains: "Anne-Marie", mode: "insensitive" } });
});

test("blank name search is rejected", async () => {
  const { controller, getWhere } = createController();
  const response = await search(controller, "  ", "name");
  assert.equal(response.statusCode, 400);
  assert.equal(getWhere(), undefined);
});

test("email and phone searches keep their existing filters", async () => {
  const { controller, getWhere } = createController();
  await search(controller, "J@example.test", "email");
  assert.deepEqual(getWhere(), { email: { contains: "j@example.test", mode: "insensitive" } });
  await search(controller, "+1 (123) 456-7890", "phone");
  assert.deepEqual(getWhere(), { phone: { contains: "1234567890", mode: "insensitive" } });
});
