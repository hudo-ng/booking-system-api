import { NextFunction, Request, Response } from "express";
import admin from "firebase-admin";
import { customerSignInV2Prisma as prisma } from "../services/customerSignInV2Prisma";
import {
  createCustomerSignInV2Service,
  SignInV2ConflictError,
  SignInV2InputError,
  SignInV2NotFoundError,
} from "../services/customerSignInV2";

const service = createCustomerSignInV2Service(prisma);
const firebaseApp = admin.apps.find((app) => app?.name === "customer-sign-in-v2") ??
  admin.initializeApp({ projectId: "hyberink-16d05" }, "customer-sign-in-v2");

export async function requireCustomerSignInV2Staff(req: Request, res: Response, next: NextFunction) {
  const authorization = req.header("Authorization");
  if (!authorization?.startsWith("Bearer ") || !authorization.slice(7).trim()) {
    return res.sendStatus(401);
  }
  let token: admin.auth.DecodedIdToken;
  try {
    token = await admin.auth(firebaseApp).verifyIdToken(authorization.slice(7));
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    if (typeof code === "string" && [
      "auth/argument-error", "auth/id-token-expired", "auth/id-token-revoked",
      "auth/invalid-id-token", "auth/user-disabled",
    ].includes(code)) return res.sendStatus(401);
    console.error("Unable to verify V2 Firebase authentication:", error);
    return res.status(503).json({ message: "Unable to verify staff authentication." });
  }
  if (typeof token.email !== "string" || !token.email || token.email_verified !== true) {
    return res.sendStatus(403);
  }
  try {
    const employee = await prisma.user.findUnique({
      where: { email: token.email },
      select: { id: true, deletedAt: true, isOwner: true, isAdmin: true, position: true, role: true },
    });
    if (!employee || employee.deletedAt || !["admin", "employee"].includes(employee.role) ||
        (!employee.isOwner && !employee.isAdmin &&
          !["piercing", "tattoo", "receptionist"].includes(employee.position))) {
      return res.sendStatus(403);
    }
    res.locals.customerSignInV2StaffId = employee.id;
    return next();
  } catch (error) {
    console.error("Unable to verify V2 staff access:", error);
    return res.status(503).json({ message: "Unable to verify staff access." });
  }
}

export async function changeCustomerSignInV2Status(req: Request, res: Response) {
  const body: unknown = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((key) => !["queueId", "expectedStatus", "status", "operationId"].includes(key))) {
    return res.status(400).json({ message: "Invalid status transition." });
  }
  const { queueId, expectedStatus, status, operationId } = body as Record<string, unknown>;
  if (typeof queueId !== "string" || typeof expectedStatus !== "string" ||
      typeof status !== "string" || typeof operationId !== "string") {
    return res.status(400).json({ message: "Invalid status transition." });
  }
  try {
    const result = await service.transitionStaffStatus(req.params.todayKey, req.params.documentId, {
      queueId, expectedStatus, status, operationId,
    });
    return res.json(result);
  } catch (error) {
    if (error instanceof SignInV2InputError) return res.status(400).json({ message: error.message });
    if (error instanceof SignInV2NotFoundError) return res.status(404).json({ message: "Sign-in not found." });
    if (error instanceof SignInV2ConflictError) return res.status(409).json({ message: error.message });
    console.error("Unable to update V2 staff status:", error);
    return res.status(500).json({ message: "Unable to update status." });
  }
}
