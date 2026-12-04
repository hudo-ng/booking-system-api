import { PrismaClient } from "@prisma/client";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import { sendSMS } from "../utils/sms";

dayjs.extend(utc);
dayjs.extend(timezone);

const prisma = new PrismaClient();
const ZONE = "America/Chicago";
const REMINDER_LEAD_TIME_MS = 72 * 60 * 60 * 1000;
const CHECK_INTERVAL_MS = 15 * 60 * 1000;
const BATCH_SIZE = 100;

let isRunning = false;

export async function runAppointmentSmsReminders(): Promise<number> {
  if (isRunning) {
    console.warn("Skipping appointment SMS reminders; previous run is active.");
    return 0;
  }

  isRunning = true;
  let messagesSent = 0;

  try {
    const now = new Date();
    const sanAntonioHour = dayjs(now).tz(ZONE).hour();
    if (sanAntonioHour < 8 || sanAntonioHour >= 21) {
      return 0;
    }

    const reminderCutoff = new Date(now.getTime() + REMINDER_LEAD_TIME_MS);
    let cursor: { id: string } | undefined;

    while (true) {
      const appointments = await prisma.appointment.findMany({
        where: {
          status: "accepted",
          source_booking: "web",
          deletedAt: null,
          termsAcceptedAt: { not: null },
          startTime: { gt: now },
          OR: [
            { appointmentSmsConfirmationSentAt: null },
            {
              appointmentSmsReminderSentAt: null,
              startTime: { lte: reminderCutoff },
            },
          ],
        },
        orderBy: [{ startTime: "asc" }, { id: "asc" }],
        take: BATCH_SIZE,
        ...(cursor ? { cursor, skip: 1 } : {}),
        select: {
          id: true,
          phone: true,
          startTime: true,
          appointmentSmsConfirmationSentAt: true,
          appointmentSmsReminderSentAt: true,
          employee: { select: { name: true } },
        },
      });

      if (appointments.length === 0) break;

      for (const appointment of appointments) {
        if (!appointment.startTime) continue;

        const appointmentTime = dayjs(appointment.startTime)
          .tz(ZONE)
          .format("MMM D, YYYY [at] h:mm A");

        if (!appointment.appointmentSmsConfirmationSentAt) {
          const confirmationBody = `Hyper Inkers: Your appointment is confirmed with ${appointment.employee.name} on ${appointmentTime} San Antonio time. Reply STOP to opt out or HELP for help.`;
          const sent = await sendSMS(appointment.phone, confirmationBody);
          if (!sent) {
            console.error(
              `Appointment SMS confirmation failed for appointment ${appointment.id}.`,
            );
            continue;
          }

          await prisma.appointment.update({
            where: { id: appointment.id },
            data: { appointmentSmsConfirmationSentAt: new Date() },
          });
          messagesSent++;
        }

        if (
          !appointment.appointmentSmsReminderSentAt &&
          appointment.startTime <= reminderCutoff
        ) {
          const reminderBody = `Hyper Inkers: Reminder: your appointment with ${appointment.employee.name} is on ${appointmentTime} San Antonio time. Reply STOP to opt out or HELP for help.`;
          const sent = await sendSMS(appointment.phone, reminderBody);
          if (!sent) {
            console.error(
              `Appointment SMS reminder failed for appointment ${appointment.id}.`,
            );
            continue;
          }

          await prisma.appointment.update({
            where: { id: appointment.id },
            data: { appointmentSmsReminderSentAt: new Date() },
          });
          messagesSent++;
        }
      }

      cursor = { id: appointments[appointments.length - 1].id };
      if (appointments.length < BATCH_SIZE) break;
    }

    return messagesSent;
  } finally {
    isRunning = false;
  }
}

export function startAppointmentSmsReminderScheduler(): void {
  const runAndLog = () => {
    void runAppointmentSmsReminders()
      .then((count) => {
        if (count > 0) {
          console.info(`Sent ${count} appointment SMS notification(s).`);
        }
      })
      .catch((error: unknown) => {
        console.error("Appointment SMS reminder scheduler failed:", error);
      });
  };

  runAndLog();
  const timer = setInterval(runAndLog, CHECK_INTERVAL_MS);
  timer.unref();
}
