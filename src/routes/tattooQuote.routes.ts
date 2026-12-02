import { Router } from "express";
import {
  chatAboutQuote,
  getTattooQuoteSettings,
  updateTattooQuoteSettings,
} from "../controllers/tattooQuote.controller";
import { authenticate, authorize } from "../middleware/auth";
import { enforceDevice } from "../middleware/enforceDevice";

const router = Router();

router.use(authenticate, enforceDevice, authorize(["admin", "employee"]));
router.get("/settings", getTattooQuoteSettings);
router.put("/settings", updateTattooQuoteSettings);
router.post("/chat", chatAboutQuote);

export default router;
