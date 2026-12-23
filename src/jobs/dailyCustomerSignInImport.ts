import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import { importSignInsForDate } from "../controllers/newCustomerSignInDate.controller";

dayjs.extend(utc);
dayjs.extend(timezone);

const ZONE = "America/Chicago";
const CHECK_INTERVAL_MS = 60 * 1000;
const RETRY_DELAY_MS = 15 * 60 * 1000;

export function startDailyCustomerSignInImportScheduler(): void {
  if (process.env.SIGN_IN_DAILY_IMPORT_ENABLED === "false") {
    console.info("Daily customer sign-in import is disabled.");
    return;
  }

  let running = false;
  let completedDate: string | null = null;
  let attemptDate: string | null = null;
  let nextAttempt = 0;

  const runAndLog = async () => {
    const now = dayjs().tz(ZONE);
    if (now.hour() < 6 || running) return;
    const targetDate = now.subtract(1, "day").format("YYYY-MM-DD");
    if (completedDate === targetDate) return;
    if (attemptDate !== targetDate) {
      attemptDate = targetDate;
      nextAttempt = 0;
    }
    if (Date.now() < nextAttempt) return;

    running = true;
    try {
      const result = await importSignInsForDate(targetDate);
      if (!result.body.success) {
        console.error(`Daily customer sign-in import failed for ${targetDate}: ${result.body.message}`);
        nextAttempt = Date.now() + RETRY_DELAY_MS;
        return;
      }
      completedDate = targetDate;
      const body = result.body;
      console.info(
        `Daily customer sign-in import for ${targetDate}: fetched=${body.fetched}, inserted=${body.inserted}, skipped=${body.skipped}, invalid_amounts=${body.invalid_amounts}, invalid_existing_amounts=${body.invalid_existing_amounts}, invalid_transaction_amounts=${body.invalid_transaction_amounts}, non_array_transactions=${body.non_array_transactions}.`,
      );
      if (body.invalid_amounts || body.invalid_existing_amounts ||
          body.invalid_transaction_amounts || body.non_array_transactions) {
        console.warn(`Daily customer sign-in import for ${targetDate} needs data review.`);
      }
      if (body.fetched === 0) {
        console.warn(`Daily customer sign-in import for ${targetDate} returned no records; verify if unexpected.`);
      }
    } catch (error) {
      const errorType = error instanceof Error && /^[A-Za-z]{1,60}$/.test(error.name)
        ? error.name : "UnknownError";
      console.error(`Daily customer sign-in import failed unexpectedly for ${targetDate} (${errorType}); will retry.`);
      nextAttempt = Date.now() + RETRY_DELAY_MS;
    } finally {
      running = false;
    }
  };

  void runAndLog();
  const timer = setInterval(() => { void runAndLog(); }, CHECK_INTERVAL_MS);
  timer.unref();
}
