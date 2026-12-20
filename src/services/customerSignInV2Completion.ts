import { createHash } from "crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { PNG } from "pngjs";
import {
  saveLockedCustomerSignInSnapshot,
  SignInV2ConflictError,
  SignInV2InputError,
  SignInV2NotFoundError,
} from "./customerSignInV2";

type JsonObject = Prisma.InputJsonObject;
type Service = "piercing" | "tattoo";
type CompletionOperation = {
  today_key: string; document_id: string; request_hash: string | null;
  status: string; result: Prisma.JsonValue;
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (record(value)) {
    return `{${Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

export function customerSignInV2CompletionVersion(snapshot: Prisma.JsonValue): string {
  return digest(snapshot);
}

function validDate(key: string): boolean {
  if (!/^\d{8}$/.test(key)) return false;
  const iso = `${key.slice(4)}-${key.slice(0, 2)}-${key.slice(2, 4)}`;
  const date = new Date(`${iso}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso;
}

function validateOperationIdentity(todayKey: string, documentId: string, operationId: unknown): asserts operationId is string {
  if (typeof todayKey !== "string" || !validDate(todayKey) ||
      typeof documentId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(documentId) ||
      typeof operationId !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(operationId)) {
    throw new SignInV2InputError("Invalid completion operation");
  }
}

function assertOperationIdentity(operation: CompletionOperation, todayKey: string, documentId: string): void {
  if (operation.today_key !== todayKey || operation.document_id !== documentId) {
    throw new SignInV2ConflictError("Completion operation conflicts with another sign-in");
  }
}

function completedResult(operation: CompletionOperation, operationId: string): Record<string, unknown> {
  if (operation.status !== "completed" || !record(operation.result) ||
      operation.result.operationId !== operationId) {
    throw new Error("Stored completion operation is invalid");
  }
  return operation.result;
}

async function lockOperation(
  tx: Prisma.TransactionClient, todayKey: string, documentId: string, operationId: string, requestHash: string | null,
): Promise<CompletionOperation> {
  const status = requestHash === null ? "cancelled" : "pending";
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO "CustomerSignInV2Completion" ("id", "today_key", "document_id", "request_hash", "status")
    VALUES (${operationId}, ${todayKey}, ${documentId}, ${requestHash}, ${status}) ON CONFLICT ("id") DO NOTHING
  `);
  const rows = await tx.$queryRaw<CompletionOperation[]>(Prisma.sql`
    SELECT "today_key", "document_id", "request_hash", "status", "result"
    FROM "CustomerSignInV2Completion" WHERE "id" = ${operationId} FOR UPDATE
  `);
  if (rows.length !== 1) throw new Error("Unable to lock completion operation");
  assertOperationIdentity(rows[0], todayKey, documentId);
  return rows[0];
}

async function finishOperation(tx: Prisma.TransactionClient, operationId: string, result: unknown): Promise<void> {
  await tx.$executeRaw(Prisma.sql`
    UPDATE "CustomerSignInV2Completion" SET "status" = 'completed', "result" = ${JSON.stringify(result)}::jsonb
    WHERE "id" = ${operationId}
  `);
}

function cents(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= 0 && value <= 100_000_000_000;
}

function validSignature(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 65536 || !value.startsWith("data:image/png;base64,")) {
    return false;
  }
  const encoded = value.slice("data:image/png;base64,".length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) return false;
  const image = Buffer.from(encoded, "base64");
  if (image.length < 33 || image.toString("base64") !== encoded ||
      !image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      image.readUInt32BE(8) !== 13 || image.toString("ascii", 12, 16) !== "IHDR" ||
      image[28] !== 0) return false;
  const width = image.readUInt32BE(16);
  const height = image.readUInt32BE(20);
  if (!width || !height || width > 2048 || height > 2048 || width * height > 1_048_576) return false;
  let offset = 8;
  let hasData = false;
  let complete = false;
  while (offset + 12 <= image.length) {
    const length = image.readUInt32BE(offset);
    if (length > image.length - offset - 12) return false;
    const type = image.toString("ascii", offset + 4, offset + 8);
    if (type === "IHDR" && offset !== 8) return false;
    if (type === "IDAT") hasData = true;
    offset += length + 12;
    if (type === "IEND") {
      complete = length === 0 && hasData && offset === image.length;
      break;
    }
  }
  if (!complete) return false;
  try {
    const decoded = PNG.sync.read(image);
    for (let index = 0; index < decoded.data.length; index += 4) {
      if (decoded.data[index + 3] > 0 &&
          (decoded.data[index] < 255 || decoded.data[index + 1] < 255 || decoded.data[index + 2] < 255)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function validPhotoUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

interface Completion {
  queueId: string;
  service: Service;
  expectedStatus: "pending" | "In-progress";
  expectedSnapshotVersion: string;
  expectedRowVersion: string;
  operationId: string;
  artistId: string;
  priceCents: number;
  signature: string;
  priceJewelryCents?: number;
  priceSalineCents?: number;
  serviceDescription?: string;
  completedPhotoUrls?: string[];
}

function validate(todayKey: string, documentId: string, input: unknown, actorId: string): Completion {
  if (typeof todayKey !== "string" || !validDate(todayKey) ||
      typeof documentId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(documentId) ||
      typeof actorId !== "string" || !actorId.trim() || actorId.length > 128 ||
      !record(input)) throw new SignInV2InputError("Invalid completion request");
  const common = ["queueId", "service", "expectedStatus", "expectedSnapshotVersion", "expectedRowVersion", "operationId", "artistId", "priceCents", "signature"];
  const piercing = ["priceJewelryCents", "priceSalineCents", "serviceDescription", "completedPhotoUrls"];
  if (Object.keys(input).some((key) => !common.includes(key) &&
      !(input.service === "piercing" && piercing.includes(key))) ||
      typeof input.queueId !== "string" || !/^\d{1,15}(?:\(\d{1,15}\))?$/.test(input.queueId) ||
      (input.service !== "piercing" && input.service !== "tattoo") ||
      (input.expectedStatus !== "pending" && input.expectedStatus !== "In-progress") ||
      typeof input.expectedSnapshotVersion !== "string" || !/^[0-9a-f]{64}$/.test(input.expectedSnapshotVersion) ||
      typeof input.expectedRowVersion !== "string" || !/^\d{1,10}$/.test(input.expectedRowVersion) ||
      typeof input.operationId !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(input.operationId) ||
      typeof input.artistId !== "string" || !input.artistId.trim() || input.artistId.length > 128 ||
      !cents(input.priceCents) || !validSignature(input.signature)) {
    throw new SignInV2InputError("Invalid completion request");
  }
  const commonFields: Completion = {
    queueId: input.queueId, service: input.service, expectedStatus: input.expectedStatus,
    expectedSnapshotVersion: input.expectedSnapshotVersion, expectedRowVersion: input.expectedRowVersion,
    operationId: input.operationId, artistId: input.artistId, priceCents: input.priceCents,
    signature: input.signature,
  };
  if (input.service === "piercing") {
    if (!cents(input.priceJewelryCents) || !cents(input.priceSalineCents) ||
        typeof input.serviceDescription !== "string" || input.serviceDescription.length > 2000 ||
        /Tooth Gem Manual/i.test(input.serviceDescription) ||
        (input.completedPhotoUrls !== undefined &&
          (!Array.isArray(input.completedPhotoUrls) || input.completedPhotoUrls.length > 10 ||
           !input.completedPhotoUrls.every(validPhotoUrl)))) {
      throw new SignInV2InputError("Invalid completion request");
    }
    return {
      ...commonFields, priceJewelryCents: input.priceJewelryCents,
      priceSalineCents: input.priceSalineCents, serviceDescription: input.serviceDescription,
      ...(input.completedPhotoUrls !== undefined ? { completedPhotoUrls: input.completedPhotoUrls } : {}),
    };
  }
  return commonFields;
}

function hasValue(value: unknown): boolean {
  return value !== null && value !== undefined && value !== "";
}

function hasMoney(value: unknown): boolean {
  if (!hasValue(value)) return false;
  const text = String(value);
  return !/^\d+(?:\.\d+)?$/.test(text) || Number(text) !== 0;
}

type LockedRow = {
  id: string; row_version: string; status: string | null; service: string | null;
  paid_money: Prisma.Decimal | null; cash: Prisma.Decimal | null; card: Prisma.Decimal | null;
  tip: Prisma.Decimal | null; tip_cash: Prisma.Decimal | null;
  paid_by: string | null; tracking_payment_id: string | null; cash_id: string | null;
  card_id: string | null; terminal: string | null; deposit_will_be_applied: boolean | null;
  original_response: Prisma.JsonValue;
};

function ensureUnpaid(row: LockedRow, snapshot: Record<string, unknown>) {
  const amounts = ["paid_money", "cash", "card", "tip", "tip_cash", "gift_card_amount"];
  const references = ["paid_by", "tracking_payment_id", "cash_id", "card_id", "gift_card_id", "terminal"];
  if (amounts.some((key) => hasMoney(snapshot[key])) ||
      [row.paid_money, row.cash, row.card, row.tip, row.tip_cash].some(hasMoney) ||
      references.some((key) => hasValue(snapshot[key])) ||
      [row.paid_by, row.tracking_payment_id, row.cash_id, row.card_id, row.terminal].some(hasValue) ||
      (snapshot.transactions !== undefined && snapshot.transactions !== null &&
        (!Array.isArray(snapshot.transactions) || snapshot.transactions.length > 0))) {
    throw new SignInV2ConflictError("Existing payment requires verification");
  }
  if ((snapshot.deposit_will_be_applied !== undefined && snapshot.deposit_will_be_applied !== null &&
       snapshot.deposit_will_be_applied !== false) || row.deposit_will_be_applied === true) {
    throw new SignInV2ConflictError("Appointment deposit verification is required");
  }
}

export function createCustomerSignInV2CompletionService(prisma: PrismaClient) {
  return {
    async findCompletion(todayKey: string, documentId: string, operationId: unknown) {
      validateOperationIdentity(todayKey, documentId, operationId);
      const rows = await prisma.$queryRaw<CompletionOperation[]>(Prisma.sql`
        SELECT "today_key", "document_id", "request_hash", "status", "result"
        FROM "CustomerSignInV2Completion" WHERE "id" = ${operationId}
      `);
      if (!rows[0]) return null;
      assertOperationIdentity(rows[0], todayKey, documentId);
      if (rows[0].status === "cancelled") return { operationId, status: "cancelled" };
      return { operationId, status: "completed", result: completedResult(rows[0], operationId) };
    },
    async cancelCompletion(todayKey: string, documentId: string, operationId: unknown) {
      validateOperationIdentity(todayKey, documentId, operationId);
      return prisma.$transaction(async (tx) => {
        const operation = await lockOperation(tx, todayKey, documentId, operationId, null);
        if (operation.status === "completed") {
          return { operationId, status: "completed", result: completedResult(operation, operationId) };
        }
        if (operation.status === "pending") {
          await tx.$executeRaw(Prisma.sql`
            UPDATE "CustomerSignInV2Completion" SET "status" = 'cancelled', "request_hash" = NULL
            WHERE "id" = ${operationId}
          `);
        } else if (operation.status !== "cancelled") {
          throw new Error("Stored completion operation is invalid");
        }
        return { operationId, status: "cancelled" };
      }, { maxWait: 10000, timeout: 30000 });
    },
    async getVersion(todayKey: string, documentId: string) {
      if (typeof todayKey !== "string" || !validDate(todayKey) ||
          typeof documentId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(documentId)) {
        throw new SignInV2InputError("Invalid sign-in identity");
      }
      const rows = await prisma.$queryRaw<Array<{ row_version: string; original_response: Prisma.JsonValue }>>`
        SELECT xmin::text AS "row_version", "original_response" FROM "NewCustomerSignIn"
        WHERE "today_key" = ${todayKey} AND "document_id" = ${documentId}
      `;
      if (!rows[0]) throw new SignInV2NotFoundError("Sign-in not found");
      if (!record(rows[0].original_response)) throw new Error("Stored sign-in snapshot is invalid");
      return {
        rowVersion: rows[0].row_version,
        snapshotVersion: customerSignInV2CompletionVersion(rows[0].original_response),
      };
    },
    async complete(todayKey: string, documentId: string, input: unknown, actorId: string) {
      const request = validate(todayKey, documentId, input, actorId);
      const requestHash = digest({ todayKey, documentId, actorId, request });
      return prisma.$transaction(async (tx) => {
        const operation = await lockOperation(tx, todayKey, documentId, request.operationId, requestHash);
        if (operation.status === "cancelled") throw new SignInV2ConflictError("Completion operation was cancelled");
        if (operation.request_hash !== requestHash) {
          throw new SignInV2ConflictError("Completion operation conflicts with a previous request");
        }
        if (operation.status === "completed") return completedResult(operation, request.operationId);
        if (operation.status !== "pending") throw new Error("Stored completion operation is invalid");
        const rows = await tx.$queryRaw<LockedRow[]>`
          SELECT "id", xmin::text AS "row_version", "status", "service", "paid_money", "cash", "card", "tip", "tip_cash",
            "paid_by", "tracking_payment_id", "cash_id", "card_id", "terminal",
            "deposit_will_be_applied", "original_response"
          FROM "NewCustomerSignIn"
          WHERE "today_key" = ${todayKey} AND "document_id" = ${documentId}
          FOR UPDATE
        `;
        const row = rows[0];
        if (!row) throw new SignInV2NotFoundError("Sign-in not found");
        const snapshot = row.original_response;
        if (!record(snapshot) || snapshot.queue_id !== request.queueId ||
            (snapshot.id !== undefined && snapshot.id !== documentId) ||
            (snapshot.document_id !== undefined && snapshot.document_id !== documentId) ||
            (snapshot.todayKey !== undefined && snapshot.todayKey !== todayKey) ||
            row.service !== request.service || snapshot.service !== request.service ||
            (request.service === "tattoo" ? snapshot.v2_kind !== "tattoo" :
              !["piercing", "return-buy", "return-replace"].includes(String(snapshot.v2_kind)))) {
          throw new SignInV2ConflictError("Queue identity or service does not match");
        }
        const last = snapshot.v2_completion_operation;
        if (record(last) && last.id === request.operationId) {
          if (last.requestHash !== requestHash || !record(last.result) ||
              last.result.operationId !== request.operationId) {
            throw new SignInV2ConflictError("Operation conflicts with a previous request");
          }
          await finishOperation(tx, request.operationId, last.result);
          return last.result;
        }
        if (last !== undefined && last !== null) {
          throw new SignInV2ConflictError("A completion operation already exists");
        }
        if (row.status !== request.expectedStatus || snapshot.status !== request.expectedStatus ||
            row.row_version !== request.expectedRowVersion ||
            customerSignInV2CompletionVersion(row.original_response) !== request.expectedSnapshotVersion) {
          throw new SignInV2ConflictError("Sign-in changed since it was loaded");
        }
        const revision = snapshot.v2_staff_revision ?? 0;
        if (typeof revision !== "number" || !Number.isSafeInteger(revision) ||
            revision < 0 || revision >= Number.MAX_SAFE_INTEGER) {
          throw new Error("Stored staff revision is invalid");
        }
        ensureUnpaid(row, snapshot);
        const existingTransactions = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "NewCustomerSignInTransaction"
          WHERE "customer_sign_in_id" = ${row.id} FOR UPDATE
        `;
        if (existingTransactions.length) throw new SignInV2ConflictError("Existing payment requires verification");
        const artists = await tx.$queryRaw<Array<{ id: string; name: string; position: string; role: string; deletedAt: Date | null }>>`
          SELECT "id", "name", "position", "role", "deletedAt" FROM "User"
          WHERE "id" = ${request.artistId} FOR SHARE
        `;
        const artist = artists[0];
        if (!artist || artist.deletedAt || artist.position !== request.service ||
            !["admin", "employee"].includes(artist.role) || !artist.name.trim()) {
          throw new SignInV2InputError("Invalid artist");
        }
        const updatedAt = new Date().toISOString();
        const nextRevision = revision + 1;
        const result: JsonObject = {
          operationId: request.operationId, todayKey, documentId, queueId: request.queueId,
          service: request.service, status: "done", artist: artist.name, updatedAt, revision: nextRevision,
        };
        const updated: JsonObject = {
          ...(snapshot as JsonObject), status: "done", artist: artist.name,
          price: request.priceCents / 100, updated_at: updatedAt, v2_staff_revision: nextRevision,
          ...(request.service === "piercing" ? {
            priceJewelry: request.priceJewelryCents! / 100,
            priceSaline: request.priceSalineCents! / 100,
            priceService: request.serviceDescription!,
            signatureURL: request.signature,
            ...(request.completedPhotoUrls !== undefined ? { completed_photo_urls: request.completedPhotoUrls } : {}),
          } : {
            expected_final_payment: request.priceCents / 100,
            proof_of_signaure: request.signature,
            deposit_will_be_applied: false,
          }),
          v2_completion_operation: { id: request.operationId, requestHash, result },
        };
        await saveLockedCustomerSignInSnapshot(tx, row.id, updated);
        await finishOperation(tx, request.operationId, result);
        return result;
      }, { maxWait: 10000, timeout: 30000 });
    },
  };
}
