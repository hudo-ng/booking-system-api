import Router from "express";
import {
  createGiftCardForCustomer,
  deductGiftCardForOwner,
  purchaseGiftCard,
  getGiftCardByCode,
  listGiftCardsForOwner,
  redeemGiftCard,
  validateGiftCardForPayment,
} from "../controllers/giftCard.controller";
import { authenticate } from "../middleware/auth";
import { requireOwner } from "../middleware/requireOwner";
import express from "express";
import path from "path";

const router = Router();

router.use(
  "/assets",
  express.static(path.resolve(__dirname, "../../public/gift-cards")),
);
router.post("/purchase", purchaseGiftCard);
router.get("/admin", authenticate, requireOwner, listGiftCardsForOwner);
router.post("/admin", authenticate, requireOwner, createGiftCardForCustomer);
router.post(
  "/admin/deduct",
  authenticate,
  requireOwner,
  deductGiftCardForOwner,
);
router.post("/validate-payment", validateGiftCardForPayment);
router.get("/:code", getGiftCardByCode);
router.post("/redeem", authenticate, redeemGiftCard);

export default router;
