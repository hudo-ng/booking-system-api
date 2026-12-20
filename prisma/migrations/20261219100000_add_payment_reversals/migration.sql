CREATE TABLE "PaymentReversal" (
    "id" TEXT NOT NULL,
    "trackingPaymentId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentReversal_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaymentReversal_trackingPaymentId_key" ON "PaymentReversal"("trackingPaymentId");
CREATE INDEX "PaymentReversal_createdAt_id_idx" ON "PaymentReversal"("createdAt", "id");
ALTER TABLE "PaymentReversal" ADD CONSTRAINT "PaymentReversal_trackingPaymentId_fkey"
  FOREIGN KEY ("trackingPaymentId") REFERENCES "TrackingPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
