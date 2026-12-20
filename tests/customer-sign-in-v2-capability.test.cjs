const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const records = new Map();
class InputError extends Error {}
class NotFoundError extends Error {}
class ForbiddenError extends Error {}
class ConflictError extends Error {}
class DuplicateError extends Error { constructor() { super("duplicate"); this.code = "P2002"; } }
const service = {
  async create(date, id, value) {
    if (records.has(`${date}:${id}`)) throw new DuplicateError();
    records.set(`${date}:${id}`, { ...value });
  },
  async get(date, id) {
    const record = records.get(`${date}:${id}`);
    if (!record) throw new NotFoundError();
    return { ...record };
  },
  async update(date, id, patch) {
    const key = `${date}:${id}`;
    if (!records.has(key)) throw new NotFoundError();
    records.set(key, { ...records.get(key), ...patch });
  },
  async syncQueueIdentity(date, id, tokenHash, queueId, createdAt) {
    const key = `${date}:${id}`;
    const record = records.get(key);
    if (!record) throw new NotFoundError();
    if (record.v2_submission_token_hash !== tokenHash) throw new ForbiddenError();
    if (record.queue_id !== undefined &&
        (record.queue_id !== queueId || record.created_at !== createdAt)) throw new ConflictError();
    records.set(key, { ...record, queue_id: queueId, created_at: createdAt });
  },
};
const file = path.resolve(__dirname, "../src/controllers/customerSignInV2Public.controller.ts");
const source = ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;
const loaded = { exports: {} };
const nativeRequire = createRequire(file);
new Function("require", "module", "exports", "console", source)(
  (name) => {
    if (name === "../services/customerSignInV2") return {
      createCustomerSignInV2Service: () => service,
      SignInV2InputError: InputError,
      SignInV2NotFoundError: NotFoundError,
      SignInV2ForbiddenError: ForbiddenError,
      SignInV2ConflictError: ConflictError,
    };
    if (name === "../services/customerSignInV2Prisma") return { customerSignInV2Prisma: {} };
    return nativeRequire(name);
  },
  loaded, loaded.exports, { error() {} },
);
const uuid = "46b8de1c-8258-4dc7-b431-e36ad1338970";
const token = "56b8de1c-8258-4dc7-b431-e36ad1338970";
const payload = () => ({
  todayKey: "08142026", documentId: uuid, submissionToken: token, kind: "piercing",
  record: { firstName: "Example", lastName: "Customer", phoneNumber: "+12105550123",
    email: "example@example.test", created_at: "2026-08-14T10:00:00-05:00", service: "piercing" },
});
function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}
async function create(body) {
  const res = response();
  await loaded.exports.createCustomerSignInV2({ body }, res);
  return res;
}
async function sync(body) {
  const res = response();
  await loaded.exports.syncCustomerSignInV2Queue({ params: { todayKey: "08142026", documentId: uuid }, body }, res);
  return res;
}

test("public signup is idempotent without extra server credentials and rejects forged paid fields", async () => {
  records.clear();
  assert.equal((await create(payload())).statusCode, 201);
  assert.equal((await create(payload())).statusCode, 200);
  const changed = payload();
  changed.record.firstName = "Other";
  assert.equal((await create(changed)).statusCode, 409);
  const forbidden = payload();
  forbidden.record.status = "paid";
  assert.equal((await create(forbidden)).statusCode, 400);
  assert.equal(records.size, 1);
});

test("queue synchronization requires the submission capability and cannot change payment state", async () => {
  records.clear();
  await create(payload());
  const queue = { submissionToken: token, queueId: "1(1)", createdAt: "2026-08-14T10:01:00-05:00" };
  assert.equal((await sync({ ...queue, submissionToken: "66b8de1c-8258-4dc7-b431-e36ad1338970" })).statusCode, 403);
  assert.equal((await sync({ ...queue, status: "paid" })).statusCode, 400);
  assert.equal((await sync(queue)).statusCode, 200);
  assert.equal((await sync(queue)).statusCode, 200);
  assert.equal((await sync({ ...queue, queueId: "2" })).statusCode, 409);
  const stored = records.get(`08142026:${uuid}`);
  assert.equal(stored.queue_id, "1(1)");
  assert.equal(stored.status, "In-progress");
  assert.equal(stored.submissionToken, undefined);
});
