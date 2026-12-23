import { Prisma } from "@prisma/client";

export function amount(value: unknown): { value: string | null; invalid: boolean } {
  if (value === null || value === undefined || value === "") return { value: null, invalid: false };
  if (typeof value !== "string" && typeof value !== "number") return { value: null, invalid: true };
  const parsed = String(value).trim();
  if (!/^-?\d{1,16}(?:\.\d+)?$/.test(parsed)) return { value: null, invalid: true };
  const fraction = parsed.split(".")[1];
  if (!fraction || fraction.length <= 4) return { value: parsed, invalid: false };

  const rounded = new Prisma.Decimal(parsed).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP).toFixed(4);
  return /^-?\d{1,16}\.\d{4}$/.test(rounded)
    ? { value: rounded, invalid: false }
    : { value: null, invalid: true };
}
