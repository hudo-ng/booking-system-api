import { Request, Response } from "express";
import { customerSignInV2Prisma } from "../services/customerSignInV2Prisma";
import { PaymentPlanError } from "../services/customerSignInV2PaymentPlan";
import { createPaymentQuoteService } from "../services/customerSignInV2PaymentQuote";
import { createCashGiftService } from "../services/customerSignInV2CashGift";

const service = createPaymentQuoteService(customerSignInV2Prisma);
const paymentService = createCashGiftService(customerSignInV2Prisma);

export async function quoteCustomerSignInV2Payment(req: Request, res: Response) {
  const body: unknown = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((key) => key !== "customers") || !("customers" in body)) {
    return res.status(400).json({ message: "Invalid payment quote request." });
  }

  try {
    const customers = await service.quote(body.customers);
    return res.json({ customers });
  } catch (error) {
    if (error instanceof PaymentPlanError) return res.status(400).json({ message: error.message });
    console.error("Unable to quote V2 customer payment:", error);
    return res.status(500).json({ message: "Unable to quote customer payment." });
  }
}

export async function payCustomerSignInV2CashGift(req: Request, res: Response) {
  const staffId: unknown = res.locals.customerSignInV2StaffId;
  if (typeof staffId !== "string" || !staffId) return res.sendStatus(401);
  try {
    const result = await paymentService.execute(req.body, staffId);
    return res.json(result);
  } catch (error) {
    if (error instanceof PaymentPlanError) return res.status(400).json({ message: error.message });
    console.error("Unable to record V2 customer payment:", error);
    return res.status(500).json({ message: "Unable to confirm customer payment. Retry the same operation." });
  }
}

export async function getCustomerSignInV2Payment(req: Request, res: Response) {
  const staffId: unknown = res.locals.customerSignInV2StaffId;
  if (typeof staffId !== "string" || !staffId) return res.sendStatus(401);
  try {
    const result = await paymentService.findResult(req.params.operationId);
    if (!result) return res.status(404).json({ message: "Payment operation not found." });
    return res.json(result);
  } catch (error) {
    if (error instanceof PaymentPlanError) return res.status(400).json({ message: error.message });
    console.error("Unable to recover V2 customer payment:", error);
    return res.status(500).json({ message: "Unable to confirm customer payment." });
  }
}

export async function cancelCustomerSignInV2Payment(req: Request, res: Response) {
  const staffId: unknown = res.locals.customerSignInV2StaffId;
  if (typeof staffId !== "string" || !staffId) return res.sendStatus(401);
  try {
    return res.json(await paymentService.cancel(req.params.operationId));
  } catch (error) {
    if (error instanceof PaymentPlanError) return res.status(400).json({ message: error.message });
    console.error("Unable to cancel V2 customer payment:", error);
    return res.status(500).json({ message: "Payment cancellation was not confirmed. Retry the same operation." });
  }
}
