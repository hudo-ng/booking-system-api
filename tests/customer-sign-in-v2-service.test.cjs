const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const file = path.resolve(__dirname, "../src/services/customerSignInV2.ts");
const source = ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;
const loaded = { exports: {} };
new Function("require", "module", "exports", source)(createRequire(file), loaded, loaded.exports);
const { createCustomerSignInV2Service, SignInV2ConflictError } = loaded.exports;

function database() {
  let state = { row: null, transactions: [] };
  let queue = Promise.resolve();
  const prisma = {
    newCustomerSignIn: {
      async findUnique({ where }) {
        const key = where.today_key_document_id;
        if (!state.row || state.row.today_key !== key.today_key ||
            state.row.document_id !== key.document_id) return null;
        return { original_response: state.row.original_response };
      },
    },
    async $transaction(callback) {
      let release;
      const previous = queue;
      queue = new Promise((resolve) => { release = resolve; });
      await previous;
      const draft = structuredClone(state);
      const tx = {
        newCustomerSignIn: {
          async create({ data }) {
            if (draft.row) throw new Error("duplicate");
            draft.row = { ...data, id: "internal-id" };
            return { id: draft.row.id };
          },
          async update({ data }) {
            draft.row = { ...draft.row, ...data };
            return draft.row;
          },
        },
        async $queryRaw(_parts, todayKey, documentId) {
          if (!draft.row || draft.row.today_key !== todayKey ||
              draft.row.document_id !== documentId) return [];
          return [{ id: draft.row.id, status: draft.row.status, original_response: draft.row.original_response }];
        },
        newCustomerSignInTransaction: {
          async upsert({ where, create, update }) {
            const index = where.customer_sign_in_id_source_index.source_index;
            const current = draft.transactions.find((item) => item.source_index === index);
            if (current) Object.assign(current, update);
            else draft.transactions.push({ ...create, id: `transaction-${index}` });
          },
          async deleteMany({ where }) {
            draft.transactions = draft.transactions.filter(
              (item) => item.source_index < where.source_index.gte,
            );
          },
        },
      };
      try {
        const result = await callback(tx);
        state = draft;
        return result;
      } finally {
        release();
      }
    },
  };
  return { service: createCustomerSignInV2Service(prisma), state: () => state };
}

test("create preserves the full snapshot, maps important columns and transaction records", async () => {
  const db = database();
  const record = {
    firstName: "Example", age: "21", city: { name: "Austin", code: "x" },
    state: { name: "Texas" }, price: 40, priceJewelry: 12.5, priceSaline: "3.25",
    priceService: "P-Nose($40)", paid_by: "card", medicalCondition: "private",
    custom_field: { preserved: [1, 2] },
    transactions: [{ id: "t1", card: 55.75, total: 55.75, extra: "kept" }],
  };
  await db.service.create("08142026", "doc-1", record);
  const { row, transactions } = db.state();
  assert.equal(row.service_date.toISOString(), "2026-08-14T00:00:00.000Z");
  assert.equal(row.city, "Austin");
  assert.equal(row.state, "Texas");
  assert.equal(row.price_jewelry, "12.5");
  assert.equal(row.price_saline, "3.25");
  assert.equal(row.price_service, null);
  assert.equal(row.paid_by, "card");
  assert.deepEqual(row.original_response, { ...record, id: "doc-1" });
  assert.equal(transactions[0].card, "55.75");
  assert.equal(transactions[0].original_transaction.extra, "kept");
  assert.deepEqual(await db.service.get("08142026", "doc-1"), { ...record, id: "doc-1" });
});

test("updates preserve unrelated fields, synchronize transactions and retain transaction IDs", async () => {
  const db = database();
  await db.service.create("08142026", "doc-1", {
    price: 40, city: "Austin", custom_field: "keep",
    transactions: [{ id: "t1", cash: 40, total: 40 }],
  });
  await db.service.update("08142026", "doc-1", {
    status: "paid", paid_by: "card",
    transactions: [{ id: "t1", card: 40, total: 40 }, { id: "t2", cash: 5 }],
  });
  assert.equal(db.state().row.original_response.custom_field, "keep");
  assert.equal(db.state().row.status, "paid");
  assert.equal(db.state().transactions[0].id, "transaction-0");
  assert.equal(db.state().transactions[0].card, "40");
  assert.equal(db.state().transactions.length, 2);
  await db.service.update("08142026", "doc-1", { transactions: [] });
  assert.equal(db.state().transactions.length, 0);
});

test("concurrent independent updates preserve both changes", async () => {
  const db = database();
  await db.service.create("08142026", "doc-1", { price: 40 });
  await Promise.all([
    db.service.update("08142026", "doc-1", { artist: "Nicole" }),
    db.service.update("08142026", "doc-1", { status: "done" }),
  ]);
  assert.equal(db.state().row.artist, "Nicole");
  assert.equal(db.state().row.status, "done");
});

test("queue synchronization enforces the capability and is retry-safe", async () => {
  const db = database();
  await db.service.create("08142026", "doc-1", {
    v2_submission_token_hash: "right-token", status: "In-progress",
    created_at: "2026-08-14T10:00:00-05:00",
  });
  const timestamp = "2026-08-14T10:01:00-05:00";
  await assert.rejects(db.service.syncQueueIdentity("08142026", "doc-1", "wrong-token", "1", timestamp), /token/i);
  await Promise.all([
    db.service.syncQueueIdentity("08142026", "doc-1", "right-token", "1", timestamp),
    db.service.syncQueueIdentity("08142026", "doc-1", "right-token", "1", timestamp),
    db.service.update("08142026", "doc-1", { status: "done" }),
  ]);
  assert.equal(db.state().row.original_response.queue_id, "1");
  assert.equal(db.state().row.original_response.status, "done");
  await assert.rejects(db.service.syncQueueIdentity("08142026", "doc-1", "right-token", "2", timestamp), SignInV2ConflictError);
  await assert.rejects(db.service.syncQueueIdentity("08142026", "doc-1", "right-token", "1", "2026-08-14T10:02:00-05:00"), SignInV2ConflictError);
});

test("return-buy queue synchronization preserves its adjusted timestamp", async () => {
  const db = database();
  await db.service.create("08142026", "doc-1", {
    v2_submission_token_hash: "right-token", v2_kind: "return-buy",
    signedDate: "2026-08-14T10:00:00-05:00",
  });
  const timestamp = "2026-08-14T10:01:00-05:00";
  await db.service.syncQueueIdentity("08142026", "doc-1", "right-token", "1(1)", timestamp);
  assert.equal(db.state().row.original_response.created_at, timestamp);
  assert.equal(db.state().row.original_response.signedDate, timestamp);
});

test("staff status changes require the matching queue entry and preserve payment data", async () => {
  const db = database();
  await db.service.create("08142026", "doc-1", {
    queue_id: "1(1)", status: "In-progress", paid_money: 5,
    v2_staff_revision: 0,
  });
  const transition = {
    queueId: "1(1)", expectedStatus: "In-progress", status: "pending", operationId: "operation-1",
  };
  await assert.rejects(db.service.transitionStaffStatus("08142026", "doc-1", {
    ...transition, queueId: "2",
  }), SignInV2ConflictError);
  const result = await db.service.transitionStaffStatus("08142026", "doc-1", transition);
  assert.equal(result.status, "pending");
  assert.equal(result.revision, 1);
  assert.deepEqual(await db.service.transitionStaffStatus("08142026", "doc-1", transition), result);
  assert.equal(db.state().row.original_response.paid_money, 5);
  assert.equal(db.state().row.status, "pending");
  await assert.rejects(db.service.transitionStaffStatus("08142026", "doc-1", {
    ...transition, operationId: "operation-2",
  }), SignInV2ConflictError);
  await assert.rejects(db.service.transitionStaffStatus("08142026", "doc-1", {
    ...transition, expectedStatus: "pending", status: "paid", operationId: "operation-3",
  }), /Invalid status transition/);
});

test("concurrent staff transitions cannot overwrite each other or change a paid record", async () => {
  const db = database();
  await db.service.create("08142026", "doc-1", { queue_id: "1", status: "In-progress" });
  const change = {
    queueId: "1", expectedStatus: "In-progress", status: "pending", operationId: "operation-1",
  };
  const results = await Promise.allSettled([
    db.service.transitionStaffStatus("08142026", "doc-1", change),
    db.service.transitionStaffStatus("08142026", "doc-1", { ...change, status: "left", operationId: "operation-2" }),
  ]);
  assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(results.filter((item) => item.status === "rejected").length, 1);
  await db.service.update("08142026", "doc-1", { status: "paid" });
  if (results[0].status === "fulfilled") {
    await assert.rejects(db.service.transitionStaffStatus("08142026", "doc-1", change), SignInV2ConflictError);
  }
  await assert.rejects(db.service.transitionStaffStatus("08142026", "doc-1", {
    queueId: "1", expectedStatus: "paid", status: "pending", operationId: "operation-3",
  }), /Invalid status transition/);
  assert.equal(db.state().row.status, "paid");
});

test("staff status changes reject conflicting normalized status and preserve unrelated columns", async () => {
  const db = database();
  await db.service.create("08142026", "doc-1", { queue_id: "1", status: "In-progress" });
  const change = {
    queueId: "1", expectedStatus: "In-progress", status: "pending", operationId: "operation-1",
  };
  db.state().row.status = "paid";
  db.state().row.paid_money = "25";
  await assert.rejects(db.service.transitionStaffStatus("08142026", "doc-1", change), SignInV2ConflictError);
  assert.equal(db.state().row.status, "paid");
  assert.equal(db.state().row.paid_money, "25");
  db.state().row.status = "In-progress";
  db.state().row.cash = "25";
  await db.service.transitionStaffStatus("08142026", "doc-1", change);
  assert.equal(db.state().row.paid_money, "25");
  assert.equal(db.state().row.cash, "25");
});

test("invalid transaction rolls back the snapshot and normalized updates", async () => {
  const db = database();
  await db.service.create("08142026", "doc-1", { status: "done", price: 40 });
  await assert.rejects(db.service.update("08142026", "doc-1", {
    status: "paid", transactions: [{ cash: "not-an-amount" }],
  }), /Invalid transaction cash/);
  assert.equal(db.state().row.status, "done");
  assert.equal(db.state().row.original_response.status, "done");
  assert.equal(db.state().transactions.length, 0);
});

test("rejects invalid dates, identities, transaction shapes and missing records", async () => {
  const db = database();
  await assert.rejects(db.service.create("02302026", "doc-1", {}), /Invalid date key/);
  await assert.rejects(db.service.create("08142026", "bad/id", {}), /Invalid document ID/);
  await assert.rejects(db.service.create("08142026", "doc-1", { id: "other" }), /must match/);
  await assert.rejects(db.service.create("08142026", "doc-1", { document_id: "other" }), /must match/);
  await assert.rejects(db.service.create("08142026", "doc-1", { todayKey: "08152026" }), /must match/);
  await assert.rejects(db.service.create("08142026", "doc-1", { transactions: [{} , null] }), /array of objects/);
  await assert.rejects(db.service.update("08142026", "missing", {}), /not found/);
  await assert.rejects(db.service.get("08142026", "missing"), /not found/);
});
