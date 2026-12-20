import { Prisma } from "@prisma/client";

export const mobileCustomerVisitSelection = {
  id: true,
  document_id: true,
  service_date: true,
  name: true,
  first_name: true,
  last_name: true,
  email: true,
  phone: true,
  phone_number: true,
  dob: true,
  date_of_birth: true,
  service: true,
  address_one: true,
  city: true,
  state: true,
  postal_code: true,
  appointment_id: true,
} satisfies Prisma.NewCustomerSignInSelect;

export type MobileCustomerVisitRow = Prisma.NewCustomerSignInGetPayload<{
  select: typeof mobileCustomerVisitSelection;
}>;
export type MobileCustomerType = "new" | "normal" | "regular" | "vip" | "risk";

export function projectMobileCustomerVisit(row: MobileCustomerVisitRow) {
  return {
    id: row.id,
    document_id: row.document_id,
    name: row.name || [row.first_name, row.last_name].filter(Boolean).join(" ") || null,
    email: row.email,
    phone: row.phone || row.phone_number,
    dob: row.dob || row.date_of_birth,
    service: row.service,
    address: row.address_one,
    city: row.city,
    state: row.state,
    zip_code: row.postal_code,
    appointment_id: row.appointment_id,
    service_date: row.service_date,
    createdAt: row.service_date,
    updatedAt: null,
    spending_amount: null,
    spending_artist: null,
    spending_services: null,
    piercing_jewlery: null,
    piercing_piercing: null,
    piercing_saline: null,
    piercing_service: null,
  };
}

export function mobileCustomerType(count: number, latest: Date, now: Date): MobileCustomerType {
  if (count >= 10) return "vip";
  if (count >= 3) return "regular";
  if (count === 2) return "normal";
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - 4);
  return latest >= cutoff ? "new" : "risk";
}
