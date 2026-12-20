import { Prisma, PrismaClient } from "@prisma/client";
import dayjs from "dayjs";
import { Request, Response } from "express";

const prisma = new PrismaClient();
const BOOKING_FEE_ASSIGNEES = [
  "6a0c3e58-d4e4-4f32-8585-9fbb81b08417",
  "bab24c5b-ec93-4386-bdfb-7b0e1f25eb7f",
  "317b8640-2920-4d1d-853f-c8552545e634",
];
const REPORT_FIELDS = [
  "id", "color", "price", "priceJewelry", "priceSaline", "priceService",
  "taxTotal", "tax_total", "taxJewelry", "tax_jewelry", "taxSaline",
  "tax_saline", "firstName", "lastName", "phoneNumber", "phone", "tip",
  "artist", "signedDate", "paid_money", "deposit", "deposit_has_been_used",
  "cash", "card", "paid_by", "deposit_category", "appointment_id", "status",
] as const;
const TRANSACTION_FIELDS = ["id", "created_at", "total", "cash", "card"] as const;
const PAGE_SIZE = 2000;

interface PaymentReportRow {
  id: string;
  document_id: string;
  service_date: Date;
  today_key: string;
  original_response: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function dateOnly(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value
    ? null
    : date;
}

export async function getLatestPaymentReportDate(_req: Request, res: Response) {
  try {
    const latest = await prisma.newCustomerSignIn.findFirst({
      orderBy: { service_date: "desc" },
      select: { service_date: true },
    });
    return res.json({
      latest_date: latest ? latest.service_date.toISOString().slice(0, 10) : null,
    });
  } catch (error) {
    console.error(
      "Latest Payment V2 date failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
    return res.status(500).json({ message: "Failed to fetch latest imported sign-in date." });
  }
}

export async function getPaymentReportV2(req: Request, res: Response) {
  const { startDate, endDate, artist } = req.body ?? {};
  const start = dateOnly(startDate);
  const end = dateOnly(endDate);
  if (!start || !end || start > end || typeof artist !== "string") {
    return res.status(400).json({
      message: "Provide valid startDate, endDate, and artist.",
    });
  }

  try {
    const bookedAppointments = await prisma.appointment.findMany({
      where: {
        assignedById: { in: BOOKING_FEE_ASSIGNEES },
        startTime: {
          gte: dayjs(startDate).subtract(1, "day").toDate(),
          lte: dayjs(endDate).add(1, "day").toDate(),
        },
      },
      select: { id: true, customerName: true },
    });

    const filteredData: Record<string, unknown>[] = [];
    const tattooData: Record<string, unknown>[] = [];
    let totalCountTattooFormPaid = 0;
    let cursor: Pick<PaymentReportRow, "service_date" | "document_id" | "id"> | undefined;
    const projectRow = (row: PaymentReportRow) => {
      const source = row.original_response;
      if (!isObject(source)) throw new Error("Invalid saved sign-in snapshot");
      if (source.status != null && typeof source.status !== "string") {
        throw new Error("Invalid saved sign-in status");
      }
      if (source.artist != null && typeof source.artist !== "string") {
        throw new Error("Invalid saved sign-in artist");
      }
      const result: Record<string, unknown> = {};
      for (const field of REPORT_FIELDS) {
        if (field in source) result[field] = source[field];
      }
      result.created_at = row.today_key;
      if (source.transactions != null) {
        if (!Array.isArray(source.transactions)) {
          throw new Error("Invalid saved transaction list");
        }
        result.transactions = source.transactions.map((transaction) => {
          if (!isObject(transaction)) throw new Error("Invalid saved transaction");
          const item: Record<string, unknown> = {};
          for (const field of TRANSACTION_FIELDS) {
            if (field in transaction) item[field] = transaction[field];
          }
          return item;
        });
      }
      return result;
    };

    for (;;) {
      const afterCursor = cursor
        ? Prisma.sql`AND (s."service_date", s."document_id", s."id") >
            (${cursor.service_date}::date, ${cursor.document_id}, ${cursor.id})`
        : Prisma.empty;
      const rows = await prisma.$queryRaw<PaymentReportRow[]>(Prisma.sql`
        WITH page AS MATERIALIZED (
          SELECT s."id", s."document_id", s."service_date", s."today_key", s."original_response"
          FROM "NewCustomerSignIn" AS s
          WHERE s."service_date" >= ${start}::date
            AND s."service_date" <= ${end}::date
            ${afterCursor}
          ORDER BY s."service_date" ASC, s."document_id" ASC, s."id" ASC
          LIMIT ${PAGE_SIZE}
        )
        SELECT page."id", page."document_id", page."service_date", page."today_key",
          CASE WHEN jsonb_typeof(page."original_response") = 'object' THEN
            (SELECT COALESCE(jsonb_object_agg(field.key, field.value), '{}'::jsonb)
             FROM jsonb_each(page."original_response") AS field
             WHERE field.key IN (${Prisma.join([...REPORT_FIELDS, "transactions"])}))
          ELSE page."original_response" END AS "original_response"
        FROM page
        ORDER BY page."service_date" ASC, page."document_id" ASC, page."id" ASC
      `);

      for (const row of rows) {
        const item = projectRow(row);
        const status = typeof item.status === "string" ? item.status.toLowerCase() : "";
        if (
          (status === "paid" || status === "done") &&
          (artist === "All" ||
            (typeof item.artist === "string" && item.artist.toLowerCase() === artist.toLowerCase()))
        ) {
          filteredData.push(item);
        }
        if (item.color !== "piercing") {
          tattooData.push(item);
          if (item.status === "paid" || item.status === "done") totalCountTattooFormPaid++;
        }
      }
      if (rows.length < PAGE_SIZE) break;
      const last = rows[rows.length - 1];
      cursor = { service_date: last.service_date, document_id: last.document_id, id: last.id };
    }

    return res.json({
      data: filteredData,
      bookedAppointments,
      count: {
        totalCountTattooForm: tattooData.length,
        totalCountTattooFormPaid,
      },
      tattooData,
    });
  } catch (error) {
    console.error(
      "Payment V2 report failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
    return res.status(500).json({ message: "Failed to fetch Payment V2 report." });
  }
}
