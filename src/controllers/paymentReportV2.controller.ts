import { PrismaClient } from "@prisma/client";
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
    const [rows, bookedAppointments] = await Promise.all([
      prisma.newCustomerSignIn.findMany({
        where: { service_date: { gte: start, lte: end } },
        select: { today_key: true, original_response: true },
        orderBy: [{ service_date: "asc" }, { document_id: "asc" }],
      }),
      prisma.appointment.findMany({
        where: {
          assignedById: { in: BOOKING_FEE_ASSIGNEES },
          startTime: {
            gte: dayjs(startDate).subtract(1, "day").toDate(),
            lte: dayjs(endDate).add(1, "day").toDate(),
          },
        },
        select: { id: true, customerName: true },
      }),
    ]);

    const allData = rows.map((row) => {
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
    });

    const paidData = allData.filter((item) => {
      const status = typeof item.status === "string" ? item.status.toLowerCase() : "";
      return status === "paid" || status === "done";
    });
    const tattooData = allData.filter((item) => item.color !== "piercing");
    const filteredData = artist === "All"
      ? paidData
      : paidData.filter(
          (item) => typeof item.artist === "string" &&
            item.artist.toLowerCase() === artist.toLowerCase(),
        );

    return res.json({
      data: filteredData,
      bookedAppointments,
      count: {
        totalCountTattooForm: tattooData.length,
        totalCountTattooFormPaid: tattooData.filter(
          (item) => item.status === "paid" || item.status === "done",
        ).length,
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
