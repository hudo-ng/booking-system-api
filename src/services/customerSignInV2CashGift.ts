import { createHash } from "crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { saveLockedCustomerSignInSnapshot } from "./customerSignInV2";
import { allocatePayment, paymentCents, PaymentPlanError } from "./customerSignInV2PaymentPlan";
import { PaymentQuoteRow, quotePaymentRows, QuoteRequest, validateQuoteRequests } from "./customerSignInV2PaymentQuote";

type LockedRow = PaymentQuoteRow & {
  id: string; artist: string | null; cash: Prisma.Decimal | null;
  first_name: string | null; last_name: string | null; name: string | null; phone: string | null;
};
type PaymentCustomer = QuoteRequest & { amountCents?: number; tipCashCents?: number };
interface PaymentRequest {
  operationId: string;
  customers: PaymentCustomer[];
  cashCents: number;
  giftCardCents: number;
  giftCardCode: string | null;
  cashMethod: "cash" | "cash-app";
}

const PAYMENT_OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type PaymentOperation = { request_hash: string | null; status: string; result: Prisma.JsonValue };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeCents(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 100_000_000_000;
}

function validatePaymentRequest(value: unknown): PaymentRequest {
  if (!isRecord(value) || Object.keys(value).some((key) =>
    !["operationId", "customers", "cashCents", "giftCardCents", "giftCardCode", "cashMethod"].includes(key)) ||
      typeof value.operationId !== "string" ||
      !PAYMENT_OPERATION_ID.test(value.operationId) ||
      !Array.isArray(value.customers) || !safeCents(value.cashCents) || !safeCents(value.giftCardCents) ||
      (value.cashMethod !== "cash" && value.cashMethod !== "cash-app") ||
      (value.giftCardCode !== null && typeof value.giftCardCode !== "string")) {
    throw new PaymentPlanError("Invalid cash or gift card payment");
  }
  const customers = value.customers.map((item) => {
    if (!isRecord(item) || Object.keys(item).some((key) =>
      !["todayKey", "documentId", "queueId", "service", "amountCents", "tipCashCents"].includes(key)) ||
        (item.amountCents !== undefined && (!safeCents(item.amountCents) || item.amountCents === 0)) ||
        (item.tipCashCents !== undefined && !safeCents(item.tipCashCents))) {
      throw new PaymentPlanError("Invalid customer payment");
    }
    return {
      todayKey: item.todayKey, documentId: item.documentId,
      queueId: item.queueId, service: item.service, amountCents: item.amountCents,
      tipCashCents: item.tipCashCents,
    };
  });
  const identities = customers.map(({ todayKey, documentId, queueId, service }) =>
    ({ todayKey, documentId, queueId, service }));
  validateQuoteRequests(identities);
  const normalizedCustomers: PaymentCustomer[] = identities.map((item, index) => ({
    ...item, ...(customers[index].amountCents !== undefined ? { amountCents: customers[index].amountCents } : {}),
    ...(customers[index].tipCashCents !== undefined ? { tipCashCents: customers[index].tipCashCents } : {}),
  }));
  const code = typeof value.giftCardCode === "string" ? value.giftCardCode.trim().toUpperCase() : null;
  if ((value.giftCardCents > 0 && (!code || !/^[A-Z0-9]{10}$/.test(code))) ||
      (value.giftCardCents === 0 && code)) {
    throw new PaymentPlanError("Invalid gift card details");
  }
  return {
    operationId: value.operationId, customers: normalizedCustomers,
    cashCents: value.cashCents, giftCardCents: value.giftCardCents,
    giftCardCode: code, cashMethod: value.cashMethod,
  };
}

function completedResult(existing: PaymentOperation, operationId: string) {
  if (existing.status !== "completed") throw new Error("Stored V2 payment state is invalid");
  if (!isRecord(existing.result) || existing.result.operationId !== operationId || !Array.isArray(existing.result.customers)) {
    throw new Error("Stored V2 payment result is invalid");
  }
  return existing.result;
}

async function lockOperation(tx: Prisma.TransactionClient, operationId: string, requestHash: string | null) {
  const status = requestHash === null ? "cancelled" : "pending";
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO "CustomerSignInV2Payment" ("id", "request_hash", "status")
    VALUES (${operationId}, ${requestHash}, ${status}) ON CONFLICT ("id") DO NOTHING
  `);
  const rows = await tx.$queryRaw<PaymentOperation[]>(Prisma.sql`
    SELECT "request_hash", "status", "result" FROM "CustomerSignInV2Payment"
    WHERE "id" = ${operationId} FOR UPDATE
  `);
  if (rows.length !== 1) throw new Error("Unable to lock V2 payment operation");
  return rows[0];
}

export function createCashGiftService(prisma: PrismaClient) {
  return {
    async findResult(operationId: unknown) {
      if (typeof operationId !== "string" || !PAYMENT_OPERATION_ID.test(operationId)) {
        throw new PaymentPlanError("Invalid payment operation");
      }
      const [existing] = await prisma.$queryRaw<PaymentOperation[]>(Prisma.sql`
        SELECT "request_hash", "status", "result" FROM "CustomerSignInV2Payment"
        WHERE "id" = ${operationId}
      `);
      if (!existing) return null;
      if (existing.status === "cancelled") throw new PaymentPlanError("Payment operation was cancelled");
      return completedResult(existing, operationId);
    },
    async cancel(operationId: unknown) {
      if (typeof operationId !== "string" || !PAYMENT_OPERATION_ID.test(operationId)) {
        throw new PaymentPlanError("Invalid payment operation");
      }
      return prisma.$transaction(async (tx) => {
        const existing = await lockOperation(tx, operationId, null);
        if (existing.status === "completed") {
          return { operationId, status: "completed", result: completedResult(existing, operationId) };
        }
        if (existing.status === "pending") {
          await tx.$executeRaw(Prisma.sql`
            UPDATE "CustomerSignInV2Payment" SET "status" = 'cancelled', "request_hash" = NULL
            WHERE "id" = ${operationId}
          `);
        } else if (existing.status !== "cancelled") {
          throw new Error("Stored V2 payment state is invalid");
        }
        return { operationId, status: "cancelled" };
      }, { maxWait: 10000, timeout: 30000 });
    },
    async execute(input: unknown, actorId: string) {
      const request = validatePaymentRequest(input);
      if (!actorId) throw new PaymentPlanError("Missing staff identity");
      const requestHash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
      const identities = request.customers.map(({ todayKey, documentId, queueId, service }) =>
        ({ todayKey, documentId, queueId, service }));
      return prisma.$transaction(async (tx) => {
          const operation = await lockOperation(tx, request.operationId, requestHash);
          if (operation.status === "cancelled") throw new PaymentPlanError("Payment operation was cancelled");
          if (operation.request_hash !== requestHash) throw new PaymentPlanError("Payment operation conflicts with an earlier request");
          if (operation.status === "completed") return completedResult(operation, request.operationId);
          if (operation.status !== "pending") throw new Error("Stored V2 payment state is invalid");
          const conditions = identities.map((item) =>
            Prisma.sql`("today_key" = ${item.todayKey} AND "document_id" = ${item.documentId})`);
          const rows = await tx.$queryRaw<LockedRow[]>(Prisma.sql`
            SELECT "id", "today_key", "document_id", "service", "status", "artist", "first_name", "last_name", "name", "phone", "price",
              "price_jewelry", "price_saline", "paid_money", "cash", "expected_final_payment",
              "deposit_will_be_applied", "original_response"
            FROM "NewCustomerSignIn"
            WHERE ${Prisma.join(conditions, " OR ")}
            ORDER BY "today_key", "document_id"
            FOR UPDATE
          `);
          const quotes = quotePaymentRows(identities, rows);
          const payable = quotes.map((quote, index) => {
            const amount = request.customers[index].amountCents ?? quote.dueCents;
            if (amount > quote.dueCents || (quote.service === "piercing" && amount !== quote.dueCents)) {
              throw new PaymentPlanError("Customer payment amount exceeds or does not match the balance");
            }
            return { ...quote, dueCents: amount };
          });
          const gift = request.giftCardCode
            ? await tx.giftCard.findUnique({
                where: { code: request.giftCardCode },
                select: { id: true, code: true, balance: true, status: true, paymentMethod: true },
              })
            : null;
          const giftBalanceCents = gift ? paymentCents(gift.balance, "gift card balance") : 0;
          const allocations = allocatePayment(payable, {
            cashCents: request.cashCents, cardCents: 0, giftCardCents: request.giftCardCents,
          }, gift ? { ...gift, balanceCents: giftBalanceCents } : null);
          const byDocument = new Map(rows.map((row) => [`${row.today_key}:${row.document_id}`, row]));
          let giftRemaining = giftBalanceCents;
          if (gift && request.giftCardCents) {
            const dollars = (request.giftCardCents / 100).toFixed(2);
            const updated = await tx.$queryRaw<Array<{ balance: number }>>(Prisma.sql`
              WITH payment AS (SELECT ${dollars}::numeric AS amount, ${gift.id}::text AS id)
              UPDATE "GiftCard" AS card SET
                "balance" = ROUND(card."balance"::numeric - payment.amount, 2)::double precision,
                "status" = CASE WHEN ROUND(card."balance"::numeric - payment.amount, 2) = 0
                  THEN 'REDEEMED'::"GiftCardStatus" ELSE card."status" END,
                "updatedAt" = CURRENT_TIMESTAMP
              FROM payment
              WHERE card."id" = payment.id AND card."status" = 'ACTIVE'::"GiftCardStatus"
                AND card."balance"::numeric >= payment.amount
              RETURNING card."balance"
            `);
            if (updated.length !== 1) throw new PaymentPlanError("Gift card balance changed; verify it and retry");
            giftRemaining = paymentCents(updated[0].balance, "gift card balance") + request.giftCardCents;
          }
          const createdAt = new Date().toISOString();
          const customers: Prisma.InputJsonObject[] = [];
          for (const [index, allocation] of allocations.entries()) {
            const row = byDocument.get(`${allocation.todayKey}:${allocation.documentId}`);
            if (!row || !isRecord(row.original_response) || !row.artist) {
              throw new PaymentPlanError("Customer payment information is incomplete");
            }
            const snapshot = row.original_response as Prisma.InputJsonObject;
            const existingTransactions = snapshot.transactions ?? [];
            if (!Array.isArray(existingTransactions) || existingTransactions.some((item) => !isRecord(item))) {
              throw new PaymentPlanError("Existing customer transactions are invalid");
            }
            const referenceId = `v2-${request.operationId}-${index}`;
            const base = {
              referenceId, artist: row.artist, item_service: row.service,
              document_id: row.document_id, service_price: payable[index].servicePriceCents / 100,
              customer_name: row.name ?? [row.first_name, row.last_name].filter(Boolean).join(" "),
              customer_phone: row.phone ?? "",
              jewelry_price: row.price_jewelry === null ? 0 : paymentCents(row.price_jewelry.toString(), "jewelry price") / 100,
              saline_price: row.price_saline === null ? 0 : paymentCents(row.price_saline.toString(), "saline price") / 100,
            };
            const cashRecord = allocation.cashCents
              ? await tx.trackingPayment.create({
                  data: { ...base, paymentType: request.cashMethod === "cash" ? "Cash" : "CashApp",
                    transactionType: request.cashMethod === "cash" ? "CashPayment" : "CashAppPayment",
                    payment_method: request.cashMethod, amount: allocation.cashCents / 100, device_number: "v2" },
                  select: { id: true },
                })
              : null;
            const giftRecord = allocation.giftCardCents
              ? await tx.trackingPayment.create({
                  data: { ...base, paymentType: "Gift Card", transactionType: "GiftCardPayment",
                    payment_method: "Gift Card", amount: allocation.giftCardCents / 100, device_number: "v2" },
                  select: { id: true },
                })
              : null;
            if (giftRecord && gift) {
              giftRemaining -= allocation.giftCardCents;
              await tx.giftCardRedemption.create({
                data: { giftCardId: gift.id, amount: allocation.giftCardCents / 100,
                  balanceAfter: giftRemaining / 100, redeemedById: actorId,
                  note: `V2 POS payment - ${row.service}` },
              });
            }
            const paidBy = allocation.cashCents && allocation.giftCardCents
              ? `${request.cashMethod} & gift card` : allocation.cashCents ? request.cashMethod : "gift card";
            const tipCashCents = request.customers[index].tipCashCents ?? 0;
            const transaction: Prisma.InputJsonObject = {
              id: `${request.operationId}-${index}`, total: allocation.dueCents / 100,
              cash: allocation.cashCents / 100, card: 0, gift_card_amount: allocation.giftCardCents / 100,
              tip_cash: tipCashCents / 100,
              paid_by: paidBy, tracking_payment_id: cashRecord?.id ?? giftRecord?.id ?? "",
              cash_id: cashRecord?.id ?? "", gift_card_id: giftRecord?.id ?? "", created_at: createdAt,
            };
            const paidCents = (row.paid_money === null ? 0 : paymentCents(row.paid_money.toString(), "paid amount")) + allocation.dueCents;
            const cashCents = (row.cash === null ? 0 : paymentCents(row.cash.toString(), "cash amount")) + allocation.cashCents;
            const previousGift = snapshot.gift_card_amount;
            const previousGiftCents = previousGift === undefined || previousGift === null
              ? 0 : paymentCents(typeof previousGift === "string" || typeof previousGift === "number" ? previousGift : "", "gift card amount");
            const previousTip = snapshot.tip_cash;
            const previousTipCents = previousTip === undefined || previousTip === null
              ? 0 : paymentCents(typeof previousTip === "string" || typeof previousTip === "number" ? previousTip : "", "cash tip");
            if (!safeCents(paidCents) || !safeCents(cashCents) ||
                !safeCents(previousGiftCents + allocation.giftCardCents) ||
                !safeCents(previousTipCents + tipCashCents)) {
              throw new PaymentPlanError("Invalid cumulative payment amount");
            }
            const revision = snapshot.v2_payment_revision ?? 0;
            if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 ||
                revision >= Number.MAX_SAFE_INTEGER) throw new Error("Stored payment revision is invalid");
            const updated: Prisma.InputJsonObject = {
              ...snapshot, status: "paid", paid_by: paidBy, paid_money: paidCents / 100,
              cash: cashCents / 100, gift_card_amount: (previousGiftCents + allocation.giftCardCents) / 100,
              tip_cash: (previousTipCents + tipCashCents) / 100,
              tracking_payment_id: cashRecord?.id ?? giftRecord?.id ?? "",
              cash_id: cashRecord?.id ?? "", gift_card_id: giftRecord?.id ?? "",
              updated_at: createdAt, v2_payment_revision: revision + 1,
              transactions: [...existingTransactions, transaction],
              ...(row.service === "piercing" ? {
                taxJewelry: payable[index].taxJewelryCents / 100,
                taxSaline: payable[index].taxSalineCents / 100,
                taxTotal: (payable[index].taxJewelryCents + payable[index].taxSalineCents) / 100,
              } : {}),
            };
            await saveLockedCustomerSignInSnapshot(tx, row.id, updated);
            customers.push({
              todayKey: allocation.todayKey, documentId: allocation.documentId, queueId: allocation.queueId,
              service: row.service ?? "", paidCents: allocation.dueCents,
              cashCents: allocation.cashCents, giftCardCents: allocation.giftCardCents,
              paidMoneyCents: paidCents, cashTotalCents: cashCents,
              giftCardTotalCents: previousGiftCents + allocation.giftCardCents,
              tipCashCents, tipCashTotalCents: previousTipCents + tipCashCents,
              paidBy, status: "paid",
              trackingPaymentId: cashRecord?.id ?? giftRecord?.id ?? "",
              cashId: cashRecord?.id ?? "", giftCardId: giftRecord?.id ?? "",
              revision: revision + 1, updatedAt: createdAt, transaction,
              transactions: updated.transactions ?? [],
              taxJewelryCents: payable[index].taxJewelryCents,
              taxSalineCents: payable[index].taxSalineCents,
            });
          }
          const result: Prisma.InputJsonObject = { operationId: request.operationId, customers };
          await tx.$executeRaw(Prisma.sql`
            UPDATE "CustomerSignInV2Payment" SET "status" = 'completed', "result" = ${JSON.stringify(result)}::jsonb
            WHERE "id" = ${request.operationId}
          `);
          return result;
        }, { maxWait: 10000, timeout: 30000 });
    },
  };
}
