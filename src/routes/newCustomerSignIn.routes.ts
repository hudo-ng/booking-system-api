import { Router } from "express";
import { importMonthlyCustomerSignIns } from "../controllers/newCustomerSignIn.controller";
import { authenticate } from "../middleware/auth";
import { enforceDevice } from "../middleware/enforceDevice";
import { requireOwner } from "../middleware/requireOwner";

const router = Router();

router.post(
  "/import",
  authenticate,
  enforceDevice,
  requireOwner,
  importMonthlyCustomerSignIns,
);

export default router;
