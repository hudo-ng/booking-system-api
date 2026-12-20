import { Prisma, PrismaClient } from "@prisma/client";
import axios from "axios";
import { Request, Response } from "express";

const prisma = new PrismaClient();
const FETCHING_URL = "https://hyperinkersform.com/api/fetching";

function isJsonValue(value: unknown): value is Prisma.InputJsonValue | null {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return (
    typeof value === "object" &&
    Object.values(value).every(isJsonValue)
  );
}

function isJsonObject(value: unknown): value is Prisma.InputJsonObject {
  return value !== null && typeof value === "object" &&
    !Array.isArray(value) && isJsonValue(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function boolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function json(value: unknown): Prisma.InputJsonValue | undefined {
  return value !== null && value !== undefined && isJsonValue(value)
    ? value
    : undefined;
}

function locationName(value: unknown): string | null {
  return text(isJsonObject(value) ? value.name : value);
}

function amount(value: unknown): { value: string | null; invalid: boolean } {
  if (value === null || value === undefined || value === "") {
    return { value: null, invalid: false };
  }
  if (typeof value !== "string" && typeof value !== "number") {
    return { value: null, invalid: true };
  }
  const parsed = String(value).trim();
  if (!/^-?\d{1,16}(?:\.\d{1,4})?$/.test(parsed)) {
    return { value: null, invalid: true };
  }
  return { value: parsed, invalid: false };
}

function additionalFields(
  item: Prisma.InputJsonObject,
  toAmount: (value: unknown) => string | null,
) {
  return {
    dob: text(item.dob),
    date_of_birth: text(item.dateOfBirth),
    age: text(item.age),
    phone_number: text(item.phoneNumber),
    address_one: text(item.addressOne),
    address_two: text(item.addressTwo),
    city: locationName(item.city),
    state: locationName(item.state),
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
    price_jewelry: toAmount(item.priceJewelry),
    price_saline: toAmount(item.priceSaline),
    price_service: toAmount(item.priceService),
    expected_final_payment: toAmount(item.expected_final_payment),
    tax_jewelry: toAmount(item.taxJewelry),
    tax_saline: toAmount(item.taxSaline),
  };
}

export async function importMonthlyCustomerSignIns(req: Request, res: Response) {
  const { year, month } = req.body ?? {};
  if (
    !Number.isInteger(year) || year < 1900 || year > 9999 ||
    !Number.isInteger(month) || month < 1 || month > 12
  ) {
    return res.status(400).json({
      message: "Provide integer year (1900-9999) and month (1-12).",
    });
  }

  const dayCount = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days: Array<{
    today_key: string;
    fetched: number;
    inserted: number;
    skipped: number;
    invalid_amounts: number;
    invalid_existing_amounts: number;
    invalid_transaction_amounts: number;
    non_array_transactions: number;
    transactions_inserted: number;
    existing_rows_enriched: number;
  }> = [];
  let todayKey = "";
  let stage: "fetch" | "validate" | "save" = "fetch";

  try {
    for (let day = 1; day <= dayCount; day++) {
      if (day > 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 2000));
      }
      todayKey = `${String(month).padStart(2, "0")}${String(day).padStart(2, "0")}${year}`;
      const serviceDate = new Date(Date.UTC(year, month - 1, day));
      stage = "fetch";
      const response = await axios.post<unknown>(
        FETCHING_URL,
        { endDate: todayKey },
        { timeout: 20000 },
      );
      stage = "validate";
      const payload = response.data;
      if (
        !isJsonObject(payload) ||
        payload.success !== true ||
        !Array.isArray(payload.data)
      ) {
        throw new Error("Invalid source response");
      }

      const seen = new Set<string>();
      let invalidAmounts = 0;
      const toAmount = (value: unknown) => {
        const result = amount(value);
        if (result.invalid) invalidAmounts++;
        return result.value;
      };
      const records: Prisma.NewCustomerSignInCreateManyInput[] = payload.data.map(
        (item: unknown) => {
          if (!isJsonObject(item) || typeof item.id !== "string" || !item.id.trim()) {
            throw new Error("Source record has no document ID");
          }
          if (seen.has(item.id)) throw new Error("Duplicate source document ID");
          seen.add(item.id);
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
            price: toAmount(item.price),
            paid_money: toAmount(item.paid_money),
            deposit: toAmount(item.deposit),
            cash: toAmount(item.cash),
            card: toAmount(item.card),
            tip: toAmount(item.tip),
            tip_cash: toAmount(item.tip_cash),
            tax_total: toAmount(item.taxTotal),
            ...additionalFields(item, toAmount),
            original_response: item,
            mapping_version: 2,
          };
        },
      );

      stage = "save";
      const result = await prisma.$transaction(async (tx) => {
            const inserted = records.length
              ? await tx.newCustomerSignIn.createMany({
                  data: records,
                  skipDuplicates: true,
                })
              : { count: 0 };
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
            for (const parent of parents) {
              if (!isJsonObject(parent.original_response)) {
                throw new Error("Stored source snapshot is invalid");
              }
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
                if (original.transactions !== null && original.transactions !== undefined) {
                  nonArrayTransactions++;
                }
                continue;
              }
              original.transactions.forEach((value, sourceIndex) => {
                const item = isJsonObject(value) ? value : {};
                transactions.push({
                  customer_sign_in_id: parent.id,
                  source_index: sourceIndex,
                  source_id: text(item.id),
                  cash: transactionAmount(item.cash),
                  card: transactionAmount(item.card),
                  tip: transactionAmount(item.tip),
                  tip_cash: transactionAmount(item.tip_cash),
                  total: transactionAmount(item.total),
                  paid_by: text(item.paid_by),
                  tracking_payment_id: text(item.tracking_payment_id),
                  cash_id: text(item.cash_id),
                  card_id: text(item.card_id),
                  terminal: text(item.terminal),
                  source_created_at: json(item.created_at),
                  original_transaction: value === null ? Prisma.JsonNull : value,
                });
              });
            }
            const insertedTransactions = transactions.length
              ? await tx.newCustomerSignInTransaction.createMany({
                  data: transactions,
                  skipDuplicates: true,
                })
              : { count: 0 };
            return {
              count: inserted.count,
              transactionsInserted: insertedTransactions.count,
              existingRowsEnriched,
              invalidExistingAmounts,
              invalidTransactionAmounts,
              nonArrayTransactions,
            };
          }, { timeout: 60000 });
      days.push({
        today_key: todayKey,
        fetched: records.length,
        inserted: result.count,
        skipped: records.length - result.count,
        invalid_amounts: invalidAmounts,
        invalid_existing_amounts: result.invalidExistingAmounts,
        invalid_transaction_amounts: result.invalidTransactionAmounts,
        non_array_transactions: result.nonArrayTransactions,
        transactions_inserted: result.transactionsInserted,
        existing_rows_enriched: result.existingRowsEnriched,
      });
    }

    return res.json({
      success: true,
      year,
      month,
      days,
      totals: days.reduce(
        (totals, day) => ({
          fetched: totals.fetched + day.fetched,
          inserted: totals.inserted + day.inserted,
          skipped: totals.skipped + day.skipped,
          invalid_amounts: totals.invalid_amounts + day.invalid_amounts,
          invalid_existing_amounts: totals.invalid_existing_amounts + day.invalid_existing_amounts,
          invalid_transaction_amounts: totals.invalid_transaction_amounts + day.invalid_transaction_amounts,
          non_array_transactions: totals.non_array_transactions + day.non_array_transactions,
          transactions_inserted: totals.transactions_inserted + day.transactions_inserted,
          existing_rows_enriched: totals.existing_rows_enriched + day.existing_rows_enriched,
        }),
        { fetched: 0, inserted: 0, skipped: 0, invalid_amounts: 0, invalid_existing_amounts: 0,
          invalid_transaction_amounts: 0, non_array_transactions: 0,
          transactions_inserted: 0, existing_rows_enriched: 0 },
      ),
    });
  } catch (error) {
    const reason = stage === "fetch" ? "Source request failed" :
      stage === "validate" ? (error instanceof Error ? error.message : "Invalid source response") :
      "Database write failed";
    console.error(`Customer sign-in import failed for ${todayKey} (${stage}): ${reason}`);
    return res.status(stage === "save" ? 500 : 502).json({
      success: false,
      message: reason,
      failed_day: todayKey,
      completed_days: days,
    });
  }
}
