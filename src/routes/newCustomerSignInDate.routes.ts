import { Router } from "express";
import { importCustomerSignInsForDate } from "../controllers/newCustomerSignInDate.controller";
import { authenticate } from "../middleware/auth";
import { enforceDevice } from "../middleware/enforceDevice";
import { requireOwner } from "../middleware/requireOwner";

const router = Router();

router.post("/import-date", authenticate, enforceDevice, requireOwner, importCustomerSignInsForDate);

export default router;
