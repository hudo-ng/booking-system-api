import { Router } from "express";
import {
  changeCustomerSignInV2Status,
  requireCustomerSignInV2Staff,
} from "../controllers/customerSignInV2Staff.controller";
import {
  cancelCustomerSignInV2Payment, getCustomerSignInV2Payment,
  payCustomerSignInV2CashGift, quoteCustomerSignInV2Payment,
} from "../controllers/customerSignInV2Payment.controller";
import {
  cancelCustomerSignInV2Completion, completeCustomerSignInV2,
  getCustomerSignInV2Completion, getCustomerSignInV2CompletionVersion,
} from "../controllers/customerSignInV2Completion.controller";

const router = Router();

router.post("/payments/quote", requireCustomerSignInV2Staff, quoteCustomerSignInV2Payment);
router.post("/payments/cash-gift", requireCustomerSignInV2Staff, payCustomerSignInV2CashGift);
router.get("/payments/:operationId", requireCustomerSignInV2Staff, getCustomerSignInV2Payment);
router.post("/payments/:operationId/cancel", requireCustomerSignInV2Staff, cancelCustomerSignInV2Payment);
router.get(
  "/:todayKey/:documentId/completion-version",
  requireCustomerSignInV2Staff,
  getCustomerSignInV2CompletionVersion,
);
router.post(
  "/:todayKey/:documentId/completion",
  requireCustomerSignInV2Staff,
  completeCustomerSignInV2,
);
router.get(
  "/:todayKey/:documentId/completion/:operationId",
  requireCustomerSignInV2Staff,
  getCustomerSignInV2Completion,
);
router.post(
  "/:todayKey/:documentId/completion/:operationId/cancel",
  requireCustomerSignInV2Staff,
  cancelCustomerSignInV2Completion,
);
router.patch(
  "/:todayKey/:documentId/status",
  requireCustomerSignInV2Staff,
  changeCustomerSignInV2Status,
);

export default router;
