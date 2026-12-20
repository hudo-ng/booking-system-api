const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const file = path.resolve(__dirname, "../src/services/customerSignInV2PaymentPlan.ts");
const source = ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;
const loaded = { exports: {} };
new Function("require", "module", "exports", source)(createRequire(file), loaded, loaded.exports);
const { quotePiercing, quoteTattoo, allocatePayment, PaymentPlanError } = loaded.exports;

test("piercing quotes retain the existing itemized tax and whole-dollar rounding", () => {
  assert.deepEqual(quotePiercing({ price: "40.00", priceJewelry: "12.50", priceSaline: "3.25" }), {
    serviceCents: 4000, jewelryCents: 1250, salineCents: 325,
    jewelryTaxCents: 103, salineTaxCents: 27, totalCents: 5700,
  });
  assert.equal(quotePiercing({ price: 0, priceJewelry: 6, priceSaline: 0 }).totalCents, 600);
  assert.throws(() => quotePiercing({ price: -1, priceJewelry: 0, priceSaline: 0 }), PaymentPlanError);
  assert.throws(() => quotePiercing({ price: "1.001", priceJewelry: 0, priceSaline: 0 }), PaymentPlanError);
});

test("tattoo quotes apply only a verified, unused accepted appointment deposit", () => {
  const appointment = {
    id: "appointment-1", depositAmount: "50.00", depositStatus: "accepted",
    depositHasBeenUsed: false, depositCategory: "online",
  };
  assert.equal(quoteTattoo({ price: "200.00", appointmentId: "appointment-1", applyDeposit: true }, appointment).totalCents, 15000);
  assert.equal(quoteTattoo({ price: "200.00", appointmentId: "appointment-1", applyDeposit: false }, null).totalCents, 20000);
  for (const invalid of [
    null, { ...appointment, id: "another" },
    { ...appointment, depositStatus: "pending" },
    { ...appointment, depositHasBeenUsed: true },
    { ...appointment, depositCategory: "Has been moved" },
  ]) {
    assert.throws(() => quoteTattoo({ price: "200.00", appointmentId: "appointment-1", applyDeposit: true }, invalid), PaymentPlanError);
  }
});

test("batch allocations preserve each customer's due and every mixed tender total", () => {
  const result = allocatePayment([
    { todayKey: "08142026", documentId: "one", queueId: "1", service: "piercing", status: "done", dueCents: 5700 },
    { todayKey: "08142026", documentId: "two", queueId: "2", service: "piercing", status: "done", dueCents: 4300 },
  ], { cashCents: 2500, cardCents: 3500, giftCardCents: 4000 }, {
    code: "1234567890", status: "ACTIVE", balanceCents: 5000, paymentMethod: "card",
  });
  assert.deepEqual(result, [
    { todayKey: "08142026", documentId: "one", queueId: "1", dueCents: 5700, cashCents: 1700, cardCents: 0, giftCardCents: 4000 },
    { todayKey: "08142026", documentId: "two", queueId: "2", dueCents: 4300, cashCents: 800, cardCents: 3500, giftCardCents: 0 },
  ]);
});

test("batch validation rejects stale, repeated, incomplete and unsupported gift card payments", () => {
  const row = { todayKey: "08142026", documentId: "one", queueId: "1", service: "piercing", status: "done", dueCents: 5700 };
  const gift = { code: "1234567890", status: "ACTIVE", balanceCents: 5700, paymentMethod: "card" };
  const tender = { cashCents: 0, cardCents: 0, giftCardCents: 5700 };
  for (const [rows, funds, card] of [
    [[row, row], { ...tender, giftCardCents: 11400 }, { ...gift, balanceCents: 11400 }],
    [[{ ...row, status: "paid" }], tender, gift],
    [[row], { ...tender, giftCardCents: 5699 }, gift],
    [[row], tender, { ...gift, balanceCents: 5699 }],
    [[row], tender, { ...gift, paymentMethod: "toy donation" }],
    [[row], { ...tender, giftCardCents: 1.5 }, gift],
  ]) assert.throws(() => allocatePayment(rows, funds, card), PaymentPlanError);
});

test("restricted gift cards are allocated only to eligible tattoo records", () => {
  const rows = [
    { todayKey: "08142026", documentId: "piercing", queueId: "1", service: "piercing", status: "done", dueCents: 5000 },
    { todayKey: "08142026", documentId: "tattoo", queueId: "1", service: "tattoo", status: "paid", dueCents: 20000, servicePriceCents: 20000 },
  ];
  const gift = { code: "1234567890", status: "ACTIVE", balanceCents: 20000, paymentMethod: "toy donation" };
  const result = allocatePayment(rows, { cashCents: 5000, cardCents: 0, giftCardCents: 20000 }, gift);
  assert.equal(result[0].cashCents, 5000);
  assert.equal(result[0].giftCardCents, 0);
  assert.equal(result[1].giftCardCents, 20000);
  assert.throws(() => allocatePayment(rows, { cashCents: 0, cardCents: 0, giftCardCents: 25000 }, {
    ...gift, balanceCents: 25000,
  }), PaymentPlanError);
});
