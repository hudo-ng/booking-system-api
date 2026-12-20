import { timingSafeEqual } from "crypto";
import { PrismaClient } from "@prisma/client";
import { Request, Response } from "express";

const prisma = new PrismaClient();
const PAGE_SIZE = 50;

export async function getPaymentReversalHistory(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  const secret = process.env.REVERSAL_HISTORY_SECRET;
  const provided = req.header("x-reversal-history-secret");
  if (!secret) {
    return res.status(503).json({ success: false, error: "Reversal history is not configured." });
  }
  if (
    !provided ||
    Buffer.byteLength(provided) !== Buffer.byteLength(secret) ||
    !timingSafeEqual(Buffer.from(provided), Buffer.from(secret))
  ) {
    return res.status(401).json({ success: false, error: "Unauthorized." });
  }

  const cursor = req.query.cursor;
  if (
    cursor !== undefined &&
    (typeof cursor !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor))
  ) {
    return res.status(400).json({ success: false, error: "Invalid history cursor." });
  }

  try {
    const records = await prisma.paymentReversal.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PAGE_SIZE + 1,
      ...(typeof cursor === "string" && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        type: true,
        amount: true,
        createdAt: true,
        trackingPayment: {
          select: {
            customer_name: true,
            artist: true,
            paymentType: true,
            last4: true,
            referenceId: true,
          },
        },
      },
    });
    const page = records.slice(0, PAGE_SIZE);
    return res.json({
      success: true,
      data: page,
      nextCursor: records.length > PAGE_SIZE ? page[page.length - 1].id : null,
    });
  } catch (error) {
    console.error("Failed to load payment reversal history:", error);
    return res.status(500).json({ success: false, error: "Failed to load reversal history." });
  }
}
