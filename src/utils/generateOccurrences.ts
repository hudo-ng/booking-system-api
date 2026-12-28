import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import isSameOrAfter from "dayjs/plugin/isSameOrAfter";
import isSameOrBefore from "dayjs/plugin/isSameOrBefore";

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(isSameOrAfter);
dayjs.extend(isSameOrBefore);

interface Occurrence {
  start: Date;
  end: Date;
}

export class RecurrenceTimeError extends Error {}

export function generateOccurrences(
  series: {
    startDate: Date;
    endDate?: Date | null;
    frequency: "daily" | "weekly" | "monthly";
    interval?: number;
    count?: number | null;
    byWeekday?: number[] | null;
  },
  startTimeISO: string,
  endTimeISO: string,
  tz: string
): Occurrence[] {
  const {
    startDate,
    endDate,
    frequency,
    interval = 1,
    count,
    byWeekday,
  } = series;

  const baseStart = dayjs(startTimeISO).tz(tz);
  const baseEnd = dayjs(endTimeISO).tz(tz);
  const baseStartDay = dayjs.utc(baseStart.format("YYYY-MM-DD"));
  const endDayOffset = dayjs.utc(baseEnd.format("YYYY-MM-DD")).diff(baseStartDay, "day");

  const seriesStartDay = dayjs.utc(dayjs(startDate).tz(tz).format("YYYY-MM-DD"));
  const seriesEndDay = endDate
    ? dayjs.utc(dayjs(endDate).tz(tz).format("YYYY-MM-DD")).endOf("day")
    : null;
  const now = dayjs().tz(tz);

  const occurrenceOn = (day: dayjs.Dayjs): Occurrence => {
    const startWall = `${day.format("YYYY-MM-DD")} ${baseStart.format("HH:mm:ss")}`;
    const endWall = `${day.add(endDayOffset, "day").format("YYYY-MM-DD")} ${baseEnd.format("HH:mm:ss")}`;
    const isOriginalDay = day.isSame(baseStartDay, "day");
    const start = isOriginalDay ? baseStart : dayjs.tz(startWall, tz);
    const end = isOriginalDay ? baseEnd : dayjs.tz(endWall, tz);
    if (
      start.format("YYYY-MM-DD HH:mm:ss") !== startWall ||
      end.format("YYYY-MM-DD HH:mm:ss") !== endWall
    ) {
      throw new RecurrenceTimeError(`A recurring appointment falls in a daylight saving time gap in San Antonio (${startWall} or ${endWall}). Choose another time.`);
    }
    if (!end.isAfter(start)) {
      throw new RecurrenceTimeError(`A recurring appointment ends before it starts in San Antonio (${startWall} to ${endWall}). Choose another time.`);
    }
    return { start: start.toDate(), end: end.toDate() };
  };

  const out: Occurrence[] = [];
  let current = seriesStartDay.clone();
  let created = 0;

  while (true) {
    if (count && created >= count) break;
    if (seriesEndDay && current.isAfter(seriesEndDay)) break;

    if (frequency === "weekly") {
      const weekdays = byWeekday?.length ? byWeekday : [seriesStartDay.day()];
      for (const wd of weekdays) {
        const next = current.startOf("week").add(wd, "day");
        if (next.isBefore(seriesStartDay)) continue;
        if (seriesEndDay && next.isAfter(seriesEndDay)) continue;
        const occurrence = occurrenceOn(next);
        if (dayjs(occurrence.end).isBefore(now)) continue;

        out.push(occurrence);
        created++;
        if (count && created >= count) break;
      }
      current = current.add(interval, "week");
      continue;
    }

    if (frequency === "daily") {
      const occurrence = occurrenceOn(current);
      if (!dayjs(occurrence.end).isBefore(now)) {
        out.push(occurrence);
        created++;
      }
      current = current.add(interval, "day");
      continue;
    }

    if (frequency === "monthly") {
      const occurrence = occurrenceOn(current);
      if (!dayjs(occurrence.end).isBefore(now)) {
        out.push(occurrence);
        created++;
      }
      current = current.add(interval, "month");
      continue;
    }
    break;
  }

  console.log("✅ generateOccurrences created", out.length, "items");
  return out;
}
