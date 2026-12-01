ALTER TABLE "FormBookingRequest"
ADD COLUMN "history" JSONB NOT NULL DEFAULT '[]'::jsonb;
