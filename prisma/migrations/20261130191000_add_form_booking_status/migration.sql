CREATE TYPE "FormBookingStatus" AS ENUM ('new', 'pending', 'booked', 'maybe', 'refused');

ALTER TABLE "FormBookingRequest"
ADD COLUMN "status" "FormBookingStatus" NOT NULL DEFAULT 'new',
ADD COLUMN "note" TEXT;

CREATE INDEX "FormBookingRequest_createdAt_id_idx"
ON "FormBookingRequest"("createdAt", "id");

CREATE INDEX "FormBookingRequest_status_createdAt_id_idx"
ON "FormBookingRequest"("status", "createdAt", "id");
