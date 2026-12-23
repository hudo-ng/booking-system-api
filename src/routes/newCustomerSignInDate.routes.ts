import { Router } from "express";
import { importCustomerSignInsForDate } from "../controllers/newCustomerSignInDate.controller";
import { refreshCustomerSignInsForDate, refreshMonthlyCustomerSignIns } from "../controllers/newCustomerSignInRefresh.controller";
import { authenticate } from "../middleware/auth";
import { enforceDevice } from "../middleware/enforceDevice";
import { requireOwner } from "../middleware/requireOwner";

const router = Router();

router.post("/import-date", authenticate, enforceDevice, requireOwner, importCustomerSignInsForDate);
router.post("/refresh-date", authenticate, enforceDevice, requireOwner, refreshCustomerSignInsForDate);
router.post("/refresh", authenticate, enforceDevice, requireOwner, refreshMonthlyCustomerSignIns);

export default router;
