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

function createController({ failFirstEmail = false, failSave = false, failSales = false, owner = true, fixture } = {}) {
  const users = fixture?.users || [
    { id: "first", name: "First", email: "first@example.test" },
    { id: "second", name: "Second", email: "second@example.test" },
  ];
  const saved = [];
  const emailed = [];
  const logs = [];
  const prisma = {
    user: {
      findMany: async () => users,
      findUnique: async ({ where }) =>
        where.id === "owner" ? { isOwner: owner } : users.find((user) => user.id === where.id) || null,
    },
    workSchedule: { findMany: async () => fixture?.schedules || [] },
    contentBonus: { findMany: async () => fixture?.bonuses || [] },
    appointment: { findMany: async () => fixture?.appointments || [] },
    workShift: { findMany: async () => fixture?.shifts || [] },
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
    axios: { post: async () => {
      if (failSales) throw new Error("sales unavailable");
      return { data: { data: fixture?.sales || [] } };
    } },
    "../services/paystub.service": {
      getReceptionWeekData: async (id) => ({
        user: users.find((user) => user.id === id),
        totalHours: fixture?.totalHours || 0,
        totalWorkDays: fixture?.totalWorkDays || 0,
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
  return {
    controller: module.exports.sendWeeklyReceptionPaystub,
    preview: module.exports.generateReceptionPaystubPreview,
    saved,
    emailed,
    logs,
  };
}

async function run(controller, request = {}) {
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
  await controller(request, response);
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

test("reception preview uses weekly calculations without saving or emailing", async () => {
  const fixture = {
    users: [{
      id: "first", name: "First <script>", position: "receptionist",
      wage: 15, new_wage: 20, bonus_wage: 2, extra_hour_wage: 25,
      booking_comission: 0.1,
    }],
    schedules: [{ dayOfWeek: 1, expected_work_hour: 8, salary_type: "B", is_bonus_hourly: true }],
    bonuses: [{ date: "2026-12-14", content_bonus_amount: 30 }],
    appointments: [{ id: "booking" }],
    shifts: [{ clockIn: new Date("2026-12-14T12:00:00") }],
    sales: [{ appointment_id: "booking", status: "paid", paid_money: "900", deposit: "100" }],
    totalHours: 10,
    totalWorkDays: 1,
  };
  const { preview, saved, emailed } = createController({ fixture });
  const response = await run(preview, {
    user: { userId: "owner" },
    body: { userId: "first", start_date: "2026-12-14", end_date: "2026-12-14" },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.stats, {
    totalWorkDays: 1, totalHours: 10, expectedHours: 8,
    regularHoursA: 0, regularHoursB: 8, regularPayA: 0, regularPayB: 160,
    bonusHours: 8, bonusPay: 16, extraHours: 2, extraPay: 50,
    bookingVolume: 1000, bookingCommission: 100, contentBonus: 30, gross: 356,
  });
  assert.match(response.body.htmlContent, /1 Day</);
  assert.match(response.body.htmlContent, /First &lt;script&gt;/);
  assert.deepEqual(saved, []);
  assert.deepEqual(emailed, []);
});

test("preview rejects unauthorized requests and invalid ranges", async () => {
  const { preview } = createController({ owner: false });
  assert.equal((await run(preview, { body: {} })).statusCode, 401);
  assert.equal((await run(preview, { user: { userId: "owner" }, body: {} })).statusCode, 403);
  const authorized = createController().preview;
  assert.equal((await run(authorized, {
    user: { userId: "owner" },
    body: { userId: "first", start_date: "2026-02-30", end_date: "2026-03-01" },
  })).statusCode, 400);
  assert.equal((await run(authorized, {
    user: { userId: "owner" },
    body: { userId: "first", start_date: "2026-03-02", end_date: "2026-03-01" },
  })).statusCode, 400);
  assert.equal((await run(authorized, {
    user: { userId: "owner" },
    body: { userId: "first", start_date: "2026-03-01", end_date: "2026-03-02" },
  })).statusCode, 404);
});

test("preview reports unavailable sales data instead of returning partial pay", async () => {
  const { preview, saved, emailed } = createController({
    failSales: true,
    fixture: { users: [{ id: "first", name: "First", position: "receptionist" }] },
  });
  const response = await run(preview, {
    user: { userId: "owner" },
    body: { userId: "first", start_date: "2026-12-14", end_date: "2026-12-14" },
  });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(saved, []);
  assert.deepEqual(emailed, []);
});
