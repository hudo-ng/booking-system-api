import { Prisma, PrismaClient } from "@prisma/client";
import dayjs from "dayjs";

const prisma = new PrismaClient();

export async function loadPaystubSales(start: dayjs.Dayjs, end: dayjs.Dayjs) {
  const rows = await prisma.newCustomerSignIn.findMany({
    where: {
      service_date: {
        gte: new Date(`${start.format("YYYY-MM-DD")}T00:00:00.000Z`),
        lte: new Date(`${end.format("YYYY-MM-DD")}T00:00:00.000Z`),
      },
    },
    orderBy: [{ service_date: "asc" }, { document_id: "asc" }],
    select: {
      today_key: true, mapping_version: true, document_id: true, status: true, artist: true,
      color: true, first_name: true, last_name: true, signed_date: true,
      appointment_id: true, tracking_payment_id: true, paid_by: true, deposit_category: true,
      deposit_has_been_used: true, price: true, price_jewelry: true, price_saline: true,
      tax_total: true, tax_jewelry: true, tax_saline: true, tip: true, paid_money: true,
      deposit: true, cash: true, card: true,
      transactions: {
        orderBy: { source_index: "asc" },
        select: { cash: true, card: true, voided: true },
      },
    },
  });
  const byDay = new Map<string, Prisma.JsonObject[]>();
  for (const row of rows) {
    if (row.mapping_version < 2) throw new Error(`Sign-in fields require enrichment for ${row.today_key}`);
    const item: Prisma.JsonObject = { id: row.document_id };
    const add = (name: string, value: string | boolean | null) => {
      if (value !== null) item[name] = value;
    };
    const addAmount = (name: string, value: Prisma.Decimal | null) => {
      if (value !== null) item[name] = value.toNumber();
    };
    add("status", row.status);
    add("artist", row.artist);
    add("color", row.color);
    add("firstName", row.first_name);
    add("lastName", row.last_name);
    add("signedDate", row.signed_date);
    add("appointment_id", row.appointment_id);
    add("tracking_payment_id", row.tracking_payment_id);
    add("paid_by", row.paid_by);
    add("deposit_category", row.deposit_category);
    add("deposit_has_been_used", row.deposit_has_been_used);
    addAmount("price", row.price);
    addAmount("priceJewelry", row.price_jewelry);
    addAmount("priceSaline", row.price_saline);
    addAmount("taxTotal", row.tax_total);
    addAmount("taxJewelry", row.tax_jewelry);
    addAmount("taxSaline", row.tax_saline);
    addAmount("tip", row.tip);
    addAmount("paid_money", row.paid_money);
    addAmount("deposit", row.deposit);
    addAmount("cash", row.cash);
    addAmount("card", row.card);
    item.transactions = row.transactions.map((transaction) => ({
      cash: transaction.cash?.toNumber() ?? null,
      card: transaction.card?.toNumber() ?? null,
      voided: transaction.voided,
    }));
    const entries = byDay.get(row.today_key) ?? [];
    entries.push(item);
    byDay.set(row.today_key, entries);
  }
  return byDay;
}
