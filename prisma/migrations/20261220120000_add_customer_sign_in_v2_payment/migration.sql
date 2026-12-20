CREATE TABLE "CustomerSignInV2Payment" (
    "id" TEXT NOT NULL,
    "request_hash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "result" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerSignInV2Payment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CustomerSignInV2Payment_state_check" CHECK (
      ("status" = 'pending' AND "request_hash" IS NOT NULL AND "result" IS NULL)
      OR ("status" = 'completed' AND "request_hash" IS NOT NULL AND "result" IS NOT NULL)
      OR ("status" = 'cancelled' AND "request_hash" IS NULL AND "result" IS NULL)
    )
);

CREATE INDEX "CustomerSignInV2Payment_created_at_idx" ON "CustomerSignInV2Payment"("created_at");
