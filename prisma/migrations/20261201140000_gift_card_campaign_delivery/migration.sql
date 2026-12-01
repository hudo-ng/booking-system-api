ALTER TABLE "GiftCard"
ADD COLUMN "discountAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN "cardDesign" TEXT NOT NULL DEFAULT 'CREAM_ASANOHA',
ADD COLUMN "buyerMarketingSmsConsent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "buyerTransactionalSmsConsent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "termsAcceptedAt" TIMESTAMP(3),
ADD COLUMN "recipientSmsPermissionConfirmed" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "recipientPhone" DROP NOT NULL;

CREATE TABLE "SmsSubscription" (
    "phone" TEXT NOT NULL,
    "marketingOptInAt" TIMESTAMP(3),
    "transactionalOptInAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SmsSubscription_pkey" PRIMARY KEY ("phone")
);
