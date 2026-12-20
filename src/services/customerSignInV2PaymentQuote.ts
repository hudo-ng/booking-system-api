import { Prisma, PrismaClient } from "@prisma/client";
import { paymentCents, PaymentPlanError, quotePiercing, quoteTattoo } from "./customerSignInV2PaymentPlan";

type Service = "piercing" | "tattoo";
export interface QuoteRequest {
  todayKey: string;
  documentId: string;
  queueId: string;
  service: Service;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validDateKey(key: string): boolean {
  if (!/^\d{8}$/.test(key)) return false;
  const date = `${key.slice(4)}-${key.slice(0, 2)}-${key.slice(2, 4)}`;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function validateQuoteRequests(input: unknown): asserts input is QuoteRequest[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 50) {
    throw new PaymentPlanError("Invalid payment quote request");
  }
  const documents = new Set<string>();
  const queues = new Set<string>();
  for (const item of input) {
    if (!isRecord(item) || Object.keys(item).some((key) => !["todayKey", "documentId", "queueId", "service"].includes(key)) ||
        typeof item.todayKey !== "string" || !validDateKey(item.todayKey) ||
        typeof item.documentId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(item.documentId) ||
        typeof item.queueId !== "string" || !/^\d{1,15}(?:\(\d{1,15}\))?$/.test(item.queueId) ||
        (item.service !== "piercing" && item.service !== "tattoo")) {
      throw new PaymentPlanError("Invalid payment quote request");
    }
    const documentKey = `${item.todayKey}:${item.documentId}`;
    const queueKey = `${item.service}:${item.todayKey}:${item.queueId}`;
    if (documents.has(documentKey) || queues.has(queueKey)) {
      throw new PaymentPlanError("Duplicate customer in payment quote");
    }
    documents.add(documentKey);
    queues.add(queueKey);
  }
}

function requiredMoney(value: Prisma.Decimal | null, field: string): string {
  if (value === null) throw new PaymentPlanError(`Missing ${field}`);
  return value.toString();
}

export const paymentQuoteSelect = {
  today_key: true, document_id: true, service: true, status: true,
  price: true, price_jewelry: true, price_saline: true, paid_money: true, expected_final_payment: true,
  deposit_will_be_applied: true, original_response: true,
} satisfies Prisma.NewCustomerSignInSelect;

export type PaymentQuoteRow = Prisma.NewCustomerSignInGetPayload<{ select: typeof paymentQuoteSelect }>;

export function quotePaymentRows(input: QuoteRequest[], rows: PaymentQuoteRow[]) {
      const byDocument = new Map(rows.map((row) => [`${row.today_key}:${row.document_id}`, row]));
      return input.map((item) => {
        const row = byDocument.get(`${item.todayKey}:${item.documentId}`);
        if (!row) throw new PaymentPlanError("Customer sign-in not found");
        const snapshot = row.original_response;
        if (!isRecord(snapshot) || snapshot.queue_id !== item.queueId) {
          throw new PaymentPlanError("Queue identity does not match");
        }
        if (row.service !== item.service || (item.service === "tattoo" && snapshot.v2_kind !== "tattoo") ||
            (item.service === "piercing" && !["piercing", "return-buy", "return-replace"].includes(String(snapshot.v2_kind)))) {
          throw new PaymentPlanError("Customer service does not match");
        }
        if (row.status !== "done" && !(item.service === "tattoo" && row.status === "paid")) {
          throw new PaymentPlanError("Customer status is not payable");
        }
        if (row.deposit_will_be_applied) {
          throw new PaymentPlanError("Appointment deposit verification is required before payment");
        }
        const paidCents = row.paid_money === null ? 0 : paymentCents(row.paid_money.toString(), "paid amount");
        const price = requiredMoney(row.price, "service price");
        const quote = item.service === "piercing"
          ? quotePiercing({
              price, priceJewelry: row.price_jewelry?.toString() ?? "0",
              priceSaline: row.price_saline?.toString() ?? "0",
            })
          : quoteTattoo({
              price: requiredMoney(row.expected_final_payment, "final payment"),
              appointmentId: null, applyDeposit: false,
            }, null);
        if ((item.service === "piercing" || row.status === "done") && paidCents > 0) {
          throw new PaymentPlanError("Existing payment requires verification");
        }
        if (row.status === "paid" && paidCents === 0) {
          throw new PaymentPlanError("Existing payment requires verification");
        }
        const dueCents = quote.totalCents - paidCents;
        if (dueCents <= 0) throw new PaymentPlanError("Customer has no payable balance");
        return {
          todayKey: item.todayKey, documentId: item.documentId, queueId: item.queueId,
          service: item.service, status: row.status, dueCents,
          servicePriceCents: paymentCents(price, "service price"),
          taxJewelryCents: "jewelryTaxCents" in quote ? quote.jewelryTaxCents : 0,
          taxSalineCents: "salineTaxCents" in quote ? quote.salineTaxCents : 0,
        };
      });
}

export function createPaymentQuoteService(prisma: PrismaClient) {
  return {
    async quote(input: unknown) {
      validateQuoteRequests(input);
      const rows = await prisma.newCustomerSignIn.findMany({
        where: { OR: input.map((item) => ({ today_key: item.todayKey, document_id: item.documentId })) },
        select: paymentQuoteSelect,
      });
      return quotePaymentRows(input, rows);
    },
  };
}
