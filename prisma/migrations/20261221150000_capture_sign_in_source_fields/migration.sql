BEGIN;

ALTER TABLE "NewCustomerSignIn"
ADD COLUMN "source_city" JSONB,
ADD COLUMN "source_state" JSONB,
ADD COLUMN "shared" JSONB;

UPDATE "NewCustomerSignIn"
SET "source_city" = "original_response"->'city',
    "source_state" = "original_response"->'state',
    "shared" = "original_response"->'shared';

COMMIT;
