import { Prisma, PrismaClient } from "@prisma/client";

type JsonObject = Prisma.InputJsonObject;
type TransactionClient = Prisma.TransactionClient;

interface StaffStatusChange {
  queueId: string;
  expectedStatus: string;
  status: string;
  operationId: string;
}

export class SignInV2InputError extends Error {}
export class SignInV2NotFoundError extends Error {}
export class SignInV2ForbiddenError extends Error {}
export class SignInV2ConflictError extends Error {}

function isJson(value: unknown): value is Prisma.InputJsonValue | null {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  return typeof value === "object" && Object.values(value).every(isJson);
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" &&
    !Array.isArray(value) && isJson(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function boolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function amount(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" && typeof value !== "number") {
    throw new SignInV2InputError(`Invalid ${field}`);
  }
  const result = String(value).trim();
  if (!/^-?\d{1,16}(?:\.\d{1,4})?$/.test(result)) {
    throw new SignInV2InputError(`Invalid ${field}`);
  }
  return result;
}

function json(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (value === undefined || value === null) return Prisma.DbNull;
  if (!isJson(value)) throw new SignInV2InputError("Invalid JSON value");
  return value;
}

function locationName(value: unknown): string | null {
  return text(isObject(value) ? value.name : value);
}

function serviceDate(todayKey: string): Date {
  if (!/^\d{8}$/.test(todayKey)) throw new SignInV2InputError("Invalid date key");
  const iso = `${todayKey.slice(4)}-${todayKey.slice(0, 2)}-${todayKey.slice(2, 4)}`;
  const date = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
    throw new SignInV2InputError("Invalid date key");
  }
  return date;
}

function validateIdentity(todayKey: string, documentId: string): Date {
  const date = serviceDate(todayKey);
  if (!documentId || documentId.length > 128 || /[\/\u0000-\u001f]/.test(documentId)) {
    throw new SignInV2InputError("Invalid document ID");
  }
  return date;
}

function validateSnapshot(value: unknown): asserts value is JsonObject {
  if (!isObject(value)) throw new SignInV2InputError("Expected a JSON object");
  if (value.transactions !== undefined && value.transactions !== null &&
      (!Array.isArray(value.transactions) || !value.transactions.every(isObject))) {
    throw new SignInV2InputError("Transactions must be an array of objects");
  }
}

function storedSnapshot(value: unknown): JsonObject {
  try {
    validateSnapshot(value);
    return value;
  } catch (error) {
    if (error instanceof SignInV2InputError) {
      throw new Error("Stored sign-in snapshot is invalid");
    }
    throw error;
  }
}

function validateSnapshotIdentity(value: JsonObject, todayKey: string, documentId: string) {
  if (value.id !== undefined && value.id !== documentId) {
    throw new SignInV2InputError("Snapshot ID must match document ID");
  }
  if (value.document_id !== undefined && value.document_id !== documentId) {
    throw new SignInV2InputError("Snapshot document_id must match document ID");
  }
  if (value.todayKey !== undefined && value.todayKey !== todayKey) {
    throw new SignInV2InputError("Snapshot todayKey must match date key");
  }
}

function normalized(snapshot: JsonObject) {
  const servicePrice = snapshot.priceService;
  const numericServicePrice =
    (typeof servicePrice === "number" || typeof servicePrice === "string") &&
    /^-?\d{1,16}(?:\.\d{1,4})?$/.test(String(servicePrice).trim())
      ? String(servicePrice).trim()
      : null;

  return {
    service: text(snapshot.service),
    status: text(snapshot.status),
    artist: text(snapshot.artist),
    first_name: text(snapshot.firstName),
    last_name: text(snapshot.lastName),
    name: text(snapshot.name),
    phone: text(snapshot.phoneNumber) ?? text(snapshot.phone),
    email: text(snapshot.email),
    appointment_id: text(snapshot.appointment_id),
    color: text(snapshot.color),
    dob: text(snapshot.dob),
    date_of_birth: text(snapshot.dateOfBirth),
    age: text(snapshot.age),
    phone_number: text(snapshot.phoneNumber),
    address_one: text(snapshot.addressOne),
    address_two: text(snapshot.addressTwo),
    city: locationName(snapshot.city),
    state: locationName(snapshot.state),
    postal_code: text(snapshot.postalCode),
    license_number: text(snapshot.licenseNumber),
    photo_id: text(snapshot.photo_id),
    legacy_photo_id: text(snapshot.photoId),
    parent_photo_id: text(snapshot.parent_photo_id),
    legacy_parent_id: text(snapshot.parentId),
    signature: text(snapshot.signature),
    image_pdf_page: text(snapshot.imagePdfPage),
    tattoo_style: text(snapshot.tattooStyle),
    quantity_of_piercing: text(snapshot.quantity_of_piercing),
    medical_condition: text(snapshot.medicalCondition),
    allergies: text(snapshot.allergies),
    listed_medicine: text(snapshot.listedMedicine),
    signed_date: text(snapshot.signedDate),
    source_created_at: text(snapshot.created_at),
    source_updated_at: json(snapshot.updated_at),
    source_document_id: text(snapshot.document_id),
    source_today_key: text(snapshot.todayKey),
    deposit_category: text(snapshot.deposit_category),
    deposit_has_been_used: boolean(snapshot.deposit_has_been_used),
    deposit_will_be_applied: boolean(snapshot.deposit_will_be_applied),
    selected_jewelry: text(snapshot.selected_jewelry),
    is_promotion_selected: boolean(snapshot.isPromotionSelected),
    proof_image: text(snapshot.proof_image),
    parent_signature: text(snapshot.parentSignature),
    name_of_parent: text(snapshot.nameOfParent),
    country_of: text(snapshot.countryOf),
    comeback_service: text(snapshot.comeback_service),
    proof_of_signaure: text(snapshot.proof_of_signaure),
    has_sent_aftercare: boolean(snapshot.has_sent_aftercare),
    flag_warning: boolean(snapshot.flag_warning),
    paid_by: text(snapshot.paid_by),
    tracking_payment_id: text(snapshot.tracking_payment_id),
    cash_id: text(snapshot.cash_id),
    card_id: text(snapshot.card_id),
    terminal: text(snapshot.terminal),
    completed_photo_urls: json(snapshot.completed_photo_urls),
    new_location_of_piercing: json(snapshot.new_location_of_piercing),
    tracking_cart: json(snapshot.tracking_cart),
    price: amount(snapshot.price, "price"),
    price_jewelry: amount(snapshot.priceJewelry, "priceJewelry"),
    price_saline: amount(snapshot.priceSaline, "priceSaline"),
    price_service: numericServicePrice,
    expected_final_payment: amount(snapshot.expected_final_payment, "expected_final_payment"),
    paid_money: amount(snapshot.paid_money, "paid_money"),
    deposit: amount(snapshot.deposit, "deposit"),
    cash: amount(snapshot.cash, "cash"),
    card: amount(snapshot.card, "card"),
    tip: amount(snapshot.tip, "tip"),
    tip_cash: amount(snapshot.tip_cash, "tip_cash"),
    tax_total: amount(snapshot.taxTotal, "taxTotal"),
    tax_jewelry: amount(snapshot.taxJewelry, "taxJewelry"),
    tax_saline: amount(snapshot.taxSaline, "taxSaline"),
    original_response: snapshot,
    mapping_version: 2,
  };
}

async function syncTransactions(
  tx: TransactionClient,
  customerSignInId: string,
  value: Prisma.InputJsonValue | null | undefined,
) {
  if (value === undefined) return;
  const transactions = value === null ? [] : value;
  if (!Array.isArray(transactions) || !transactions.every(isObject)) {
    throw new SignInV2InputError("Transactions must be an array of objects");
  }
  for (const [sourceIndex, item] of transactions.entries()) {
    const data = {
      source_id: text(item.id),
      cash: amount(item.cash, "transaction cash"),
      card: amount(item.card, "transaction card"),
      tip: amount(item.tip, "transaction tip"),
      tip_cash: amount(item.tip_cash, "transaction tip_cash"),
      total: amount(item.total, "transaction total"),
      paid_by: text(item.paid_by),
      tracking_payment_id: text(item.tracking_payment_id),
      cash_id: text(item.cash_id),
      card_id: text(item.card_id),
      terminal: text(item.terminal),
      source_created_at: json(item.created_at),
      original_transaction: item,
    };
    await tx.newCustomerSignInTransaction.upsert({
      where: {
        customer_sign_in_id_source_index: {
          customer_sign_in_id: customerSignInId,
          source_index: sourceIndex,
        },
      },
      create: { ...data, customer_sign_in_id: customerSignInId, source_index: sourceIndex },
      update: data,
    });
  }
  await tx.newCustomerSignInTransaction.deleteMany({
    where: { customer_sign_in_id: customerSignInId, source_index: { gte: transactions.length } },
  });
}

export async function saveLockedCustomerSignInSnapshot(
  tx: TransactionClient,
  rowId: string,
  snapshot: Prisma.InputJsonObject,
) {
  validateSnapshot(snapshot);
  await tx.newCustomerSignIn.update({ where: { id: rowId }, data: normalized(snapshot) });
  await syncTransactions(tx, rowId, snapshot.transactions);
}

export function createCustomerSignInV2Service(prisma: PrismaClient) {
  return {
    async get(todayKey: string, documentId: string) {
      validateIdentity(todayKey, documentId);
      const row = await prisma.newCustomerSignIn.findUnique({
        where: { today_key_document_id: { today_key: todayKey, document_id: documentId } },
        select: { original_response: true },
      });
      if (!row) throw new SignInV2NotFoundError("Sign-in not found");
      return storedSnapshot(row.original_response);
    },

    async create(todayKey: string, documentId: string, value: unknown) {
      const date = validateIdentity(todayKey, documentId);
      validateSnapshot(value);
      validateSnapshotIdentity(value, todayKey, documentId);
      const snapshot: JsonObject = { ...value, id: documentId };
      const mapped = normalized(snapshot);
      return prisma.$transaction(async (tx) => {
        const row = await tx.newCustomerSignIn.create({
          data: {
            ...mapped,
            today_key: todayKey,
            document_id: documentId,
            service_date: date,
            original_response: snapshot,
          },
          select: { id: true },
        });
        await syncTransactions(tx, row.id, snapshot.transactions);
        return { document_id: documentId, today_key: todayKey };
      });
    },

    async update(todayKey: string, documentId: string, value: unknown) {
      validateIdentity(todayKey, documentId);
      validateSnapshot(value);
      validateSnapshotIdentity(value, todayKey, documentId);
      return prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string; original_response: Prisma.JsonValue }>>`
          SELECT "id", "original_response" FROM "NewCustomerSignIn"
          WHERE "today_key" = ${todayKey} AND "document_id" = ${documentId}
          FOR UPDATE
        `;
        const row = rows[0];
        if (!row) throw new SignInV2NotFoundError("Sign-in not found");
        const snapshot: JsonObject = { ...storedSnapshot(row.original_response), ...value, id: documentId };
        await saveLockedCustomerSignInSnapshot(tx, row.id, snapshot);
        return { document_id: documentId, today_key: todayKey };
      });
    },

    async transitionStaffStatus(todayKey: string, documentId: string, change: StaffStatusChange) {
      validateIdentity(todayKey, documentId);
      if (!change || typeof change.queueId !== "string" ||
          !/^\d{1,15}(?:\(\d{1,15}\))?$/.test(change.queueId) ||
          typeof change.operationId !== "string" ||
          !/^[a-zA-Z0-9-]{1,128}$/.test(change.operationId) ||
          !["In-progress", "pending"].includes(change.expectedStatus) ||
          !["In-progress", "pending", "left"].includes(change.status) ||
          change.expectedStatus === change.status) {
        throw new SignInV2InputError("Invalid status transition");
      }
      return prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string; status: string | null; original_response: Prisma.JsonValue }>>`
          SELECT "id", "status", "original_response" FROM "NewCustomerSignIn"
          WHERE "today_key" = ${todayKey} AND "document_id" = ${documentId}
          FOR UPDATE
        `;
        const row = rows[0];
        if (!row) throw new SignInV2NotFoundError("Sign-in not found");
        const previous = storedSnapshot(row.original_response);
        if (previous.queue_id !== change.queueId) {
          throw new SignInV2ConflictError("Queue identity does not match");
        }
        if (row.status !== previous.status) {
          throw new SignInV2ConflictError("Stored sign-in status requires verification");
        }
        const last = previous.v2_staff_last_operation;
        if (isObject(last) && last.id === change.operationId) {
          if (last.expectedStatus !== change.expectedStatus || last.status !== change.status ||
              previous.status !== last.status || previous.v2_staff_revision !== last.revision ||
              typeof last.updatedAt !== "string" || typeof last.revision !== "number") {
            throw new SignInV2ConflictError("Operation conflicts with a previous request");
          }
          return {
            documentId, queueId: change.queueId, status: change.status,
            updatedAt: last.updatedAt, revision: last.revision,
          };
        }
        if (previous.status !== change.expectedStatus) {
          throw new SignInV2ConflictError("Status changed since it was loaded");
        }
        const revision = previous.v2_staff_revision ?? 0;
        if (typeof revision !== "number" || !Number.isSafeInteger(revision) ||
            revision < 0 || revision >= Number.MAX_SAFE_INTEGER) {
          throw new Error("Stored staff revision is invalid");
        }
        const updatedAt = new Date().toISOString();
        const nextRevision = revision + 1;
        const snapshot: JsonObject = {
          ...previous,
          status: change.status,
          updated_at: updatedAt,
          v2_staff_revision: nextRevision,
          v2_staff_last_operation: {
            id: change.operationId, expectedStatus: change.expectedStatus,
            status: change.status, updatedAt, revision: nextRevision,
          },
        };
        await tx.newCustomerSignIn.update({
          where: { id: row.id },
          data: { status: change.status, source_updated_at: updatedAt, original_response: snapshot },
        });
        return { documentId, queueId: change.queueId, status: change.status, updatedAt, revision: nextRevision };
      });
    },

    async syncQueueIdentity(
      todayKey: string,
      documentId: string,
      tokenHash: string,
      queueId: string,
      createdAt: string,
    ) {
      validateIdentity(todayKey, documentId);
      return prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string; original_response: Prisma.JsonValue }>>`
          SELECT "id", "original_response" FROM "NewCustomerSignIn"
          WHERE "today_key" = ${todayKey} AND "document_id" = ${documentId}
          FOR UPDATE
        `;
        const row = rows[0];
        if (!row) throw new SignInV2NotFoundError("Sign-in not found");
        const previous = storedSnapshot(row.original_response);
        if (previous.v2_submission_token_hash !== tokenHash) {
          throw new SignInV2ForbiddenError("Invalid submission token");
        }
        if (previous.queue_id !== undefined &&
            (previous.queue_id !== queueId || previous.created_at !== createdAt)) {
          throw new SignInV2ConflictError("Queue identity is already assigned");
        }
        const snapshot: JsonObject = {
          ...previous,
          queue_id: queueId,
          created_at: createdAt,
          ...(previous.v2_kind === "return-buy" || previous.v2_kind === "return-replace"
            ? { signedDate: createdAt }
            : {}),
        };
        await tx.newCustomerSignIn.update({ where: { id: row.id }, data: normalized(snapshot) });
      });
    },
  };
}
