import { Prisma, PrismaClient } from "@prisma/client";
import axios from "axios";
import { Request, Response } from "express";
import { amount } from "../utils/signInAmount";

const prisma = new PrismaClient();
const FETCHING_URL = "https://hyperinkersform.com/api/fetching";
const BATCH_SIZE = 50;

function isJsonValue(value: unknown): value is Prisma.InputJsonValue | null {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return typeof value === "object" && Object.values(value).every(isJsonValue);
}

export function isJsonObject(value: unknown): value is Prisma.InputJsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) && isJsonValue(value);
}

export function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function boolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function json(value: unknown): Prisma.InputJsonValue | undefined {
  return value !== null && value !== undefined && isJsonValue(value) ? value : undefined;
}

function locationName(value: unknown): string | null {
  return text(isJsonObject(value) ? value.name : value);
}

type AmountMapper = (value: unknown, field: string) => string | null;

function additionalFields(item: Prisma.InputJsonObject, toAmount: AmountMapper) {
  return {
    dob: text(item.dob),
    date_of_birth: text(item.dateOfBirth),
    age: text(item.age),
    phone_number: text(item.phoneNumber),
    address_one: text(item.addressOne),
    address_two: text(item.addressTwo),
    city: locationName(item.city),
    state: locationName(item.state),
    source_city: json(item.city),
    source_state: json(item.state),
    shared: json(item.shared),
    postal_code: text(item.postalCode),
    license_number: text(item.licenseNumber),
    photo_id: text(item.photo_id),
    legacy_photo_id: text(item.photoId),
    parent_photo_id: text(item.parent_photo_id),
    legacy_parent_id: text(item.parentId),
    signature: text(item.signature),
    image_pdf_page: text(item.imagePdfPage),
    tattoo_style: text(item.tattooStyle),
    quantity_of_piercing: text(item.quantity_of_piercing),
    medical_condition: text(item.medicalCondition),
    allergies: text(item.allergies),
    listed_medicine: text(item.listedMedicine),
    signed_date: text(item.signedDate),
    source_created_at: text(item.created_at),
    source_updated_at: json(item.updated_at),
    source_document_id: text(item.document_id),
    source_today_key: text(item.todayKey),
    deposit_category: text(item.deposit_category),
    deposit_has_been_used: boolean(item.deposit_has_been_used),
    deposit_will_be_applied: boolean(item.deposit_will_be_applied),
    selected_jewelry: text(item.selected_jewelry),
    is_promotion_selected: boolean(item.isPromotionSelected),
    proof_image: text(item.proof_image),
    parent_signature: text(item.parentSignature),
    name_of_parent: text(item.nameOfParent),
    country_of: text(item.countryOf),
    comeback_service: text(item.comeback_service),
    proof_of_signaure: text(item.proof_of_signaure),
    has_sent_aftercare: boolean(item.has_sent_aftercare),
    flag_warning: boolean(item.flag_warning),
    paid_by: text(item.paid_by),
    tracking_payment_id: text(item.tracking_payment_id),
    cash_id: text(item.cash_id),
    card_id: text(item.card_id),
    terminal: text(item.terminal),
    completed_photo_urls: json(item.completed_photo_urls),
    new_location_of_piercing: json(item.new_location_of_piercing),
    tracking_cart: json(item.tracking_cart),
    price_jewelry: toAmount(item.priceJewelry, "priceJewelry"),
    price_saline: toAmount(item.priceSaline, "priceSaline"),
    price_service: typeof item.priceService === "string" || typeof item.priceService === "number"
      ? String(item.priceService) : null,
    expected_final_payment: toAmount(item.expected_final_payment, "expected_final_payment"),
    tax_jewelry: toAmount(item.taxJewelry ?? item.tax_jewelry, item.taxJewelry == null ? "tax_jewelry" : "taxJewelry"),
    tax_saline: toAmount(item.taxSaline ?? item.tax_saline, item.taxSaline == null ? "tax_saline" : "taxSaline"),
  };
}

export function mapCustomerSignIn(
  item: Prisma.InputJsonObject,
  todayKey: string,
  serviceDate: Date,
  toAmount: AmountMapper,
): Prisma.NewCustomerSignInCreateManyInput {
  if (typeof item.id !== "string" || !item.id.trim()) {
    throw new Error("Source record has no document ID");
  }
  return {
    today_key: todayKey,
    document_id: item.id,
    service_date: serviceDate,
    service: text(item.service),
    status: text(item.status),
    artist: text(item.artist),
    first_name: text(item.firstName),
    last_name: text(item.lastName),
    name: text(item.name),
    phone: text(item.phoneNumber) ?? text(item.phone),
    email: text(item.email),
    appointment_id: text(item.appointment_id),
    color: text(item.color),
    price: toAmount(item.price, "price"),
    paid_money: toAmount(item.paid_money, "paid_money"),
    deposit: toAmount(item.deposit, "deposit"),
    cash: toAmount(item.cash, "cash"),
    card: toAmount(item.card, "card"),
    tip: toAmount(item.tip, "tip"),
    tip_cash: toAmount(item.tip_cash, "tip_cash"),
    tax_total: toAmount(item.taxTotal ?? item.tax_total, item.taxTotal == null ? "tax_total" : "taxTotal"),
    ...additionalFields(item, toAmount),
    original_response: item,
    mapping_version: 2,
  };
}

export function mapSignInTransaction(
  value: Prisma.InputJsonValue | null,
  parentId: string,
  sourceIndex: number,
  toAmount: (value: unknown) => string | null,
): Prisma.NewCustomerSignInTransactionCreateManyInput {
  const item = isJsonObject(value) ? value : {};
  return {
    customer_sign_in_id: parentId,
    source_index: sourceIndex,
    source_id: text(item.id),
    cash: toAmount(item.cash),
    card: toAmount(item.card),
    tip: toAmount(item.tip),
    tip_cash: toAmount(item.tip_cash),
    total: toAmount(item.total),
    paid_by: text(item.paid_by),
    tracking_payment_id: text(item.tracking_payment_id),
    cash_id: text(item.cash_id),
    card_id: text(item.card_id),
    terminal: text(item.terminal),
    voided: boolean(item.voided),
    source_created_at: json(item.created_at),
    original_transaction: value === null ? Prisma.JsonNull : value,
  };
}

export function databaseErrorCode(error: unknown): string | null {
  if (error === null || typeof error !== "object" || !("code" in error)) return null;
  const code = error.code;
  return typeof code === "string" && /^P\d{4}$/.test(code) ? code : null;
}

export function databaseSqlState(error: unknown): string | null {
  if (error === null || typeof error !== "object" || !("meta" in error)) return null;
  const meta = error.meta;
  if (meta === null || typeof meta !== "object" || !("code" in meta)) return null;
  return typeof meta.code === "string" && /^[A-Z0-9]{5}$/.test(meta.code) ? meta.code : null;
}

export async function importSignInsForDate(date: unknown) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { statusCode: 400, body: { success: false as const, message: "Provide date as YYYY-MM-DD." } };
  }
  const serviceDate = new Date(`${date}T00:00:00.000Z`);
  if (
    Number.isNaN(serviceDate.getTime()) ||
    serviceDate.toISOString().slice(0, 10) !== date ||
    serviceDate.getUTCFullYear() < 1900
  ) {
    return { statusCode: 400, body: { success: false as const, message: "Provide a valid date from 1900 onward." } };
  }
  const todayKey = `${date.slice(5, 7)}${date.slice(8, 10)}${date.slice(0, 4)}`;
  let stage: "fetch" | "validate" | "start_transaction" | "insert_signins" |
    "read_signins" | "enrich_signins" | "insert_transactions" | "commit_transaction" = "fetch";
  let batchNumber: number | null = null;

  try {
    const response = await axios.post<unknown>(FETCHING_URL, { endDate: todayKey }, { timeout: 20000 });
    stage = "validate";
    const payload = response.data;
    if (!isJsonObject(payload) || payload.success !== true || !Array.isArray(payload.data)) {
      throw new Error("Invalid source response");
    }

    const seen = new Set<string>();
    const invalidAmountDetails: Array<{
      document_id: string;
      field: string;
      value_type: string;
      value?: string | number;
      value_truncated?: boolean;
    }> = [];
    const records: Prisma.NewCustomerSignInCreateManyInput[] = payload.data.map((item: unknown) => {
      if (!isJsonObject(item) || typeof item.id !== "string" || !item.id.trim()) {
        throw new Error("Source record has no document ID");
      }
      if (seen.has(item.id)) throw new Error("Duplicate source document ID");
      seen.add(item.id);
      const documentId = item.id;
      return mapCustomerSignIn(item, todayKey, serviceDate, (value, field) => {
        const result = amount(value);
        if (result.invalid) {
          const detail: typeof invalidAmountDetails[number] = {
            document_id: documentId,
            field,
            value_type: Array.isArray(value) ? "array" : typeof value,
          };
          if (typeof value === "number") detail.value = value;
          if (typeof value === "string") {
            detail.value = value.slice(0, 200);
            if (value.length > 200) detail.value_truncated = true;
          }
          invalidAmountDetails.push(detail);
        }
        return result.value;
      });
    });

    stage = "start_transaction";
    const result = await prisma.$transaction(async (tx) => {
      let inserted = 0;
      stage = "insert_signins";
      for (let offset = 0; offset < records.length; offset += BATCH_SIZE) {
        batchNumber = Math.floor(offset / BATCH_SIZE) + 1;
        const batch = await tx.newCustomerSignIn.createMany({
          data: records.slice(offset, offset + BATCH_SIZE),
          skipDuplicates: true,
        });
        inserted += batch.count;
      }

      batchNumber = null;
      stage = "read_signins";
      const parents = await tx.newCustomerSignIn.findMany({
        where: { today_key: todayKey },
        select: { id: true, document_id: true, original_response: true, mapping_version: true },
      });
      const savedIds = new Set(parents.map((parent) => parent.document_id));
      if (records.some((record) => !savedIds.has(record.document_id))) {
        throw new Error("Could not retrieve all imported records");
      }

      const transactions: Prisma.NewCustomerSignInTransactionCreateManyInput[] = [];
      let existingRowsEnriched = 0;
      let invalidExistingAmounts = 0;
      let invalidTransactionAmounts = 0;
      let nonArrayTransactions = 0;
      const transactionAmount = (value: unknown) => {
        const result = amount(value);
        if (result.invalid) invalidTransactionAmounts++;
        return result.value;
      };
      stage = "enrich_signins";
      for (const parent of parents) {
        if (!isJsonObject(parent.original_response)) throw new Error("Stored source snapshot is invalid");
        const original = parent.original_response;
        if (parent.mapping_version === 1) {
          const updated = await tx.newCustomerSignIn.updateMany({
            where: { id: parent.id, mapping_version: 1 },
            data: {
              ...additionalFields(original, (value) => {
                const result = amount(value);
                if (result.invalid) invalidExistingAmounts++;
                return result.value;
              }),
              mapping_version: 2,
            },
          });
          existingRowsEnriched += updated.count;
        }
        if (!Array.isArray(original.transactions)) {
          if (original.transactions !== null && original.transactions !== undefined) nonArrayTransactions++;
          continue;
        }
        original.transactions.forEach((value, sourceIndex) => {
          transactions.push(mapSignInTransaction(value, parent.id, sourceIndex, transactionAmount));
        });
      }

      stage = "insert_transactions";
      let transactionsInserted = 0;
      for (let offset = 0; offset < transactions.length; offset += BATCH_SIZE) {
        batchNumber = Math.floor(offset / BATCH_SIZE) + 1;
        const batch = await tx.newCustomerSignInTransaction.createMany({
          data: transactions.slice(offset, offset + BATCH_SIZE),
          skipDuplicates: true,
        });
        transactionsInserted += batch.count;
      }
      batchNumber = null;
      stage = "commit_transaction";
      return { inserted, transactionsInserted, existingRowsEnriched, invalidExistingAmounts,
        invalidTransactionAmounts, nonArrayTransactions };
    }, { maxWait: 10000, timeout: 60000 });

    return { statusCode: 200, body: {
      success: true as const,
      date,
      today_key: todayKey,
      fetched: records.length,
      inserted: result.inserted,
      skipped: records.length - result.inserted,
      invalid_amounts: invalidAmountDetails.length,
      invalid_amount_details: invalidAmountDetails,
      invalid_existing_amounts: result.invalidExistingAmounts,
      invalid_transaction_amounts: result.invalidTransactionAmounts,
      non_array_transactions: result.nonArrayTransactions,
      transactions_inserted: result.transactionsInserted,
      existing_rows_enriched: result.existingRowsEnriched,
    } };
  } catch (error) {
    const isDatabaseFailure = stage !== "fetch" && stage !== "validate";
    const code = isDatabaseFailure ? databaseErrorCode(error) : null;
    const sqlstate = isDatabaseFailure ? databaseSqlState(error) : null;
    const validationMessages = ["Invalid source response", "Source record has no document ID", "Duplicate source document ID"];
    const message = stage === "fetch" ? "Source request failed" :
      stage === "validate" ? (error instanceof Error && validationMessages.includes(error.message) ? error.message : "Invalid source response") :
      "Database write failed";
    console.error(`Customer sign-in date import failed for ${todayKey} (${stage}; batch: ${batchNumber ?? "none"}; code: ${code ?? "unavailable"}; SQLSTATE: ${sqlstate ?? "unavailable"}): ${message}`);
    return { statusCode: isDatabaseFailure ? 500 : 502, body: {
      success: false as const,
      message,
      failed_day: todayKey,
      stage,
      batch_number: batchNumber,
      database_error_code: code,
      database_sqlstate: sqlstate,
    } };
  }
}

export async function importCustomerSignInsForDate(req: Request, res: Response) {
  const result = await importSignInsForDate(req.body?.date);
  return res.status(result.statusCode).json(result.body);
}
