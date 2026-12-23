BEGIN;

ALTER TABLE "NewCustomerSignInTransaction" ADD COLUMN "voided" BOOLEAN;

UPDATE "NewCustomerSignInTransaction"
SET "voided" = ("original_transaction"->>'voided')::boolean
WHERE jsonb_typeof("original_transaction"->'voided') = 'boolean';

COMMIT;
