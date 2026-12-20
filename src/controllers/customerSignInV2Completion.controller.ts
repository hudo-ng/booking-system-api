import { Request, Response } from "express";
import { customerSignInV2Prisma } from "../services/customerSignInV2Prisma";
import { createCustomerSignInV2CompletionService } from "../services/customerSignInV2Completion";
import { SignInV2ConflictError, SignInV2InputError, SignInV2NotFoundError } from "../services/customerSignInV2";

const service = createCustomerSignInV2CompletionService(customerSignInV2Prisma);

// This handler is intentionally unmounted; a staff authorization middleware must precede it.
export async function getCustomerSignInV2CompletionVersion(req: Request, res: Response) {
  const actorId: unknown = res.locals.customerSignInV2StaffId;
  if (typeof actorId !== "string" || !actorId.trim()) return res.sendStatus(401);
  try {
    return res.json(await service.getVersion(req.params.todayKey, req.params.documentId));
  } catch (error) {
    if (error instanceof SignInV2InputError) return res.status(400).json({ message: error.message });
    if (error instanceof SignInV2NotFoundError) return res.status(404).json({ message: "Sign-in not found." });
    console.error("Unable to read V2 customer sign-in version:", error);
    return res.status(500).json({ message: "Unable to read sign-in version." });
  }
}

// This handler is intentionally unmounted; a staff authorization middleware must precede it.
export async function completeCustomerSignInV2(req: Request, res: Response) {
  const actorId: unknown = res.locals.customerSignInV2StaffId;
  if (typeof actorId !== "string" || !actorId.trim()) return res.sendStatus(401);
  try {
    return res.json(await service.complete(req.params.todayKey, req.params.documentId, req.body, actorId));
  } catch (error) {
    if (error instanceof SignInV2InputError) return res.status(400).json({ message: error.message });
    if (error instanceof SignInV2NotFoundError) return res.status(404).json({ message: "Sign-in not found." });
    if (error instanceof SignInV2ConflictError) return res.status(409).json({ message: error.message });
    console.error("Unable to complete V2 customer sign-in:", error);
    return res.status(500).json({ message: "Unable to complete sign-in. Retry the same operation." });
  }
}

export async function getCustomerSignInV2Completion(req: Request, res: Response) {
  const actorId: unknown = res.locals.customerSignInV2StaffId;
  if (typeof actorId !== "string" || !actorId.trim()) return res.sendStatus(401);
  try {
    const result = await service.findCompletion(req.params.todayKey, req.params.documentId, req.params.operationId);
    if (!result) return res.sendStatus(404);
    return res.json(result);
  } catch (error) {
    if (error instanceof SignInV2InputError) return res.status(400).json({ message: error.message });
    if (error instanceof SignInV2ConflictError) return res.status(409).json({ message: error.message });
    console.error("Unable to recover V2 customer sign-in completion:", error);
    return res.status(500).json({ message: "Unable to recover completion." });
  }
}

export async function cancelCustomerSignInV2Completion(req: Request, res: Response) {
  const actorId: unknown = res.locals.customerSignInV2StaffId;
  if (typeof actorId !== "string" || !actorId.trim()) return res.sendStatus(401);
  try {
    return res.json(await service.cancelCompletion(req.params.todayKey, req.params.documentId, req.params.operationId));
  } catch (error) {
    if (error instanceof SignInV2InputError) return res.status(400).json({ message: error.message });
    if (error instanceof SignInV2ConflictError) return res.status(409).json({ message: error.message });
    console.error("Unable to cancel V2 customer sign-in completion:", error);
    return res.status(500).json({ message: "Unable to cancel completion. Retry the same operation." });
  }
}
