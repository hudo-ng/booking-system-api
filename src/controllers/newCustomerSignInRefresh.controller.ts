import { Prisma, PrismaClient } from "@prisma/client";
import axios from "axios";
import { Request, Response } from "express";
import { amount } from "../utils/signInAmount";
import {
  databaseErrorCode, databaseSqlState, isJsonObject, mapCustomerSignIn, mapSignInTransaction,
} from "./newCustomerSignInDate.controller";

const prisma = new PrismaClient();
const FETCHING_URL = "https://hyperinkersform.com/api/fetching";

const mappedFields = new Set([
  "id", "service", "status", "artist", "firstName", "lastName", "name", "phoneNumber", "phone",
  "email", "appointment_id", "color", "dob", "dateOfBirth", "age", "addressOne", "addressTwo",
  "city", "state", "shared", "postalCode", "licenseNumber", "photo_id", "photoId",
  "parent_photo_id", "parentId", "signature", "imagePdfPage", "tattooStyle", "quantity_of_piercing",
  "medicalCondition", "allergies", "listedMedicine", "signedDate", "created_at", "updated_at",
  "document_id", "todayKey", "deposit_category", "deposit_has_been_used", "deposit_will_be_applied",
  "selected_jewelry", "isPromotionSelected", "proof_image", "parentSignature", "nameOfParent",
  "countryOf", "comeback_service", "proof_of_signaure", "has_sent_aftercare", "flag_warning",
  "paid_by", "tracking_payment_id", "cash_id", "card_id", "terminal", "completed_photo_urls",
  "new_location_of_piercing", "tracking_cart", "price", "priceJewelry", "priceSaline", "priceService",
  "expected_final_payment", "paid_money", "deposit", "cash", "card", "tip", "tip_cash",
  "taxTotal", "taxJewelry", "taxSaline", "tax_total", "tax_jewelry", "tax_saline", "transactions",
]);

type RefreshDay = {
  success: true;
  date: string;
  today_key: string;
  fetched: number;
  updated: number;
  inserted: number;
  not_imported: number;
  missing_from_source: number;
  transactions_upserted: number;
  invalid_amounts: number;
  unmapped_source_fields: Record<string, number>;
};
type RefreshFailure = {
  success: false;
  message: string;
  failed_day: string;
  stage: string;
  operation: string | null;
  database_error_code: string | null;
  database_sqlstate: string | null;
  database_error_type: string | null;
};
type RefreshResult = { statusCode: number; body: RefreshDay | RefreshFailure };

async function refreshDay(date: string, serviceDate: Date): Promise<RefreshResult> {
  const todayKey = `${date.slice(5, 7)}${date.slice(8, 10)}${date.slice(0, 4)}`;
  let stage: "fetch" | "validate" | "save" = "fetch";
  let operation: "start_transaction" | "read_signins" | "compare_transactions" |
    "insert_signins" | "update_signins" | "upsert_transactions" | "commit_transaction" | null = null;
  try {
    const response = await axios.post<unknown>(FETCHING_URL, { endDate: todayKey }, { timeout: 20000 });
    stage = "validate";
    const payload = response.data;
    if (!isJsonObject(payload) || payload.success !== true || !Array.isArray(payload.data)) {
      throw new Error("Invalid source response");
    }

    const seen = new Set<string>();
    const unmappedFields: Record<string, number> = Object.create(null);
    const records = payload.data.map((item) => {
      if (!isJsonObject(item) || typeof item.id !== "string" || !item.id.trim()) {
        throw new Error("Source record has no document ID");
      }
      if (seen.has(item.id)) throw new Error("Duplicate source document ID");
      seen.add(item.id);
      if (item.transactions !== undefined && item.transactions !== null && !Array.isArray(item.transactions)) {
        throw new Error("Source transactions are not an array");
      }
      for (const key of Object.keys(item)) {
        if (!mappedFields.has(key)) unmappedFields[key] = (unmappedFields[key] ?? 0) + 1;
      }
      return item;
    });

    stage = "save";
    operation = "start_transaction";
    const result = await prisma.$transaction(async (tx) => {
      operation = "read_signins";
      const parents = await tx.newCustomerSignIn.findMany({
        where: { today_key: todayKey },
        select: { id: true, document_id: true, transactions: { select: { source_index: true, source_id: true } } },
      });
      const byDocument = new Map(parents.map((parent) => [parent.document_id, parent]));
      let updated = 0;
      let inserted = 0;
      let transactionsUpdated = 0;
      let invalidAmounts = 0;
      const toAmount = (value: unknown) => {
        const parsed = amount(value);
        if (parsed.invalid) invalidAmounts++;
        return parsed.value;
      };
      for (const item of records) {
        const parent = typeof item.id === "string" ? byDocument.get(item.id) : undefined;
        const sourceTransactions = Array.isArray(item.transactions) ? item.transactions : [];
        operation = "compare_transactions";
        if (parent?.transactions.some((entry) => {
          if (entry.source_index >= sourceTransactions.length) return true;
          const current = sourceTransactions[entry.source_index];
          return entry.source_id !== null && (!isJsonObject(current) || current.id !== entry.source_id);
        })) {
          throw new Error("Source transactions conflict with the stored record");
        }
        const mapped = mapCustomerSignIn(item, todayKey, serviceDate, toAmount);
        let parentId: string;
        if (parent) {
          const { today_key, document_id, service_date, ...data } = mapped;
          operation = "update_signins";
          await tx.newCustomerSignIn.update({
            where: { id: parent.id },
            data: {
              ...data,
              source_city: data.source_city ?? Prisma.DbNull,
              source_state: data.source_state ?? Prisma.DbNull,
              shared: data.shared ?? Prisma.DbNull,
              source_updated_at: data.source_updated_at ?? Prisma.DbNull,
              completed_photo_urls: data.completed_photo_urls ?? Prisma.DbNull,
              new_location_of_piercing: data.new_location_of_piercing ?? Prisma.DbNull,
              tracking_cart: data.tracking_cart ?? Prisma.DbNull,
            },
          });
          parentId = parent.id;
          updated++;
        } else {
          operation = "insert_signins";
          const created = await tx.newCustomerSignIn.create({ data: mapped, select: { id: true } });
          parentId = created.id;
          inserted++;
        }
        for (let index = 0; index < sourceTransactions.length; index++) {
          const value = sourceTransactions[index];
          const transaction = mapSignInTransaction(value, parentId, index, toAmount);
          const { customer_sign_in_id, source_index, ...transactionData } = transaction;
          const update = {
            ...transactionData,
            source_created_at: transactionData.source_created_at ?? Prisma.DbNull,
          };
          operation = "upsert_transactions";
          await tx.newCustomerSignInTransaction.upsert({
            where: { customer_sign_in_id_source_index: { customer_sign_in_id, source_index } },
            create: transaction,
            update,
          });
          transactionsUpdated++;
        }
      }
      operation = "commit_transaction";
      return { updated, inserted, transactionsUpdated, invalidAmounts, missingFromSource: parents.length - updated };
    }, { maxWait: 10000, timeout: 60000 });

    return { statusCode: 200, body: {
      success: true,
      date,
      today_key: todayKey,
      fetched: records.length,
      updated: result.updated,
      inserted: result.inserted,
      not_imported: records.length - result.updated - result.inserted,
      missing_from_source: result.missingFromSource,
      transactions_upserted: result.transactionsUpdated,
      invalid_amounts: result.invalidAmounts,
      unmapped_source_fields: unmappedFields,
    } };
  } catch (error) {
    const validationMessages = [
      "Invalid source response", "Source record has no document ID", "Duplicate source document ID",
      "Source transactions are not an array",
    ];
    const transactionConflict = error instanceof Error &&
      error.message === "Source transactions conflict with the stored record";
    const code = stage === "save" ? databaseErrorCode(error) : null;
    const sqlstate = stage === "save" ? databaseSqlState(error) : null;
    const errorTypes = [
      "PrismaClientKnownRequestError", "PrismaClientUnknownRequestError", "PrismaClientValidationError",
      "PrismaClientInitializationError", "PrismaClientRustPanicError",
    ];
    const errorType = stage === "save" && error instanceof Error && errorTypes.includes(error.name)
      ? error.name : null;
    const message = stage === "fetch" ? "Source request failed" :
      stage === "validate" ? (error instanceof Error && validationMessages.includes(error.message)
        ? error.message : "Invalid source response") :
      transactionConflict ? "Source transactions conflict with the stored record; no changes were made" :
      "Database update failed";
    console.error(`Customer sign-in refresh failed for ${todayKey} (${stage}; operation: ${operation ?? "none"}; code: ${code ?? "unavailable"}; SQLSTATE: ${sqlstate ?? "unavailable"}; type: ${errorType ?? "unavailable"}): ${message}`);
    return { statusCode: stage === "save" ? (transactionConflict ? 409 : 500) : 502, body: {
      success: false, message, failed_day: todayKey, stage, operation,
      database_error_code: code, database_sqlstate: sqlstate, database_error_type: errorType,
    } };
  }
}

export async function refreshCustomerSignInsForDate(req: Request, res: Response) {
  const date = req.body?.date;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ success: false, message: "Provide date as YYYY-MM-DD." });
  }
  const serviceDate = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(serviceDate.getTime()) || serviceDate.toISOString().slice(0, 10) !== date ||
      serviceDate.getUTCFullYear() < 1900) {
    return res.status(400).json({ success: false, message: "Provide a valid date from 1900 onward." });
  }
  const result = await refreshDay(date, serviceDate);
  return res.status(result.statusCode).json(result.body);
}

export async function refreshMonthlyCustomerSignIns(req: Request, res: Response) {
  const { year, month } = req.body ?? {};
  if (!Number.isInteger(year) || year < 1900 || year > 9999 ||
      !Number.isInteger(month) || month < 1 || month > 12) {
    return res.status(400).json({ success: false, message: "Provide integer year (1900-9999) and month (1-12)." });
  }
  const days: RefreshDay[] = [];
  const dayCount = new Date(Date.UTC(year, month, 0)).getUTCDate();
  for (let day = 1; day <= dayCount; day++) {
    if (day > 1) await new Promise<void>((resolve) => setTimeout(resolve, 2000));
    const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const result = await refreshDay(date, new Date(Date.UTC(year, month - 1, day)));
    if (!result.body.success) {
      return res.status(result.statusCode).json({ ...result.body, completed_days: days });
    }
    days.push(result.body);
  }
  return res.json({ success: true, year, month, days });
}
