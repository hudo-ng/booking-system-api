import { Prisma, PrismaClient } from "@prisma/client";
import {
  mobileCustomerType, mobileCustomerVisitSelection, projectMobileCustomerVisit,
} from "./mobileCustomerVisitV2";

type SearchDatabase = Pick<PrismaClient, "newCustomerSignIn">;

export class MobileCustomerSearchInputError extends Error {}

function nameFilter(query: string): Prisma.NewCustomerSignInWhereInput {
  const contains = { contains: query, mode: "insensitive" as const };
  const alternatives: Prisma.NewCustomerSignInWhereInput[] = [
    { name: contains }, { first_name: contains }, { last_name: contains },
  ];
  // Match a substring spanning the first/last-name boundary without scanning rows.
  for (let i = 0; i < query.length; i++) {
    if (query[i] !== " ") continue;
    const first = query.slice(0, i);
    const last = query.slice(i + 1);
    if (first && last) alternatives.push({
      AND: [
        { first_name: { endsWith: first, mode: "insensitive" } },
        { last_name: { startsWith: last, mode: "insensitive" } },
      ],
    });
  }
  return { OR: alternatives };
}

export function createMobileCustomerSearchV2Service(prisma: SearchDatabase) {
  return async function search(query: unknown, searchType: unknown, now = new Date()) {
    if (typeof query !== "string" || !query.trim() || query.length > 200 ||
        /[%_\\]/.test(query)) {
      throw new MobileCustomerSearchInputError("Search query is required and must be a literal of at most 200 characters");
    }
    let cleaned = query.toLowerCase().trim().replace(/[\+\(\)\-\s]/g, "");
    if (searchType === "phone" && cleaned.startsWith("1") && cleaned.length === 11) {
      cleaned = cleaned.slice(1);
    }
    if (!cleaned) throw new MobileCustomerSearchInputError("Search query is required");

    const email = { email: { contains: cleaned, mode: "insensitive" as const } };
    const phone = { phone: { contains: cleaned, mode: "insensitive" as const } };
    const alternatePhone = { phone_number: { contains: cleaned, mode: "insensitive" as const } };
    let where: Prisma.NewCustomerSignInWhereInput;
    if (searchType === "email") where = email;
    else if (searchType === "phone") where = { OR: [phone, alternatePhone] };
    else if (searchType === "name") where = nameFilter(query.trim());
    else where = { OR: [email, phone, alternatePhone, nameFilter(cleaned)] };

    const rows = await prisma.newCustomerSignIn.findMany({
      where, select: mobileCustomerVisitSelection, orderBy: [{ service_date: "desc" }, { id: "desc" }], take: 100,
    });
    const groups = new Map<string, ReturnType<typeof projectMobileCustomerVisit>[]>();
    for (const row of rows) {
      const visit = projectMobileCustomerVisit(row);
      let digits = (visit.phone || "").replace(/\D/g, "");
      if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
      const key = digits || visit.email?.toLowerCase().trim() || visit.id;
      const visits = groups.get(key) || [];
      visits.push(visit);
      groups.set(key, visits);
    }
    const data = Array.from(groups.values()).map((visits) => {
      const latestVisit = visits[0];
      return {
        id: latestVisit.id, name: latestVisit.name, email: latestVisit.email,
        phone: latestVisit.phone, dob: latestVisit.dob, service: latestVisit.service,
        visits, visitCount: visits.length, totalSpent: null, latestVisit,
        signInCustomer: latestVisit,
        type_of_customer: mobileCustomerType(visits.length, latestVisit.createdAt, now),
      };
    });
    return {
      success: true,
      data,
      parity: {
        visitDate: "service_date_only_not_legacy_createdAt",
        spending: "unavailable",
        customerType: "based_on_matched_visits_and_service_date",
        scope: "up_to_100_matching_imported_visits_not_complete_history",
        visitFields: "legacy_spending_and_update_fields_unavailable",
        nameSearch: "searches_name_and_split_name_fields",
        phoneSearch: "matches_cleaned_query_against_stored_phone_text",
      },
    };
  };
}
