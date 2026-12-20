const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { PNG } = require("pngjs");

function load(file, overrides = {}) {
  const filename = path.resolve(__dirname, file);
  const source = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  const nativeRequire = createRequire(filename);
  new Function("require", "module", "exports", source)(
    (name) => Object.hasOwn(overrides, name) ? overrides[name] : nativeRequire(name),
    module, module.exports,
  );
  return module.exports;
}

const snapshots = load("../src/services/customerSignInV2.ts");
const completion = load("../src/services/customerSignInV2Completion.ts", {
  "./customerSignInV2": snapshots,
});
function pngSignature(red, green, blue, alpha) {
  const image = new PNG({ width: 1, height: 1 });
  image.data.set([red, green, blue, alpha]);
  return `data:image/png;base64,${PNG.sync.write(image).toString("base64")}`;
}
const signature = pngSignature(0, 0, 0, 255);
const baseSnapshot = (service = "piercing") => ({
  id: "doc-1", queue_id: "12(1)", service, v2_kind: service, status: "pending",
  firstName: "Example", signature: "existing signature", completed_photo_urls: ["existing"],
  transactions: [], custom: { z: 2, a: 1 },
});
function request(snapshot = baseSnapshot()) {
  return {
    queueId: "12(1)", service: snapshot.service, expectedStatus: "pending",
    expectedSnapshotVersion: completion.customerSignInV2CompletionVersion(snapshot),
    expectedRowVersion: "101",
    operationId: "op-1", artistId: "artist-1", priceCents: 5000, signature,
    ...(snapshot.service === "piercing" ? {
      priceJewelryCents: 1250, priceSalineCents: 200, serviceDescription: "P-Nose($50)",
      completedPhotoUrls: ["https://example.test/completed.jpg"],
    } : {}),
  };
}

function database(options = {}) {
  const initial = options.snapshot ?? baseSnapshot();
  let state = {
    row: {
      id: "row-1", row_version: "101", status: initial.status, service: initial.service, original_response: initial,
      paid_money: null, cash: null, card: null, tip: null, tip_cash: null, paid_by: null,
      tracking_payment_id: null, cash_id: null, card_id: null, terminal: null,
      deposit_will_be_applied: null, ...options.row,
    },
    transactions: options.transactions ?? [], operations: [], writes: 0,
  };
  let serial = Promise.resolve();
  const prisma = {
    async $queryRaw(parts) {
      if (parts.sql?.includes('FROM "CustomerSignInV2Completion"')) {
        return state.operations.filter((item) => item.id === parts.values[0]);
      }
      assert.match(parts.join("?"), /xmin::text/);
      return options.missing ? [] : [state.row];
    },
    async $transaction(callback) {
      let release;
      const previous = serial;
      serial = new Promise((resolve) => { release = resolve; });
      await previous;
      const draft = structuredClone(state);
      const tx = {
        async $queryRaw(parts) {
          if (parts.sql?.includes('FROM "CustomerSignInV2Completion"')) {
            return draft.operations.filter((item) => item.id === parts.values[0]);
          }
          const sql = parts.join("?");
          if (sql.includes('FROM "NewCustomerSignIn"')) {
            assert.match(sql, /FOR UPDATE/);
            return options.missing ? [] : [draft.row];
          }
          if (sql.includes('FROM "NewCustomerSignInTransaction"')) {
            assert.match(sql, /FOR UPDATE/);
            return draft.transactions;
          }
          if (sql.includes('FROM "User"')) {
            assert.match(sql, /FOR SHARE/);
            return options.artist === null ? [] : [options.artist ?? {
              id: "artist-1", name: "Artist", position: initial.service, role: "employee", deletedAt: null,
            }];
          }
          throw new Error("Unexpected query");
        },
        async $executeRaw(query) {
          if (query.sql.includes('INSERT INTO "CustomerSignInV2Completion"')) {
            const [id, today_key, document_id, request_hash, status] = query.values;
            if (!draft.operations.some((item) => item.id === id)) {
              draft.operations.push({ id, today_key, document_id, request_hash, status, result: null });
            }
            return 1;
          }
          if (query.sql.includes('UPDATE "CustomerSignInV2Completion"')) {
            if (query.sql.includes("'completed'")) {
              const [result, id] = query.values;
              Object.assign(draft.operations.find((item) => item.id === id), { status: "completed", result: JSON.parse(result) });
            } else {
              const [id] = query.values;
              Object.assign(draft.operations.find((item) => item.id === id), {
                status: "cancelled", request_hash: null,
              });
            }
            return 1;
          }
          throw new Error("Unexpected operation update");
        },
        newCustomerSignIn: {
          async update({ data }) {
            if (options.failWrite) throw new Error("write failed");
            Object.assign(draft.row, data);
            draft.writes++;
          },
        },
        newCustomerSignInTransaction: {
          async upsert() { throw new Error("Unexpected transaction write"); },
          async deleteMany() { draft.transactions = []; },
        },
      };
      try {
        const result = await callback(tx);
        state = draft;
        return result;
      } finally { release(); }
    },
  };
  return { service: completion.createCustomerSignInV2CompletionService(prisma), state: () => state };
}

test("piercing completion preserves existing data, normalizes prices and is idempotent under concurrency", async () => {
  const db = database();
  const input = request();
  const [first, retry] = await Promise.all([
    db.service.complete("08142026", "doc-1", input, "staff-1"),
    db.service.complete("08142026", "doc-1", input, "staff-1"),
  ]);
  assert.deepEqual(retry, first);
  assert.equal(db.state().writes, 1);
  const row = db.state().row;
  assert.equal(row.status, "done");
  assert.equal(row.price, "50");
  assert.equal(row.price_jewelry, "12.5");
  assert.equal(row.price_saline, "2");
  assert.equal(row.artist, "Artist");
  assert.equal(row.first_name, "Example");
  assert.equal(row.original_response.signature, "existing signature");
  assert.equal(row.original_response.signatureURL, signature);
  assert.deepEqual(row.original_response.completed_photo_urls, ["https://example.test/completed.jpg"]);
  assert.equal(row.original_response.priceService, "P-Nose($50)");
  assert.equal(first.revision, 1);
  assert.equal(row.original_response.v2_staff_revision, 1);
  await assert.rejects(db.service.complete("08142026", "doc-1", { ...input, priceCents: 1 }, "staff-1"), /conflicts/i);
  await assert.rejects(db.service.complete("08142026", "doc-1", { ...input, operationId: "op-2" }, "staff-1"), /completion operation/i);
});

test("completion advances the shared staff revision and rejects invalid stored revisions", async () => {
  const snapshot = { ...baseSnapshot(), v2_staff_revision: 3 };
  const db = database({ snapshot });
  const result = await db.service.complete("08142026", "doc-1", request(snapshot), "staff-1");
  assert.equal(result.revision, 4);
  assert.equal(db.state().row.original_response.v2_staff_revision, 4);
  for (const revision of [-1, 0.1, "1", Number.MAX_SAFE_INTEGER]) {
    const invalid = { ...baseSnapshot(), v2_staff_revision: revision };
    const badDb = database({ snapshot: invalid });
    await assert.rejects(badDb.service.complete("08142026", "doc-1", request(invalid), "staff-1"), /revision/i);
    assert.equal(badDb.state().writes, 0);
  }
});

test("tattoo completion calculates the full amount without consuming a deposit", async () => {
  const snapshot = { ...baseSnapshot("tattoo"), deposit: 25, appointment_id: "appointment" };
  const db = database({ snapshot });
  await db.service.complete("08142026", "doc-1", request(snapshot), "staff-1");
  assert.equal(db.state().row.expected_final_payment, "50");
  assert.equal(db.state().row.deposit, "25");
  assert.equal(db.state().row.deposit_will_be_applied, false);
  assert.equal(db.state().row.original_response.appointment_id, "appointment");
  assert.equal(db.state().row.proof_of_signaure, signature);
});

test("rejects stale snapshots, mismatched queue/service/status and paid state", async () => {
  const input = request();
  for (const options of [
    { snapshot: { ...baseSnapshot(), custom: { changed: true } } },
    { row: { row_version: "102" } },
    { snapshot: { ...baseSnapshot(), queue_id: "99" } },
    { snapshot: { ...baseSnapshot(), document_id: "other" } },
    { row: { service: "tattoo" } },
    { row: { status: "paid" } },
    { row: { paid_money: "0.01" } },
    { row: { cash_id: "existing" } },
    { transactions: [{ id: "transaction" }] },
    { snapshot: { ...baseSnapshot(), transactions: [{ id: "transaction" }] } },
    { snapshot: { ...baseSnapshot(), gift_card_amount: 1 } },
  ]) {
    const db = database(options);
    const actual = options.snapshot ? { ...request(options.snapshot), queueId: input.queueId } : input;
    if (options.snapshot?.custom?.changed) actual.expectedSnapshotVersion = input.expectedSnapshotVersion;
    await assert.rejects(db.service.complete("08142026", "doc-1", actual, "staff-1"), snapshots.SignInV2ConflictError);
    assert.equal(db.state().writes, 0);
  }
});

test("rejects deposit use, invalid prices, unknown fields and inactive or wrong-service artists", async () => {
  const input = request();
  for (const bad of [
    { ...input, priceCents: -1 }, { ...input, priceCents: 0.1 },
    { ...input, priceCents: Number.MAX_SAFE_INTEGER }, { ...input, deposit_will_be_applied: true },
    { ...input, serviceDescription: "Tooth Gem Manual" }, { ...input, priceJewelryCents: null },
    { ...input, signature: "" }, { ...input, signature: "data:image/png;base64,aGVsbG8=" },
    { ...input, completedPhotoUrls: ["http://example.test/photo"] },
  ]) {
    await assert.rejects(database().service.complete("08142026", "doc-1", bad, "staff-1"), snapshots.SignInV2InputError);
  }
  for (const artist of [
    null, { name: "Artist", position: "tattoo", role: "employee", deletedAt: null },
    { name: "Artist", position: "piercing", role: "employee", deletedAt: new Date() },
    { name: " ", position: "piercing", role: "employee", deletedAt: null },
  ]) {
    await assert.rejects(database({ artist }).service.complete("08142026", "doc-1", input, "staff-1"), snapshots.SignInV2InputError);
  }
  for (const options of [
    { row: { deposit_will_be_applied: true } },
    { snapshot: { ...baseSnapshot(), deposit_will_be_applied: true } },
  ]) {
    const db = database(options);
    await assert.rejects(db.service.complete("08142026", "doc-1", request(options.snapshot), "staff-1"), /deposit/i);
    assert.equal(db.state().writes, 0);
  }
});

test("completion rejects blank, corrupt, interlaced and oversized signature images", async () => {
  const image = Buffer.from(signature.split(",")[1], "base64");
  const corrupt = Buffer.from(image);
  corrupt[corrupt.length - 1] ^= 0xff;
  const interlaced = Buffer.from(image);
  interlaced[28] = 1;
  const oversized = Buffer.from(image);
  oversized.writeUInt32BE(5000, 16);
  const duplicateHeader = Buffer.concat([image.subarray(0, 33), image.subarray(8, 33), image.subarray(33)]);
  const input = request();
  for (const bad of [
    pngSignature(255, 255, 255, 255),
    pngSignature(0, 0, 0, 0),
    ...[corrupt, interlaced, oversized, duplicateHeader].map((buffer) => `data:image/png;base64,${buffer.toString("base64")}`),
  ]) {
    const db = database();
    await assert.rejects(db.service.complete("08142026", "doc-1", { ...input, signature: bad }, "staff-1"),
      snapshots.SignInV2InputError);
    assert.equal(db.state().writes, 0);
  }
});

test("write errors roll back; a retry after payment returns the original result without modifying it", async () => {
  const failed = database({ failWrite: true });
  await assert.rejects(failed.service.complete("08142026", "doc-1", request(), "staff-1"), /write failed/);
  assert.equal(failed.state().writes, 0);
  const db = database();
  const input = request();
  const first = await db.service.complete("08142026", "doc-1", input, "staff-1");
  db.state().row.status = "paid";
  db.state().row.original_response.status = "paid";
  db.state().row.paid_money = "50";
  assert.deepEqual(await db.service.complete("08142026", "doc-1", input, "staff-1"), first);
  assert.equal(db.state().writes, 1);
  assert.equal(db.state().row.status, "paid");
});

test("completion recovery and cancellation bind the operation to the sign-in", async () => {
  const db = database();
  const input = request();
  assert.equal(await db.service.findCompletion("08142026", "doc-1", input.operationId), null);
  assert.deepEqual(await db.service.cancelCompletion("08142026", "doc-1", input.operationId), {
    operationId: input.operationId, status: "cancelled",
  });
  await assert.rejects(db.service.complete("08142026", "doc-1", input, "staff-1"), /cancelled/i);
  await assert.rejects(db.service.cancelCompletion("08142026", "other", input.operationId), snapshots.SignInV2ConflictError);
  const completed = database();
  const result = await completed.service.complete("08142026", "doc-1", input, "staff-1");
  assert.deepEqual(await completed.service.findCompletion("08142026", "doc-1", input.operationId), {
    operationId: input.operationId, status: "completed", result,
  });
  assert.deepEqual(await completed.service.cancelCompletion("08142026", "doc-1", input.operationId), {
    operationId: input.operationId, status: "completed", result,
  });
  assert.equal(completed.state().writes, 1);
});

test("read version binds the snapshot and SQL row version; missing identities fail closed", async () => {
  const db = database();
  assert.deepEqual(await db.service.getVersion("08142026", "doc-1"), {
    rowVersion: "101", snapshotVersion: request().expectedSnapshotVersion,
  });
  await assert.rejects(db.service.getVersion("02302026", "doc-1"), snapshots.SignInV2InputError);
  await assert.rejects(database({ missing: true }).service.getVersion("08142026", "doc-1"), snapshots.SignInV2NotFoundError);
  await assert.rejects(database({ missing: true }).service.complete("08142026", "doc-1", request(), "staff-1"), snapshots.SignInV2NotFoundError);
});

test("controller requires staff context and maps service errors", async () => {
  let action;
  const controller = load("../src/controllers/customerSignInV2Completion.controller.ts", {
    "../services/customerSignInV2": snapshots,
    "../services/customerSignInV2Prisma": { customerSignInV2Prisma: {} },
    "../services/customerSignInV2Completion": {
      createCustomerSignInV2CompletionService: () => ({
        complete: (...args) => action(...args), getVersion: (...args) => action(...args),
        findCompletion: (...args) => action(...args), cancelCompletion: (...args) => action(...args),
      }),
    },
  });

  const response = (staff) => ({
    locals: { customerSignInV2StaffId: staff }, statusCode: 200,
    sendStatus(code) { this.statusCode = code; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  });
  const req = { params: { todayKey: "08142026", documentId: "doc-1" }, body: request() };
  let res = response();
  await controller.completeCustomerSignInV2(req, res);
  assert.equal(res.statusCode, 401);
  action = async (...args) => ({ actor: args[3] });
  res = response("staff-1");
  await controller.completeCustomerSignInV2(req, res);
  assert.equal(res.body.actor, "staff-1");
  for (const [ErrorType, code] of [
    [snapshots.SignInV2InputError, 400], [snapshots.SignInV2ConflictError, 409],
    [snapshots.SignInV2NotFoundError, 404],
  ]) {
    action = async () => { throw new ErrorType("error"); };
    res = response("staff-1");
    await controller.completeCustomerSignInV2(req, res);
    assert.equal(res.statusCode, code);
  }
  const operationReq = { params: { ...req.params, operationId: "op-1" } };
  action = async () => null;
  res = response("staff-1");
  await controller.getCustomerSignInV2Completion(operationReq, res);
  assert.equal(res.statusCode, 404);
  action = async (...args) => ({ operationId: args[2], status: "cancelled" });
  res = response("staff-1");
  await controller.cancelCustomerSignInV2Completion(operationReq, res);
  assert.deepEqual(res.body, { operationId: "op-1", status: "cancelled" });
});

test("the unmounted staff router protects completion endpoints with staff authorization", async () => {
  const express = require("express");
  let calls = 0;
  const guard = (req, res, next) => {
    if (req.headers.authorization !== "Bearer test") return res.sendStatus(401);
    res.locals.customerSignInV2StaffId = "staff-1";
    next();
  };
  const controller = load("../src/controllers/customerSignInV2Completion.controller.ts", {
    "../services/customerSignInV2": snapshots,
    "../services/customerSignInV2Prisma": { customerSignInV2Prisma: {} },
    "../services/customerSignInV2Completion": {
      createCustomerSignInV2CompletionService: () => ({
        async getVersion(todayKey, documentId) { calls++; return { todayKey, documentId }; },
        async complete(todayKey, documentId, body, staff) {
          calls++;
          return { todayKey, documentId, operationId: body.operationId, staff };
        },
        async findCompletion(todayKey, documentId, operationId) {
          calls++;
          return { todayKey, documentId, operationId, status: "completed" };
        },
        async cancelCompletion(todayKey, documentId, operationId) {
          calls++;
          return { todayKey, documentId, operationId, status: "cancelled" };
        },
      }),
    },
  });
  const router = load("../src/routes/customerSignInV2Staff.routes.ts", {
    "../controllers/customerSignInV2Staff.controller": {
      requireCustomerSignInV2Staff: guard, changeCustomerSignInV2Status: () => {},
    },
    "../controllers/customerSignInV2Payment.controller": {
      cancelCustomerSignInV2Payment: () => {}, getCustomerSignInV2Payment: () => {},
      payCustomerSignInV2CashGift: () => {}, quoteCustomerSignInV2Payment: () => {},
    },
    "../controllers/customerSignInV2Completion.controller": controller,
  }).default;
  const app = express();
  app.use(express.json(), router);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/08142026/doc-1`;
    assert.equal((await fetch(`${base}/completion-version`)).status, 401);
    assert.equal((await fetch(`${base}/completion`, { method: "POST" })).status, 401);
    assert.equal((await fetch(`${base}/completion/op-1`)).status, 401);
    assert.equal((await fetch(`${base}/completion/op-1/cancel`, { method: "POST" })).status, 401);
    assert.equal(calls, 0);
    const headers = { Authorization: "Bearer test", "Content-Type": "application/json" };
    const version = await fetch(`${base}/completion-version`, { headers });
    assert.equal(version.status, 200);
    assert.deepEqual(await version.json(), { todayKey: "08142026", documentId: "doc-1" });
    const completed = await fetch(`${base}/completion`, {
      method: "POST", headers, body: JSON.stringify({ operationId: "op-1" }),
    });
    assert.equal(completed.status, 200);
    assert.deepEqual(await completed.json(), {
      todayKey: "08142026", documentId: "doc-1", operationId: "op-1", staff: "staff-1",
    });
    const recovered = await fetch(`${base}/completion/op-1`, { headers });
    assert.equal(recovered.status, 200);
    assert.equal((await recovered.json()).status, "completed");
    const cancelled = await fetch(`${base}/completion/op-1/cancel`, { method: "POST", headers });
    assert.equal(cancelled.status, 200);
    assert.equal((await cancelled.json()).status, "cancelled");
    assert.equal(calls, 4);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
