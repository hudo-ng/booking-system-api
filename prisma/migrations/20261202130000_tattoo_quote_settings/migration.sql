CREATE TABLE IF NOT EXISTS "TattooQuoteSettings" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "styles" JSONB NOT NULL,
    "levels" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "placements" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "surchargeBands" JSONB NOT NULL DEFAULT '[{"id":"small","minSize":1,"maxSize":3.5,"amount":30},{"id":"medium","minSize":3.5,"maxSize":6.5,"amount":50},{"id":"large","minSize":6.5,"maxSize":null,"amount":100}]'::jsonb,
    "instructions" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TattooQuoteSettings_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "TattooQuoteSettings"
    ADD COLUMN IF NOT EXISTS "levels" JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS "placements" JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS "surchargeBands" JSONB NOT NULL DEFAULT '[{"id":"small","minSize":1,"maxSize":3.5,"amount":30},{"id":"medium","minSize":3.5,"maxSize":6.5,"amount":50},{"id":"large","minSize":6.5,"maxSize":null,"amount":100}]'::jsonb;
