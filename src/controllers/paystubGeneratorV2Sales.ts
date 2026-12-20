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
    select: { today_key: true, original_response: true },
  });
  const byDay = new Map<string, Prisma.JsonObject[]>();
  for (const row of rows) {
    const snapshot = row.original_response;
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      throw new Error(`Invalid imported sign-in snapshot for ${row.today_key}`);
    }
    if (
      (snapshot.status != null && typeof snapshot.status !== "string") ||
      (snapshot.artist != null && typeof snapshot.artist !== "string")
    ) {
      throw new Error(`Invalid imported sign-in status or artist for ${row.today_key}`);
    }
    const entries = byDay.get(row.today_key) ?? [];
    entries.push(snapshot);
    byDay.set(row.today_key, entries);
  }
  return byDay;
}
