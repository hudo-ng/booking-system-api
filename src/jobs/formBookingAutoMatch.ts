import { FormBookingStatus, PrismaClient } from "@prisma/client";
import {
  buildFormBookingAppointmentWhere,
  findMatchingFormAppointment,
} from "../services/formBookingMatcher";

const prisma = new PrismaClient();
const BATCH_SIZE = 500;
const ONE_HOUR_MS = 60 * 60 * 1000;

let isRunning = false;

export async function runFormBookingAutoMatch(): Promise<number> {
  if (isRunning) {
    console.warn("Skipping form booking auto-match; previous run is active.");
    return 0;
  }

  isRunning = true;
  let updatedCount = 0;

  try {
    let cursor: { id: string } | undefined;

    while (true) {
      const bookings = await prisma.formBookingRequest.findMany({
        where: {
          status: { in: [FormBookingStatus.new, FormBookingStatus.pending] },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: BATCH_SIZE,
        ...(cursor ? { cursor, skip: 1 } : {}),
      });

      if (bookings.length === 0) break;

      const appointments = await prisma.appointment.findMany({
        where: buildFormBookingAppointmentWhere(bookings),
        select: {
          id: true,
          email: true,
          phone: true,
          customerName: true,
          createdAt: true,
        },
      });

      for (const booking of bookings) {
        const appointment = findMatchingFormAppointment(booking, appointments);
        if (!appointment) continue;

        const result = await prisma.$transaction(async (transaction) => {
          const current = await transaction.formBookingRequest.findUnique({
            where: { id: booking.id },
          });
          if (
            !current ||
            (current.status !== FormBookingStatus.new &&
              current.status !== FormBookingStatus.pending)
          ) {
            return 0;
          }

          const history = Array.isArray(current.history)
            ? current.history
            : [];
          const updated = await transaction.formBookingRequest.updateMany({
            where: {
              id: booking.id,
              status: current.status,
            },
            data: {
              status: FormBookingStatus.booked,
              note: `Automatically marked booked: matched appointment ${appointment.id}.`,
              history: [
                ...history,
                {
                  from: current.status,
                  to: FormBookingStatus.booked,
                  changedAt: new Date().toISOString(),
                  changedByUserId: "system",
                  changedByName: "System",
                  note: `Automatically matched appointment ${appointment.id}.`,
                },
              ],
            },
          });
          return updated.count;
        });
        updatedCount += result;
      }

      cursor = { id: bookings[bookings.length - 1].id };
      if (bookings.length < BATCH_SIZE) break;
    }

    return updatedCount;
  } finally {
    isRunning = false;
  }
}

export function startFormBookingAutoMatchScheduler(): void {
  const runAndLog = () => {
    void runFormBookingAutoMatch()
      .then((count) => {
        if (count > 0) {
          console.info(`Auto-marked ${count} form booking request(s) as booked.`);
        }
      })
      .catch((error: unknown) => {
        console.error("Form booking auto-match failed:", error);
      });
  };

  runAndLog();
  const timer = setInterval(runAndLog, ONE_HOUR_MS);
  timer.unref();
}
