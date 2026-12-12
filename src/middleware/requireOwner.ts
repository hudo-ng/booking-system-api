import { NextFunction, Request, Response } from "express";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

export async function requireOwner(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const userId = (req as any).user?.userId as string | undefined;
  if (!userId) return res.sendStatus(401);

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { isOwner: true },
    });
    if (!user?.isOwner) return res.sendStatus(403);
    return next();
  } catch (error) {
    console.error("Owner access check failed:", error);
    return res.status(500).json({ message: "Could not verify owner access." });
  }
}
