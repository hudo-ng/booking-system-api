import { Prisma, PrismaClient } from "@prisma/client";
import {
  mobileCustomerType, mobileCustomerVisitSelection, MobileCustomerType, projectMobileCustomerVisit,
} from "./mobileCustomerVisitV2";

type ListDatabase = Pick<PrismaClient, "newCustomerSignIn">;

const VISIT_LIMIT = 100;

export class MobileCustomerListV2InputError extends Error {}

function parseDate(value: unknown): Date {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) {
    throw new MobileCustomerListV2InputError("Dates must be ISO dates or timestamps with a timezone");
  }
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const calendar = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  const parsed = new Date(value);
  if (Number.isNaN(calendar.getTime()) || Number.isNaN(parsed.getTime()) ||
      calendar.getUTCFullYear() !== year || calendar.getUTCMonth() + 1 !== month ||
      calendar.getUTCDate() !== day) {
    throw new MobileCustomerListV2InputError("Invalid date");
  }
  parsed.setUTCHours(0, 0, 0, 0);
  return parsed;
}

export function createMobileCustomerListV2Service(prisma: ListDatabase) {
  return async function list(
    query: { start_date?: unknown; end_date?: unknown } = {},
    now = new Date(),
  ) {
    const hasStart = query.start_date !== undefined;
    const hasEnd = query.end_date !== undefined;
    if (hasStart !== hasEnd) {
      throw new MobileCustomerListV2InputError("Both start_date and end_date are required");
    }

    const where: Prisma.NewCustomerSignInWhereInput = {};
    if (hasStart) {
      const start = parseDate(query.start_date);
      const end = parseDate(query.end_date);
      if (start > end) throw new MobileCustomerListV2InputError("start_date must not be after end_date");
      where.service_date = { gte: start, lte: end };
    }

    const rows = await prisma.newCustomerSignIn.findMany({
      where,
      select: mobileCustomerVisitSelection,
      orderBy: [{ service_date: "desc" }, { id: "desc" }],
      take: VISIT_LIMIT + 1,
    });

    const groups = new Map<string, ReturnType<typeof projectMobileCustomerVisit>[]>();
    for (const row of rows.slice(0, VISIT_LIMIT)) {
      const visit = projectMobileCustomerVisit(row);
      const email = visit.email?.toLowerCase().trim();
      let phone = (visit.phone || "").replace(/\D/g, "");
      if (phone.length === 11 && phone.startsWith("1")) phone = phone.slice(1);
      if (phone.length !== 10) phone = "";
      // Prefix keys so an ID or phone cannot collide with another identity kind.
      const key = email ? `email:${email}` : phone ? `phone:${phone}` : `id:${visit.id}`;
      const visits = groups.get(key) || [];
      visits.push(visit);
      groups.set(key, visits);
    }

    const customerTypeCounts: Record<MobileCustomerType, number> = {
      new: 0, normal: 0, regular: 0, vip: 0, risk: 0,
    };
    const data = Array.from(groups.values()).map((visits) => {
      const latestVisit = visits[0];
      const type = mobileCustomerType(visits.length, latestVisit.service_date, now);
      customerTypeCounts[type]++;
      return {
        id: latestVisit.id, name: latestVisit.name, email: latestVisit.email,
        phone: latestVisit.phone, dob: latestVisit.dob, service: latestVisit.service,
        visits, visitCount: visits.length, totalSpent: null,
        latestVisit, signInCustomer: latestVisit, type_of_customer: type,
      };
    });

    return {
      success: true,
      data,
      customerTypeCounts,
      array_of_form_bookings: [],
      summaryAnalytics: null,
      parity: {
        scope: "at_most_100_most_recent_matching_visits_not_complete_customer_history",
        truncated: rows.length > VISIT_LIMIT,
        visitDate: "createdAt_is_service_date_only_not_legacy_createdAt",
        dateFilter: "inclusive_UTC_service_dates_not_legacy_createdAt",
        spending: "unavailable_not_inferred_from_v2_payment_fields",
        visitFields: "legacy_updatedAt_and_spending_fields_unavailable",
        identity: "normalized_email_then_10_digit_phone_then_visit_id",
        customerType: "based_on_returned_visits_and_service_date_not_complete_history",
        formBookings: "not_included",
        analytics: "unavailable",
      },
    };
  };
}
