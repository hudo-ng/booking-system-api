BEGIN;

ALTER TABLE "NewCustomerSignIn"
ALTER COLUMN "price_service" TYPE TEXT USING "price_service"::text;

UPDATE "NewCustomerSignIn"
SET "price_service" = "original_response"->>'priceService'
WHERE jsonb_typeof("original_response"->'priceService') IN ('string', 'number');

COMMIT;
