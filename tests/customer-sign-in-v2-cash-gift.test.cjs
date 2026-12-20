const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function load(file, overrides = {}) {
  const source = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const loaded = { exports: {} };
  const nativeRequire = createRequire(file);
  new Function("require", "module", "exports", source)(
    (name) => Object.hasOwn(overrides, name) ? overrides[name] : nativeRequire(name),
    loaded, loaded.exports,
  );
  return loaded.exports;
}
const plan = load(path.resolve(__dirname, "../src/services/customerSignInV2PaymentPlan.ts"));
const quote = load(path.resolve(__dirname, "../src/services/customerSignInV2PaymentQuote.ts"), {
  "./customerSignInV2PaymentPlan": plan,
});
const source = path.resolve(__dirname, "../src/services/customerSignInV2CashGift.ts");
const snapshots = load(path.resolve(__dirname, "../src/services/customerSignInV2.ts"));
const { createCashGiftService } = load(source, {
  "./customerSignInV2PaymentPlan": plan,
  "./customerSignInV2PaymentQuote": quote,
  "./customerSignInV2": snapshots,
});
const op = "56b8de1c-8258-4dc7-b431-e36ad1338970";
const customer = (documentId, queueId, amount) => ({
  id: `row-${documentId}`, today_key: "08142026", document_id: documentId, service: "piercing",
  status: "done", artist: "Nicole", price: amount, price_jewelry: null, price_saline: null,
  first_name: "Example", last_name: "Customer", name: null, phone: "+12105550123",
  paid_money: null, cash: null, expected_final_payment: null, deposit_will_be_applied: false,
  original_response: { id: documentId, document_id: documentId, queue_id: queueId,
    v2_kind: "piercing", service: "piercing", firstName: "Example", lastName: "Customer",
    phoneNumber: "+12105550123", status: "done", price: Number(amount), artist: "Nicole" },
});
const selection = (documentId, queueId) => ({
  todayKey: "08142026", documentId, queueId, service: "piercing",
});
const request = () => ({
  operationId: op, customers: [selection("one", "1"), selection("two", "2")],
  cashCents: 4000, giftCardCents: 3000, giftCardCode: "1234567890", cashMethod: "cash",
});

function database(options = {}) {
  let state = {
    rows: options.rows ?? [customer("one", "1", "40"), customer("two", "2", "30")],
    gift: { id: "gift-1", code: "1234567890", balance: options.giftBalance ?? 50, status: "ACTIVE", paymentMethod: "card" },
    payments: [], redemptions: [], intents: [], transactions: [],
  };
  let queue = Promise.resolve();
  const prisma = {
    async $queryRaw(query) {
      if (query.sql.includes('FROM "CustomerSignInV2Payment"')) {
        return state.intents.filter((item) => item.id === query.values[0]);
      }
      throw new Error("Unexpected query");
    },
    async $transaction(callback) {
      let release;
      const previous = queue;
      queue = new Promise((resolve) => { release = resolve; });
      await previous;
      const draft = structuredClone(state);
      const tx = {
        async $executeRaw(query) {
          if (query.sql.includes('INSERT INTO "CustomerSignInV2Payment"')) {
            const [id, request_hash, status] = query.values;
            if (!draft.intents.some((item) => item.id === id)) {
              draft.intents.push({ id, request_hash, status, result: null });
            }
            return 1;
          }
          if (query.sql.includes('UPDATE "CustomerSignInV2Payment"')) {
            if (query.sql.includes("'completed'")) {
              const [result, id] = query.values;
              Object.assign(draft.intents.find((item) => item.id === id), { status: "completed", result: JSON.parse(result) });
            } else {
              const [id] = query.values;
              Object.assign(draft.intents.find((item) => item.id === id), { status: "cancelled", request_hash: null });
            }
            return 1;
          }
          throw new Error("Unexpected update");
        },
        async $queryRaw(query) {
          if (query.sql.includes('FROM "CustomerSignInV2Payment"')) {
            return draft.intents.filter((item) => item.id === query.values[0]);
          }
          if (query.sql.includes('FROM "NewCustomerSignIn"')) return draft.rows;
          if (query.sql.includes('UPDATE "GiftCard"')) {
            const amount = Number(query.values[0]);
            if (draft.gift.status !== "ACTIVE" || draft.gift.balance < amount) return [];
            draft.gift.balance = Math.round((draft.gift.balance - amount) * 100) / 100;
            if (!draft.gift.balance) draft.gift.status = "REDEEMED";
            return [{ balance: draft.gift.balance }];
          }
          throw new Error("Unexpected query");
        },
        giftCard: { async findUnique() {
          return { ...draft.gift, balance: options.observedGiftBalance ?? draft.gift.balance };
        } },
        trackingPayment: {
          async create({ data }) {
            if (options.failTracking) throw new Error("tracking write failed");
            const result = { ...data, id: `tracking-${draft.payments.length + 1}` };
            draft.payments.push(result);
            return result;
          },
        },
        giftCardRedemption: {
          async create({ data }) { draft.redemptions.push(data); return data; },
        },
        newCustomerSignIn: {
          async update({ where, data }) {
            const row = draft.rows.find((item) => item.id === where.id);
            Object.assign(row, data);
            return row;
          },
        },
        newCustomerSignInTransaction: {
          async upsert({ where, create, update }) {
            const key = where.customer_sign_in_id_source_index;
            const existing = draft.transactions.find((item) =>
              item.customer_sign_in_id === key.customer_sign_in_id && item.source_index === key.source_index);
            if (existing) Object.assign(existing, update);
            else draft.transactions.push(create);
          },
          async deleteMany({ where }) {
            draft.transactions = draft.transactions.filter((item) =>
              item.customer_sign_in_id !== where.customer_sign_in_id || item.source_index < where.source_index.gte);
          },
        },
      };
      try {
        const result = await callback(tx);
        state = draft;
        return result;
      } finally { release(); }
    },
  };
  return { service: createCashGiftService(prisma), state: () => state };
}

test("batch cash and gift card payment is atomic and safely repeatable", async () => {
  const db = database();
  const [first, repeated] = await Promise.all([
    db.service.execute(request(), "staff-1"),
    db.service.execute(request(), "staff-1"),
  ]);
  assert.deepEqual(first, repeated);
  assert.equal(db.state().gift.balance, 20);
  assert.equal(db.state().redemptions.length, 1);
  assert.equal(db.state().payments.length, 3);
  assert.equal(db.state().intents.length, 1);
  assert.equal(db.state().transactions.length, 2);
  assert.equal(db.state().transactions[0].total, "40");
  assert.equal(db.state().rows[0].price, "40");
  assert.equal(db.state().rows[0].first_name, "Example");
  assert.deepEqual(db.state().rows.map((row) => row.status), ["paid", "paid"]);
  assert.deepEqual(first.customers.map((row) => row.paidCents), [4000, 3000]);
});

test("failed validation rolls back all payment and gift card changes", async () => {
  const db = database();
  await assert.rejects(db.service.execute({ ...request(), giftCardCents: 3100 }, "staff-1"), /match/i);
  assert.equal(db.state().gift.balance, 50);
  assert.equal(db.state().payments.length, 0);
  assert.equal(db.state().intents.length, 0);
  assert.deepEqual(db.state().rows.map((row) => row.status), ["done", "done"]);
});

test("a failure after gift card debit rolls back the entire transaction", async () => {
  const db = database({ failTracking: true });
  await assert.rejects(db.service.execute(request(), "staff-1"), /tracking write failed/);
  assert.equal(db.state().gift.balance, 50);
  assert.equal(db.state().redemptions.length, 0);
  assert.equal(db.state().intents.length, 0);
  assert.deepEqual(db.state().rows.map((row) => row.status), ["done", "done"]);
});

test("invalid existing transaction data rolls back a debit and normalized payment writes", async () => {
  const first = customer("one", "1", "40");
  first.original_response.transactions = [{ id: "bad", cash: "invalid" }];
  const db = database({ rows: [first, customer("two", "2", "30")] });
  await assert.rejects(db.service.execute(request(), "staff-1"), /transaction cash/i);
  assert.equal(db.state().gift.balance, 50);
  assert.equal(db.state().payments.length, 0);
  assert.equal(db.state().transactions.length, 0);
  assert.equal(db.state().rows[0].status, "done");
});

test("multiple gift card redemptions and Cash App allocations retain their actual balances", async () => {
  const db = database();
  await db.service.execute({
    ...request(), cashCents: 2000, giftCardCents: 5000, cashMethod: "cash-app",
  }, "staff-1");
  assert.deepEqual(db.state().redemptions.map((item) => item.balanceAfter), [10, 0]);
  assert.equal(db.state().gift.status, "REDEEMED");
  assert.equal(db.state().payments.filter((item) => item.paymentType === "CashApp").length, 1);
  assert.equal(db.state().payments.filter((item) => item.paymentType === "Gift Card").length, 2);
});

test("redemption balances use the updated gift card balance after a concurrent change", async () => {
  const db = database({ giftBalance: 40, observedGiftBalance: 50 });
  await db.service.execute(request(), "staff-1");
  assert.equal(db.state().gift.balance, 10);
  assert.equal(db.state().redemptions[0].balanceAfter, 10);
});

test("tattoo partial payments accumulate without overpaying", async () => {
  const tattoo = {
    ...customer("one", "1", "200"), service: "tattoo", status: "paid", paid_money: "50",
    expected_final_payment: "200", cash: "50",
    original_response: {
      id: "one", document_id: "one", queue_id: "1", v2_kind: "tattoo",
      service: "tattoo", status: "paid", price: 200, artist: "Nicole",
      expected_final_payment: 200, cash: 50, paid_money: 50, transactions: [],
    },
  };
  const db = database({ rows: [tattoo] });
  const payment = {
    operationId: op, customers: [{ ...selection("one", "1"), service: "tattoo", amountCents: 4000, tipCashCents: 500 }],
    cashCents: 4000, giftCardCents: 0, giftCardCode: null, cashMethod: "cash",
  };
  const result = await db.service.execute(payment, "staff-1");
  assert.equal(result.customers[0].paidMoneyCents, 9000);
  assert.equal(db.state().rows[0].original_response.cash, 90);
  assert.equal(db.state().rows[0].original_response.tip_cash, 5);
  assert.equal(result.customers[0].tipCashCents, 500);
  assert.equal(db.state().rows[0].original_response.transactions.length, 1);
  await db.service.execute({
    ...payment, operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    customers: [{ ...payment.customers[0], amountCents: 1000, tipCashCents: 700 }], cashCents: 1000,
  }, "staff-1");
  assert.equal(db.state().rows[0].original_response.paid_money, 100);
  assert.equal(db.state().rows[0].original_response.tip_cash, 12);
  assert.deepEqual(db.state().transactions.map((item) => item.tip_cash), ["5", "7"]);
});

test("reusing a payment operation for different tenders is rejected", async () => {
  const db = database();
  await db.service.execute(request(), "staff-1");
  await assert.rejects(db.service.execute({ ...request(), cashCents: 5000, giftCardCents: 2000 }, "staff-1"), /operation/i);
  assert.equal(db.state().gift.balance, 20);
  assert.equal(db.state().intents.length, 1);
});

test("saved payment results can be recovered without resubmitting gift card details", async () => {
  const db = database();
  assert.equal(await db.service.findResult(op), null);
  const paid = await db.service.execute(request(), "staff-1");
  assert.deepEqual(await db.service.findResult(op), paid);
  await assert.rejects(db.service.findResult("../invalid"), /operation/i);
});

test("cancelling an unknown operation prevents a delayed payment from committing", async () => {
  const db = database();
  assert.deepEqual(await db.service.cancel(op), { operationId: op, status: "cancelled" });
  assert.deepEqual(await db.service.cancel(op), { operationId: op, status: "cancelled" });
  await assert.rejects(db.service.execute(request(), "staff-1"), /cancelled/i);
  assert.equal(db.state().gift.balance, 50);
  assert.equal(db.state().payments.length, 0);
});

test("cancellation after a committed payment returns its original result", async () => {
  const db = database();
  const paid = await db.service.execute(request(), "staff-1");
  assert.deepEqual(await db.service.cancel(op), { operationId: op, status: "completed", result: paid });
  assert.equal(db.state().gift.balance, 20);
  assert.equal(db.state().payments.length, 3);
});

test("racing cancellation and payment resolve to exactly one outcome", async () => {
  const cancelledFirst = database();
  const [cancellation, delayedPayment] = await Promise.allSettled([
    cancelledFirst.service.cancel(op), cancelledFirst.service.execute(request(), "staff-1"),
  ]);
  assert.equal(cancellation.status, "fulfilled");
  assert.equal(delayedPayment.status, "rejected");
  assert.equal(cancelledFirst.state().gift.balance, 50);

  const paymentFirst = database();
  const [payment, laterCancellation] = await Promise.all([
    paymentFirst.service.execute(request(), "staff-1"), paymentFirst.service.cancel(op),
  ]);
  assert.deepEqual(laterCancellation, { operationId: op, status: "completed", result: payment });
  assert.equal(paymentFirst.state().gift.balance, 20);
});
