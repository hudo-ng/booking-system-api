import type { Appointment, FormBookingRequest, Prisma } from "@prisma/client";
import { normalizeName, normalizePhone } from "../utils/utils";

type FormBookingMatchInput = Pick<
  FormBookingRequest,
  "email" | "phone" | "name" | "createdAt"
>;

type AppointmentMatchInput = Pick<
  Appointment,
  "id" | "email" | "phone" | "customerName" | "createdAt"
>;

export function buildFormBookingAppointmentWhere(
  bookings: FormBookingMatchInput[],
): Prisma.AppointmentWhereInput {
  if (bookings.length === 0) {
    return { id: { in: [] } };
  }

  const earliestFormDate = bookings.reduce(
    (min, booking) => (booking.createdAt < min ? booking.createdAt : min),
    bookings[0].createdAt,
  );
  const emails = bookings
    .map((booking) => booking.email?.toLowerCase().trim())
    .filter(Boolean);
  const rawPhones = bookings.map((booking) => booking.phone).filter(Boolean);
  const names = bookings.map((booking) => booking.name).filter(Boolean);
  const matchConditions: Prisma.AppointmentWhereInput[] = [];

  if (emails.length) matchConditions.push({ email: { in: emails } });
  if (rawPhones.length) matchConditions.push({ phone: { in: rawPhones } });
  if (names.length) matchConditions.push({ customerName: { in: names } });

  names.forEach((name) => {
    const cleanName = normalizeName(name);
    if (cleanName.length >= 3) {
      matchConditions.push({
        email: { contains: cleanName, mode: "insensitive" },
      });
    }
  });

  return {
    createdAt: { gte: earliestFormDate },
    OR: matchConditions,
  };
}

export function findMatchingFormAppointment<
  T extends AppointmentMatchInput,
>(booking: FormBookingMatchInput, appointments: T[]): T | undefined {
  const bookingEmail = booking.email?.toLowerCase().trim() || "";
  const bookingPhone = normalizePhone(booking.phone);
  const bookingName = normalizeName(booking.name);

  return appointments.find((appointment) => {
    if (
      !appointment.createdAt ||
      appointment.createdAt <= booking.createdAt
    ) {
      return false;
    }

    const appointmentEmail = appointment.email?.toLowerCase().trim() || "";
    const appointmentPhone = normalizePhone(appointment.phone);
    const appointmentName = normalizeName(appointment.customerName);

    return (
      (!!bookingEmail && appointmentEmail === bookingEmail) ||
      (!!bookingPhone && appointmentPhone === bookingPhone) ||
      (!!bookingName && appointmentName === bookingName) ||
      (bookingName.length >= 3 && appointmentEmail.includes(bookingName))
    );
  });
}
