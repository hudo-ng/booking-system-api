import { Router } from "express";
import {
  getLatestPaymentReportDate,
  getPaymentReportV2,
} from "../controllers/paymentReportV2.controller";
import { authenticate, authorize } from "../middleware/auth";
import { enforceDevice } from "../middleware/enforceDevice";

const router = Router();

router.get("/latest-date", authenticate, enforceDevice, authorize(["admin", "employee"]), getLatestPaymentReportDate);
router.post("/", authenticate, enforceDevice, authorize(["admin", "employee"]), getPaymentReportV2);

export default router;
