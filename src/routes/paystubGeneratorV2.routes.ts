import { PrismaClient } from "@prisma/client";
import dayjs from "dayjs";
import customParseFormat from "dayjs/plugin/customParseFormat";
import { NextFunction, Request, Response, Router } from "express";
import { authenticate, authorize } from "../middleware/auth";
import { enforceDevice } from "../middleware/enforceDevice";
import {
  generateNicolePaystubDataV2,
  generateReceptionPaystubPreviewV2,
  generateYenPaystubDataV2,
} from "../controllers/paystubGeneratorV2Auth.controller";
import {
  generatePiercingPaystubV2,
  generateTattooPaystubV2,
} from "../controllers/paystubGeneratorV2Management.controller";

dayjs.extend(customParseFormat);
const prisma = new PrismaClient();
const router = Router();

async function requireOwner(req: Request, res: Response, next: NextFunction) {
  try {
    const actorId = (req as Request & { user?: { userId?: string } }).user?.userId;
    if (!actorId) return res.sendStatus(401);
    const actor = await prisma.user.findUnique({
      where: { id: actorId },
      select: { isOwner: true },
    });
    if (!actor?.isOwner) return res.sendStatus(403);
    next();
  } catch (error) {
    console.error("Generator V2 authorization failed:", error instanceof Error ? error.message : "Unknown error");
    return res.status(500).json({ error: "Unable to authorize payroll request" });
  }
}

function validatePeriod(req: Request, res: Response, next: NextFunction) {
  const { start_date, end_date } = req.body ?? {};
  if (
    typeof start_date !== "string" ||
    typeof end_date !== "string" ||
    !dayjs(start_date, "YYYY-MM-DD", true).isValid() ||
    !dayjs(end_date, "YYYY-MM-DD", true).isValid() ||
    end_date < start_date
  ) {
    return res.status(400).json({ error: "Invalid date range" });
  }
  next();
}

router.use(authenticate, enforceDevice, authorize(["admin", "employee"]), requireOwner, validatePeriod);
router.post("/tattoo-artist", generateTattooPaystubV2);
router.post("/piercing-artist", generatePiercingPaystubV2);
router.post("/yen-artist", generateYenPaystubDataV2);
router.post("/nicole-artist", generateNicolePaystubDataV2);
router.post("/reception-paystub", generateReceptionPaystubPreviewV2);

export default router;
