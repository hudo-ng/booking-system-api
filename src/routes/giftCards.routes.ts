import Router from "express";
import {
  purchaseGiftCard,
  getGiftCardByCode,
  redeemGiftCard,
} from "../controllers/giftCard.controller";
import { authenticate } from "../middleware/auth";
import express from "express";
import path from "path";

const router = Router();

router.use(
  "/assets",
  express.static(path.resolve(__dirname, "../../public/gift-cards")),
);
router.post("/purchase", purchaseGiftCard);
router.get("/:code", getGiftCardByCode);
router.post("/redeem", authenticate, redeemGiftCard);

export default router;
