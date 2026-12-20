export class PaymentPlanError extends Error {}

type Money = string | number;
type Service = "piercing" | "tattoo";

interface AppointmentDeposit {
  id: string;
  depositAmount: Money;
  depositStatus: string | null;
  depositHasBeenUsed: boolean;
  depositCategory: string | null;
}

interface PayableRecord {
  todayKey: string;
  documentId: string;
  queueId: string;
  service: Service;
  status: string;
  dueCents: number;
  servicePriceCents?: number;
}

interface Tender {
  cashCents: number;
  cardCents: number;
  giftCardCents: number;
}

interface GiftCard {
  code: string;
  status: string;
  balanceCents: number;
  paymentMethod: string;
}

const MAX_CENTS = 100_000_000_000;

function validCents(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_CENTS;
}

export function paymentCents(value: Money, field: string): number {
  if ((typeof value !== "string" && typeof value !== "number") ||
      !/^\d+(?:\.\d{1,2})?$/.test(String(value))) {
    throw new PaymentPlanError(`Invalid ${field}`);
  }
  const [whole, fraction = ""] = String(value).split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!validCents(result)) throw new PaymentPlanError(`Invalid ${field}`);
  return result;
}

export function quotePiercing(input: { price: Money; priceJewelry: Money; priceSaline: Money }) {
  const serviceCents = paymentCents(input.price, "service price");
  const jewelryCents = paymentCents(input.priceJewelry, "jewelry price");
  const salineCents = paymentCents(input.priceSaline, "saline price");
  const jewelryTax = Number(((jewelryCents / 100) * 0.0825).toFixed(2));
  const salineTax = Number(((salineCents / 100) * 0.0825).toFixed(2));
  const jewelryTaxCents = Math.round(jewelryTax * 100);
  const salineTaxCents = Math.round(salineTax * 100);
  const base = (serviceCents + jewelryCents + salineCents) / 100;
  const totalCents = Math.round(base + Number((jewelryTax + salineTax).toFixed(2))) * 100;
  if (!validCents(totalCents)) throw new PaymentPlanError("Invalid total");
  return { serviceCents, jewelryCents, salineCents, jewelryTaxCents, salineTaxCents, totalCents };
}

export function quoteTattoo(
  input: { price: Money; appointmentId: string | null; applyDeposit: boolean },
  appointment: AppointmentDeposit | null,
) {
  if (typeof input.applyDeposit !== "boolean") throw new PaymentPlanError("Invalid deposit selection");
  const serviceCents = paymentCents(input.price, "service price");
  let depositCents = 0;
  if (input.applyDeposit) {
    if (!input.appointmentId || !appointment || appointment.id !== input.appointmentId ||
        appointment.depositStatus !== "accepted" || appointment.depositHasBeenUsed !== false ||
        appointment.depositCategory?.trim().toLowerCase() === "has been moved") {
      throw new PaymentPlanError("The appointment deposit is not available");
    }
    depositCents = paymentCents(appointment.depositAmount, "deposit");
    if (depositCents === 0) throw new PaymentPlanError("The appointment deposit is not available");
  }
  return { serviceCents, depositCents, totalCents: Math.max(serviceCents - depositCents, 0) };
}

export function allocatePayment(records: PayableRecord[], tender: Tender, giftCard: GiftCard | null) {
  if (!Array.isArray(records) || !records.length || !tender ||
      !validCents(tender.cashCents) || !validCents(tender.cardCents) ||
      !validCents(tender.giftCardCents)) {
    throw new PaymentPlanError("Invalid payment amounts");
  }
  const documents = new Set<string>();
  const queueEntries = new Set<string>();
  let total = 0;
  for (const record of records) {
    if (!record || !/^\d{8}$/.test(record.todayKey) ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(record.documentId) ||
        !/^\d{1,15}(?:\(\d{1,15}\))?$/.test(record.queueId) ||
        !["piercing", "tattoo"].includes(record.service) ||
        !(record.status === "done" || (record.service === "tattoo" && record.status === "paid")) ||
        !validCents(record.dueCents) || record.dueCents === 0) {
      throw new PaymentPlanError("Invalid or unavailable customer payment");
    }
    const documentKey = `${record.todayKey}:${record.documentId}`;
    const queueKey = `${record.service}:${record.todayKey}:${record.queueId}`;
    if (documents.has(documentKey) || queueEntries.has(queueKey)) {
      throw new PaymentPlanError("A customer cannot be included more than once");
    }
    documents.add(documentKey);
    queueEntries.add(queueKey);
    total += record.dueCents;
    if (!validCents(total)) throw new PaymentPlanError("Invalid payment total");
  }
  if (total !== tender.cashCents + tender.cardCents + tender.giftCardCents) {
    throw new PaymentPlanError("Payment tenders must match the total due");
  }
  if (tender.giftCardCents > 0) {
    if (!giftCard || !/^[A-Z0-9]{10}$/.test(giftCard.code) || giftCard.status !== "ACTIVE" ||
        !validCents(giftCard.balanceCents) || giftCard.balanceCents < tender.giftCardCents ||
        typeof giftCard.paymentMethod !== "string") {
      throw new PaymentPlanError("Gift card is unavailable or has insufficient balance");
    }
  } else if (giftCard) {
    throw new PaymentPlanError("A gift card requires a positive amount");
  }
  let remainingGift = tender.giftCardCents;
  const restrictedGift = giftCard?.paymentMethod.trim().toLowerCase() === "toy donation";
  const giftAllocations = records.map((record) => {
    if (restrictedGift && (record.service !== "tattoo" ||
        !validCents(record.servicePriceCents) || record.servicePriceCents < 20000)) {
      return 0;
    }
    const allocated = Math.min(record.dueCents, remainingGift);
    remainingGift -= allocated;
    return allocated;
  });
  if (remainingGift) {
    throw new PaymentPlanError("Toy Donation gift cards require a tattoo valued at $200 or more");
  }
  let remainingCash = tender.cashCents;
  let remainingCard = tender.cardCents;
  return records.map((record, index) => {
    const giftCardCents = giftAllocations[index];
    let remainingDue = record.dueCents - giftCardCents;
    const cashCents = Math.min(remainingDue, remainingCash);
    remainingDue -= cashCents;
    remainingCash -= cashCents;
    const cardCents = Math.min(remainingDue, remainingCard);
    remainingCard -= cardCents;
    return {
      todayKey: record.todayKey, documentId: record.documentId, queueId: record.queueId,
      dueCents: record.dueCents, cashCents, cardCents, giftCardCents,
    };
  });
}
