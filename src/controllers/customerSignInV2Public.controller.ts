import { createHash } from "crypto";
import { Request, Response } from "express";
import { customerSignInV2Prisma } from "../services/customerSignInV2Prisma";
import {
  createCustomerSignInV2Service,
  SignInV2ConflictError,
  SignInV2ForbiddenError,
  SignInV2InputError,
  SignInV2NotFoundError,
} from "../services/customerSignInV2";

const service = createCustomerSignInV2Service(customerSignInV2Prisma);
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const allowedFields = new Set([
  "service", "dob", "dateOfBirth", "firstName", "lastName", "name", "age",
  "phone", "phoneNumber", "email", "addressOne", "addressTwo", "city", "state",
  "postalCode", "licenseNumber", "photo_id", "color", "price", "artist", "signature",
  "imagePdfPage", "tattooStyle", "parent_photo_id", "quantity_of_piercing",
  "parentSignature", "nameOfParent", "countryOf", "medicalCondition", "allergies",
  "listedMedicine", "signedDate", "created_at", "deposit", "deposit_category",
  "appointment_id", "deposit_has_been_used", "new_location_of_piercing",
  "selected_jewelry", "isPromotionSelected", "priceService", "priceJewelry",
  "comeback_service",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function errorResponse(res: Response, error: unknown) {
  if (error instanceof SignInV2InputError) return res.status(400).json({ success: false, message: error.message });
  if (error instanceof SignInV2NotFoundError) return res.status(404).json({ success: false, message: "Sign-in not found." });
  if (error instanceof SignInV2ForbiddenError) return res.status(403).json({ success: false, message: "Invalid submission token." });
  if (error instanceof SignInV2ConflictError) return res.status(409).json({ success: false, message: "The sign-in conflicts with an existing submission." });
  console.error("Customer sign-in V2 database operation failed");
  return res.status(500).json({ success: false, message: "Unable to save the sign-in." });
}

export async function createCustomerSignInV2(req: Request, res: Response) {
  const body: unknown = req.body;
  if (!isRecord(body) || typeof body.todayKey !== "string" ||
      typeof body.documentId !== "string" || !uuidV4.test(body.documentId) ||
      typeof body.submissionToken !== "string" || !uuidV4.test(body.submissionToken) ||
      !["piercing", "tattoo", "return-buy", "return-replace"].includes(String(body.kind)) ||
      !isRecord(body.record)) {
    return res.status(400).json({ success: false, message: "Invalid sign-in request." });
  }
  const { todayKey, documentId, submissionToken, kind, record } = body;
  if (Object.keys(record).some((field) => !allowedFields.has(field)) ||
      (record.deposit_has_been_used !== undefined && record.deposit_has_been_used !== false) ||
      typeof record.firstName !== "string" || !record.firstName.trim() ||
      typeof record.lastName !== "string" || !record.lastName.trim() ||
      typeof record.phoneNumber !== "string" || !/^\+1\d{10}$/.test(record.phoneNumber) ||
      typeof record.email !== "string" || !record.email.trim() ||
      typeof record.created_at !== "string" || Number.isNaN(Date.parse(record.created_at)) ||
      record.service !== (kind === "tattoo" ? "tattoo" : "piercing") ||
      (kind === "return-buy" && record.comeback_service !== "buy") ||
      (kind === "return-replace" && record.comeback_service !== "replace")) {
    return res.status(400).json({ success: false, message: "Invalid customer sign-in details." });
  }
  const fingerprint = digest(JSON.stringify({ todayKey, kind, record }));
  const tokenHash = digest(submissionToken);
  const snapshot = {
    ...record,
    id: documentId,
    document_id: documentId,
    todayKey,
    status: "In-progress",
    v2_kind: kind,
    v2_submission_fingerprint: fingerprint,
    v2_submission_token_hash: tokenHash,
  };
  try {
    await service.create(todayKey, documentId, snapshot);
    return res.status(201).json({ success: true });
  } catch (error) {
    if (isRecord(error) && error.code === "P2002") {
      try {
        const existing = await service.get(todayKey, documentId);
        if (existing.v2_submission_fingerprint === fingerprint &&
            existing.v2_submission_token_hash === tokenHash) {
          return res.json({ success: true });
        }
        return res.status(409).json({ success: false, message: "The sign-in conflicts with an existing submission." });
      } catch (readError) {
        return errorResponse(res, readError);
      }
    }
    return errorResponse(res, error);
  }
}

export async function syncCustomerSignInV2Queue(req: Request, res: Response) {
  const body: unknown = req.body;
  if (!isRecord(body) || Object.keys(body).some((field) =>
    !["submissionToken", "queueId", "createdAt"].includes(field)) ||
      typeof body.submissionToken !== "string" || !uuidV4.test(body.submissionToken) ||
      typeof body.queueId !== "string" || !/^\d{1,15}(?:\(\d{1,15}\))?$/.test(body.queueId) ||
      typeof body.createdAt !== "string" || Number.isNaN(Date.parse(body.createdAt)) ||
      !uuidV4.test(req.params.documentId)) {
    return res.status(400).json({ success: false, message: "Invalid queue identity." });
  }
  try {
    await service.syncQueueIdentity(
      req.params.todayKey, req.params.documentId, digest(body.submissionToken),
      body.queueId, body.createdAt,
    );
    return res.json({ success: true });
  } catch (error) {
    return errorResponse(res, error);
  }
}
