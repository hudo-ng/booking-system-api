CREATE TABLE "CustomerSignInV2Completion" (
    "id" TEXT NOT NULL,
    "today_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "request_hash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "result" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerSignInV2Completion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CustomerSignInV2Completion_state_check" CHECK (
      ("status" = 'pending' AND "request_hash" IS NOT NULL AND "result" IS NULL)
      OR ("status" = 'completed' AND "request_hash" IS NOT NULL AND "result" IS NOT NULL)
      OR ("status" = 'cancelled' AND "request_hash" IS NULL AND "result" IS NULL)
    )
);

CREATE INDEX "CustomerSignInV2Completion_created_at_idx" ON "CustomerSignInV2Completion"("created_at");
