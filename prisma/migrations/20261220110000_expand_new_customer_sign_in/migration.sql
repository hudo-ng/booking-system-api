-- AlterTable
ALTER TABLE "NewCustomerSignIn" ADD COLUMN     "address_one" TEXT,
ADD COLUMN     "address_two" TEXT,
ADD COLUMN     "age" TEXT,
ADD COLUMN     "allergies" TEXT,
ADD COLUMN     "card_id" TEXT,
ADD COLUMN     "cash_id" TEXT,
ADD COLUMN     "city" TEXT,
ADD COLUMN     "comeback_service" TEXT,
ADD COLUMN     "completed_photo_urls" JSONB,
ADD COLUMN     "country_of" TEXT,
ADD COLUMN     "date_of_birth" TEXT,
ADD COLUMN     "deposit_category" TEXT,
ADD COLUMN     "deposit_has_been_used" BOOLEAN,
ADD COLUMN     "deposit_will_be_applied" BOOLEAN,
ADD COLUMN     "dob" TEXT,
ADD COLUMN     "expected_final_payment" DECIMAL(20,4),
ADD COLUMN     "flag_warning" BOOLEAN,
ADD COLUMN     "has_sent_aftercare" BOOLEAN,
ADD COLUMN     "image_pdf_page" TEXT,
ADD COLUMN     "is_promotion_selected" BOOLEAN,
ADD COLUMN     "legacy_parent_id" TEXT,
ADD COLUMN     "legacy_photo_id" TEXT,
ADD COLUMN     "license_number" TEXT,
ADD COLUMN     "listed_medicine" TEXT,
ADD COLUMN     "medical_condition" TEXT,
ADD COLUMN     "name_of_parent" TEXT,
ADD COLUMN     "new_location_of_piercing" JSONB,
ADD COLUMN     "paid_by" TEXT,
ADD COLUMN     "parent_photo_id" TEXT,
ADD COLUMN     "parent_signature" TEXT,
ADD COLUMN     "phone_number" TEXT,
ADD COLUMN     "photo_id" TEXT,
ADD COLUMN     "postal_code" TEXT,
ADD COLUMN     "price_jewelry" DECIMAL(20,4),
ADD COLUMN     "price_saline" DECIMAL(20,4),
ADD COLUMN     "price_service" DECIMAL(20,4),
ADD COLUMN     "proof_image" TEXT,
ADD COLUMN     "proof_of_signaure" TEXT,
ADD COLUMN     "quantity_of_piercing" TEXT,
ADD COLUMN     "selected_jewelry" TEXT,
ADD COLUMN     "signature" TEXT,
ADD COLUMN     "signed_date" TEXT,
ADD COLUMN     "source_created_at" TEXT,
ADD COLUMN     "source_document_id" TEXT,
ADD COLUMN     "source_today_key" TEXT,
ADD COLUMN     "source_updated_at" JSONB,
ADD COLUMN     "state" TEXT,
ADD COLUMN     "tattoo_style" TEXT,
ADD COLUMN     "tax_jewelry" DECIMAL(20,4),
ADD COLUMN     "tax_saline" DECIMAL(20,4),
ADD COLUMN     "terminal" TEXT,
ADD COLUMN     "tracking_cart" JSONB,
ADD COLUMN     "tracking_payment_id" TEXT;

-- CreateTable
CREATE TABLE "NewCustomerSignInTransaction" (
    "id" TEXT NOT NULL,
    "customer_sign_in_id" TEXT NOT NULL,
    "source_index" INTEGER NOT NULL,
    "source_id" TEXT,
    "cash" DECIMAL(20,4),
    "card" DECIMAL(20,4),
    "tip" DECIMAL(20,4),
    "tip_cash" DECIMAL(20,4),
    "total" DECIMAL(20,4),
    "paid_by" TEXT,
    "tracking_payment_id" TEXT,
    "cash_id" TEXT,
    "card_id" TEXT,
    "terminal" TEXT,
    "source_created_at" JSONB,
    "original_transaction" JSONB NOT NULL,

    CONSTRAINT "NewCustomerSignInTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NewCustomerSignInTransaction_tracking_payment_id_idx" ON "NewCustomerSignInTransaction"("tracking_payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "NewCustomerSignInTransaction_customer_sign_in_id_source_ind_key" ON "NewCustomerSignInTransaction"("customer_sign_in_id", "source_index");

-- AddForeignKey
ALTER TABLE "NewCustomerSignInTransaction" ADD CONSTRAINT "NewCustomerSignInTransaction_customer_sign_in_id_fkey" FOREIGN KEY ("customer_sign_in_id") REFERENCES "NewCustomerSignIn"("id") ON DELETE CASCADE ON UPDATE CASCADE;
