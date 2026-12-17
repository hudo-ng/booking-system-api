const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const controllerPath = path.resolve(__dirname, "../src/controllers/auth.controller.ts");
const source = ts.transpileModule(readFileSync(controllerPath, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;

function createController({ failFirstEmail = false, failSave = false } = {}) {
  const users = [
    { id: "first", name: "First", email: "first@example.test" },
    { id: "second", name: "Second", email: "second@example.test" },
  ];
  const saved = [];
  const emailed = [];
  const logs = [];
  const prisma = {
    user: { findMany: async () => users },
    workSchedule: { findMany: async () => [] },
    contentBonus: { findMany: async () => [] },
    appointment: { findMany: async () => [] },
    workShift: { findMany: async () => [] },
    paystub: {
      create: async ({ data }) => {
        if (failSave) throw new Error("save failed");
        saved.push(data.userId);
      },
    },
  };
  const mocks = {
    "@prisma/client": { PrismaClient: class { constructor() { return prisma; } } },
    "../config": {},
    "../utils/sms": {},
    "../utils/time": {},
    "../utils/piercingPaymentBreakdown": {},
    nanoid: {},
    axios: { post: async () => ({ data: { data: [] } }) },
    "../services/paystub.service": {
      getReceptionWeekData: async (id) => ({
        user: users.find((user) => user.id === id),
        totalHours: 0,
        totalWorkDays: 0,
      }),
    },
    "../utils/imagekit": { imageKit: { upload: async () => ({ url: "https://example.test/paystub" }) } },
    puppeteer: {
      launch: async () => ({
        newPage: async () => ({
          setViewport: async () => {},
          setContent: async () => {},
          screenshot: async () => Buffer.from("image"),
        }),
        close: async () => {},
      }),
    },
    "mailgun.js": class {
      client() {
        return {
          messages: {
            create: async (_domain, message) => {
              emailed.push(message.to);
              if (failFirstEmail && emailed.length === 1) {
                throw new Error("email failed");
              }
            },
          },
        };
      }
    },
  };
  const nativeRequire = createRequire(controllerPath);
  const localRequire = (name) =>
    Object.prototype.hasOwnProperty.call(mocks, name)
      ? mocks[name]
      : nativeRequire(name);
  const module = { exports: {} };
  const logger = {
    log: (message) => logs.push(message),
    warn: (message) => logs.push(message),
    error: (message) => logs.push(message),
  };
  new Function("require", "module", "exports", "console", source)(
    localRequire,
    module,
    module.exports,
    logger,
  );
  return { controller: module.exports.sendWeeklyReceptionPaystub, saved, emailed, logs };
}

async function run(controller) {
  const response = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return body;
    },
  };
  await controller({}, response);
  return response;
}

test("email failure is reported and does not stop remaining paystubs", async () => {
  const { controller, saved, emailed, logs } = createController({ failFirstEmail: true });
  const response = await run(controller);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(saved, ["first", "second"]);
  assert.equal(emailed.length, 2);
  assert.deepEqual(response.body.processed.map((result) => result.emailSent), [false, true]);
  assert.ok(logs.includes("Paystub started: First (first)"));
  assert.ok(logs.includes("Paystub generated: First (first)"));
  assert.ok(logs.includes("Paystub email failed: First (first) - email failed"));
  assert.ok(logs.includes("Paystub email sent: Second (second)"));
  assert.ok(logs.every((message) => !message.includes("https://example.test")));
});

test("paystub generation errors still fail the batch", async () => {
  const { controller, emailed, logs } = createController({ failSave: true });
  const response = await run(controller);

  assert.equal(response.statusCode, 500);
  assert.equal(response.body.message, "save failed");
  assert.equal(emailed.length, 0);
  assert.ok(logs.includes("Paystub failed: First (first) - save failed"));
});
