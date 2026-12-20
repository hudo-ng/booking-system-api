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
const { createPaymentQuoteService } = load(path.resolve(__dirname, "../src/services/customerSignInV2PaymentQuote.ts"), {
  "./customerSignInV2PaymentPlan": plan,
});
const row = (changes = {}) => ({
  today_key: "08142026", document_id: "one", service: "piercing", status: "done",
  price: "40", price_jewelry: "12.5", price_saline: "3.25", paid_money: null,
  deposit_will_be_applied: false, original_response: { queue_id: "1", v2_kind: "piercing" },
  ...changes,
});
const request = { todayKey: "08142026", documentId: "one", queueId: "1", service: "piercing" };
function service(rows) {
  return createPaymentQuoteService({ newCustomerSignIn: { findMany: async () => rows } });
}

test("quotes use persisted prices and matching queue identities, not request-supplied amounts", async () => {
  const result = await service([row()]).quote([request]);
  assert.equal(result[0].dueCents, 5700);
  assert.equal(result[0].servicePriceCents, 4000);
  assert.equal(result[0].documentId, "one");
  assert.equal(result[0].status, "done");
  assert.equal(result[0].original_response, undefined);
  await assert.rejects(service([row()]).quote([{ ...request, queueId: "2" }]), /queue/i);
  await assert.rejects(service([]).quote([request]), /not found/i);
});

test("quotes reject duplicate, already-paid piercing and unverified deposit records", async () => {
  await assert.rejects(service([row()]).quote([request, request]), /duplicate/i);
  await assert.rejects(service([row({ status: "paid" })]).quote([request]), /status/i);
  await assert.rejects(service([row({ deposit_will_be_applied: true })]).quote([request]), /deposit/i);
  await assert.rejects(service([row({ paid_money: "1" })]).quote([request]), /payment/i);
  await assert.rejects(service([row()]).quote([{ ...request, dueCents: 1 }]), /request/i);
});

test("tattoo quotes subtract recorded partial payments without reapplying a deposit", async () => {
  const tattoo = row({
    service: "tattoo", status: "paid", price: "200", paid_money: "50",
    expected_final_payment: "200",
    original_response: { queue_id: "1", v2_kind: "tattoo" },
  });
  const result = await service([tattoo]).quote([{ ...request, service: "tattoo" }]);
  assert.equal(result[0].dueCents, 15000);
  const adjusted = await service([{ ...tattoo, expected_final_payment: "175" }]).quote([{ ...request, service: "tattoo" }]);
  assert.equal(adjusted[0].dueCents, 12500);
  await assert.rejects(service([{ ...tattoo, paid_money: "200" }]).quote([{ ...request, service: "tattoo" }]), /balance/i);
  await assert.rejects(service([{ ...tattoo, expected_final_payment: null }]).quote([{ ...request, service: "tattoo" }]), /missing/i);
  await assert.rejects(service([{ ...tattoo, deposit_will_be_applied: true }]).quote([{ ...request, service: "tattoo" }]), /deposit/i);
});
