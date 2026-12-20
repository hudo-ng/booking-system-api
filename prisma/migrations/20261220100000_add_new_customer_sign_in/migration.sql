CREATE TABLE "NewCustomerSignIn" (
    "id" TEXT NOT NULL,
    "today_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "service_date" DATE NOT NULL,
    "service" TEXT,
    "status" TEXT,
    "artist" TEXT,
    "first_name" TEXT,
    "last_name" TEXT,
    "name" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "appointment_id" TEXT,
    "color" TEXT,
    "price" DECIMAL(20,4),
    "paid_money" DECIMAL(20,4),
    "deposit" DECIMAL(20,4),
    "cash" DECIMAL(20,4),
    "card" DECIMAL(20,4),
    "tip" DECIMAL(20,4),
    "tip_cash" DECIMAL(20,4),
    "tax_total" DECIMAL(20,4),
    "original_response" JSONB NOT NULL,
    "imported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mapping_version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "NewCustomerSignIn_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "NewCustomerSignIn_today_key_document_id_key" ON "NewCustomerSignIn"("today_key", "document_id");
CREATE INDEX "NewCustomerSignIn_service_date_idx" ON "NewCustomerSignIn"("service_date");
CREATE INDEX "NewCustomerSignIn_appointment_id_idx" ON "NewCustomerSignIn"("appointment_id");
