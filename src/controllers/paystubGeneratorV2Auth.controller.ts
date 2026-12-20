import { PrismaClient, User } from "@prisma/client";
import { Request, Response } from "express";
import dayjs from "dayjs";
import customParseFormat from "dayjs/plugin/customParseFormat";
import { getReceptionWeekData } from "../services/paystub.service";
import { getPiercingPaymentBreakdown } from "../utils/piercingPaymentBreakdown";
import { loadPaystubSales } from "./paystubGeneratorV2Sales";

dayjs.extend(customParseFormat);
const prisma = new PrismaClient();

const buildReceptionPaystubV2 = async (
  user: User,
  fromDate: dayjs.Dayjs,
  toDate: dayjs.Dayjs,
  today: dayjs.Dayjs,
) => {
  const userId = user.id;
  const format = (date: dayjs.Dayjs) => date.format("YYYY-MM-DD");
  const lastWeekDays: dayjs.Dayjs[] = [];
  for (
    let date = fromDate;
    !date.isAfter(toDate, "day");
    date = date.add(1, "day")
  ) {
    lastWeekDays.push(date);
  }
  const isFree15Hour = false;

  const week = await getReceptionWeekData(
    String(userId),
    format(fromDate),
    format(toDate),
  );
  if (!week?.user) return null;

  const userProfile = week.user;
  const employeeName = userProfile.name.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);

  const dbWageA = userProfile.wage || 0;
  const dbWageB = userProfile.new_wage || 0;
  const dbBonusWage = userProfile.bonus_wage || 0;
  const dbExtraWage = userProfile.extra_hour_wage || 0;

  // 1. Fetch DB records needed for calculation
  const scheduleTemplates = await prisma.workSchedule.findMany({
    where: {
      userId: String(userId),
      is_off: false,
    },
  });

  const dailyContentBonuses = await prisma.contentBonus.findMany({
    where: {
      userId: String(userId),
      date: { gte: format(fromDate), lte: format(toDate) },
    },
  });

  const bookedAppointments = await prisma.appointment.findMany({
    where: { assignedById: String(userId) },
    select: { id: true },
  });
  const bookedIds = bookedAppointments.map((a) => a.id);

  // NEW: Fetch shifts for this week to verify actual days worked
  const userWorkShifts = await prisma.workShift.findMany({
    where: {
      userId: String(userId),
      clockIn: {
        gte: fromDate.startOf("day").toDate(),
        lte: toDate.endOf("day").toDate(),
      },
    },
  });

  const apiDataCache = await loadPaystubSales(fromDate, toDate);

  let totalBookingVolume = 0;
  let qualifiedBookingCount = 0;
  const bookingCommRate = user.booking_comission ?? 0.01;
  const bookingCommPercent = bookingCommRate * 100;

  apiDataCache.forEach((items) => {
    const paidBookings = items.filter(
      (i) =>
        typeof i.appointment_id === "string" &&
        bookedIds.includes(i.appointment_id) &&
        typeof i.status === "string" &&
        (i.status?.toLowerCase() === "paid" ||
          i.status?.toLowerCase() === "done"),
    );
    qualifiedBookingCount += paidBookings.length;
    paidBookings.forEach((i) => {
      const paid = parseFloat(String(i?.paid_money ?? "")) || 0;
      const deposit =
        i?.deposit_has_been_used !== false
          ? parseFloat(String(i?.deposit ?? "")) || 0
          : 0;
      totalBookingVolume += paid + deposit;
    });
  });

  const bookingCommission = totalBookingVolume * bookingCommRate;

  // ==========================================
  // ADVANCED SPLIT & DEDUCTION HOUR MATRICES (DYNAMIC)
  // ==========================================
  const rawHrs = week.totalHours || 0;
  const totalWorkDays = week.totalWorkDays || 0;

  let expectedHours = 0;
  const activeWorkedShiftsData: Array<{
    dateStr: string;
    displayDate: string;
    template: any;
  }> = [];

  for (const calendarDay of lastWeekDays) {
    const jsDayOfWeek = calendarDay.day();
    const matchedTemplate = scheduleTemplates.find(
      (t) => t.dayOfWeek === jsDayOfWeek,
    );

    if (matchedTemplate) {
      // NEW MATCH LOGIC: Validate that employee actually clocked in/out on this specific day
      const hasAttendedDay = userWorkShifts.some((shift) =>
        dayjs(shift.clockIn).isSame(calendarDay, "day"),
      );

      // If they didn't go to work on this scheduled day, expected hours for this day = 0
      const dayExpectedHours = hasAttendedDay
        ? matchedTemplate.expected_work_hour !== undefined
          ? Number(matchedTemplate.expected_work_hour)
          : 8
        : 0;

      expectedHours += dayExpectedHours;

      if (
        dayExpectedHours > 0 &&
        !activeWorkedShiftsData.some(
          (s) => s.dateStr === calendarDay.format("YYYY-MM-DD"),
        )
      ) {
        activeWorkedShiftsData.push({
          dateStr: calendarDay.format("YYYY-MM-DD"),
          displayDate: calendarDay.format("ddd, MMM DD"),
          template: { ...matchedTemplate, computedHours: dayExpectedHours },
        });
      }
    }
  }

  // Calculations based on dynamic expected capacity hours
  const deductionPoolSize = isFree15Hour ? 15 : 0;
  const totalBillableHours = Math.max(0, rawHrs - deductionPoolSize);

  const processedExtraHours = Math.max(
    0,
    totalBillableHours - expectedHours,
  );

  const totalRegularHoursToProcess = Math.min(
    totalBillableHours,
    expectedHours,
  );

  const uiRawExtraHours = Math.max(0, rawHrs - expectedHours);

  let processedRegularHoursA = 0;
  let processedRegularHoursB = 0;
  let hoursEligibleForBonusWage = 0;
  let calculatedBonusWagePay = 0;

  let remainingRegularToAllocate = totalRegularHoursToProcess;

  // First pass: Type B prioritization strategy mapping
  for (const shift of activeWorkedShiftsData) {
    const matchedTemplate = shift.template;
    const dayExpectedHours = matchedTemplate.computedHours;

    if (
      remainingRegularToAllocate <= 0 ||
      matchedTemplate.salary_type !== "B"
    ) {
      continue;
    }

    const allocationForThisDay = Math.min(
      remainingRegularToAllocate,
      dayExpectedHours,
    );
    remainingRegularToAllocate -= allocationForThisDay;
    processedRegularHoursB += allocationForThisDay;

    if (matchedTemplate.is_bonus_hourly) {
      calculatedBonusWagePay += allocationForThisDay * dbBonusWage;
      hoursEligibleForBonusWage += allocationForThisDay;
    }
  }

  // Second pass: Allocate remaining regular hours to Type A shifts
  for (const shift of activeWorkedShiftsData) {
    const matchedTemplate = shift.template;
    const dayExpectedHours = matchedTemplate.computedHours;

    if (matchedTemplate.salary_type !== "B") {
      if (remainingRegularToAllocate <= 0) continue;

      const allocationForThisDay = Math.min(
        remainingRegularToAllocate,
        dayExpectedHours,
      );
      remainingRegularToAllocate -= allocationForThisDay;
      processedRegularHoursA += allocationForThisDay;

      if (matchedTemplate.is_bonus_hourly) {
        calculatedBonusWagePay += allocationForThisDay * dbBonusWage;
        hoursEligibleForBonusWage += allocationForThisDay;
      }
    }
  }

  if (remainingRegularToAllocate > 0) {
    processedRegularHoursA += remainingRegularToAllocate;
  }

  // UI Display helper splits
  const rawRegularHoursToProcess = Math.min(rawHrs, expectedHours);
  let uiRawRegularA = 0;
  let uiRawRegularB = 0;
  let uiRemainingToSplit = rawRegularHoursToProcess;

  for (const shift of activeWorkedShiftsData) {
    const matchedTemplate = shift.template;
    const dayExpectedHours = matchedTemplate.computedHours;

    if (uiRemainingToSplit > 0) {
      const alloc = Math.min(uiRemainingToSplit, dayExpectedHours);
      uiRemainingToSplit -= alloc;
      if (matchedTemplate.salary_type === "B") uiRawRegularB += alloc;
      else uiRawRegularA += alloc;
    }
  }
  if (uiRemainingToSplit > 0) uiRawRegularA += uiRemainingToSplit;

  const calculatedRegularPayA = processedRegularHoursA * dbWageA;
  const calculatedRegularPayB = processedRegularHoursB * dbWageB;
  const calculatedExtraPay = processedExtraHours * dbExtraWage;

  let totalContentBonusPay = 0;
  const contentBonusBreakdownHtml = activeWorkedShiftsData.map((shift) => {
    const matchingBonus = dailyContentBonuses.find(
      (b) => b.date === shift.dateStr,
    );
    const bonusAmount = matchingBonus?.content_bonus_amount || 0;
    totalContentBonusPay += bonusAmount;

    return bonusAmount > 0
      ? `
        <tr class="sub-row">
          <td>&nbsp;&nbsp;&bull; Content Bonus (${shift.displayDate})</td>
          <td>—</td>
          <td>Flat Award</td>
          <td style="text-align:right;">$${bonusAmount.toFixed(2)}</td>
        </tr>`
      : "";
  });

  const gross =
    calculatedRegularPayA +
    calculatedRegularPayB +
    calculatedBonusWagePay +
    calculatedExtraPay +
    bookingCommission +
    totalContentBonusPay;

  // ==========================================
  // HTML PRESENTATION ENGINE
  // ==========================================
  const htmlContent = `
  <html>
    <head>
      <style>
        body { font-family: 'Helvetica', Arial, sans-serif; color: #333; margin: 0; padding: 40px; background: #fff; }
        .header { display: flex; justify-content: space-between; margin-bottom: 20px; }
        .company-info h1 { margin: 0; font-size: 22px; color: #000; text-transform: uppercase; }
        .company-info p { margin: 4px 0; font-size: 12px; color: #555; }
        .stub-title { text-align: right; }
        .stub-title h1 { margin: 0; font-size: 26px; color: #888; font-weight: bold; }
        .summary-header { display: flex; justify-content: flex-end; gap: 30px; margin-top: 15px; }
        .summary-box { text-align: center; }
        .summary-box small { display: block; font-weight: bold; color: #999; font-size: 10px; margin-bottom: 2px; }
        .summary-box span { font-size: 20px; font-weight: bold; }
        .grey-bar { background: #888; color: white; padding: 10px 15px; font-size: 10px; font-weight: bold; text-transform: uppercase; display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; margin-top: 20px; }
        .info-row { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; padding: 15px; border-bottom: 1px solid #ccc; font-size: 12px; margin-bottom: 30px; }
        table { width: 100%; border-collapse: collapse; border: 1px solid #ccc; }
        th { background: #f2f2f2; color: #666; font-size: 10px; padding: 12px 10px; text-align: left; text-transform: uppercase; border-bottom: 1px solid #ccc; }
        td { padding: 15px 10px; font-size: 13px; border-bottom: 1px solid #eee; }
        .sub-row td { padding: 8px 10px 8px 20px; font-size: 12px; color: #555; background: #fafafa; border-bottom: 1px solid #f0f0f0; }
        .apprentice-text { color: #8b5cf6; font-weight: 600; font-style: italic; }
        .footer-totals { display: flex; justify-content: flex-end; padding: 20px; background: #f9f9f9; border: 1px solid #ccc; border-top: none; }
        .total-item { margin-left: 50px; text-align: center; }
        .total-item small { display: block; font-weight: bold; color: #888; font-size: 10px; margin-bottom: 4px; }
        .total-item span { font-size: 18px; font-weight: bold; }
      </style>
    </head>
    <body>
      <div class="header">
        <div class="company-info">
          <h1>HYPER INKER STUDIO</h1>
          <p>8045 Callaghan Rd, San Antonio, TX 78230</p>
          <p><strong>Date:</strong> ${dayjs(today).format("MM/DD/YYYY")}</p>
        </div>
        <div class="stub-title">
          <h1>RECEPTION PAY STATEMENT</h1>
          <div class="summary-header">
            <div class="summary-box"><small>PERIOD</small><span>${toDate.diff(fromDate, "day") + 1} ${toDate.isSame(fromDate, "day") ? "Day" : "Days"}</span></div>
            <div class="summary-box"><small>GROSS PAY</small><span>$${gross.toFixed(2)}</span></div>
          </div>
        </div>
      </div>
      <div class="grey-bar">
        <div>Employee Information</div>
        <div>Base Config</div>
        <div>Status</div>
        <div>Pay Period</div>
      </div>
      <div class="info-row">
        <div><strong>${employeeName}</strong><br />Receptionist</div>
        <div>Rates Variable (A: $${dbWageA.toFixed(2)} / B: $${dbWageB.toFixed(2)})</div>
        <div>Pay period</div>
        <div>${format(fromDate)} to ${format(toDate)}</div>
      </div>
      <table>
        <thead>
          <tr>
            <th>Pay Description</th>
            <th>Quantity</th>
            <th>Rate Mapping</th>
            <th style="text-align:right">Total</th>
          </tr>
        </thead>
        <tbody>
          ${
            uiRawRegularA > 0 || processedRegularHoursA > 0
              ? `
          <tr>
            <td><strong>Regular Hours (A)</strong> </td>
            <td>${processedRegularHoursA.toFixed(1)} hrs</td>
            <td>$${dbWageA.toFixed(2)}</td>
            <td style="text-align:right; font-weight:bold;">$${calculatedRegularPayA.toFixed(2)}</td>
          </tr>`
              : ""
          }
          ${
            uiRawRegularB > 0 || processedRegularHoursB > 0
              ? `
          <tr>
            <td><strong>Regular Hours (B)</strong></td>
            <td>${processedRegularHoursB.toFixed(1)} hrs</td>
            <td>$${dbWageB.toFixed(2)}</td>
            <td style="text-align:right; font-weight:bold;">$${calculatedRegularPayB.toFixed(2)}</td>
          </tr>`
              : ""
          }
          ${
            calculatedBonusWagePay > 0
              ? `
          <tr>
            <td><strong>Bonus</strong></td>
            <td>${hoursEligibleForBonusWage.toFixed(1)} hrs</td>
            <td>$${dbBonusWage.toFixed(2)}</td>
            <td style="text-align:right; font-weight:bold;">$${calculatedBonusWagePay.toFixed(2)}</td>
          </tr>`
              : ""
          }
          ${
            isFree15Hour && deductionPoolSize > 0
              ? `
          <tr>
            <td class="apprentice-text"><strong>Apprentice Mandatory Training Deduct</strong></td>
            <td>${deductionPoolSize.toFixed(1)} hrs</td>
            <td>$0.00</td>
            <td style="text-align:right; color:#888;">FREE</td>
          </tr>`
              : ""
          }
          ${
            uiRawExtraHours > 0 || processedExtraHours > 0
              ? `
          <tr>
            <td><strong>Extra Hour Payout</strong></td>
            <td>${processedExtraHours.toFixed(1)} hrs</td>
            <td>$${dbExtraWage.toFixed(2)}</td>
            <td style="text-align:right; font-weight:bold;">$${calculatedExtraPay.toFixed(2)}</td>
          </tr>`
              : ""
          }
          ${
            bookingCommission > 0
              ? `
          <tr>
            <td><strong>Booking Commissions (${bookingCommPercent.toFixed(2)}%)</strong></td>
            <td>$${totalBookingVolume.toFixed(2)} vol</td>
            <td>${bookingCommPercent.toFixed(2)}%</td>
            <td style="text-align:right; font-weight:bold; color:#16a34a;">$${bookingCommission.toFixed(2)}</td>
          </tr>`
              : ""
          }

          ${
            totalContentBonusPay > 0
              ? `
          <tr style="background-color: #fcfcfc;">
            <td><strong>Content Bonus Summary Breakdown</strong></td>
            <td>—</td>
            <td>Daily Split</td>
            <td style="text-align:right; font-weight:bold; color:#4F46E5;">$${totalContentBonusPay.toFixed(2)}</td>
          </tr>
          ${contentBonusBreakdownHtml.join("")}
          `
              : ""
          }

        </tbody>
      </table>
      <div class="footer-totals">
        <div class="total-item"><small>WORK DAYS</small><span>${totalWorkDays} Days</span></div>
        <div class="total-item"><small>EXPECTED HOURS</small><span>${expectedHours} hrs</span></div>
        <div class="total-item"><small>TOTAL HOURS</small><span>${rawHrs.toFixed(1)}</span></div>
        <div class="total-item" style="color:#000;"><small>Gross Pay</small><span>$${gross.toFixed(2)}</span></div>
      </div>
    </body>
  </html>`;

  return {
    week: { ...week, user: userProfile },
    gross,
    totalBookingVolume,
    htmlContent,
    stats: {
      totalWorkDays,
      totalHours: rawHrs,
      expectedHours,
      regularHoursA: processedRegularHoursA,
      regularHoursB: processedRegularHoursB,
      regularPayA: calculatedRegularPayA,
      regularPayB: calculatedRegularPayB,
      bonusHours: hoursEligibleForBonusWage,
      bonusPay: calculatedBonusWagePay,
      extraHours: processedExtraHours,
      extraPay: calculatedExtraPay,
      bookingVolume: totalBookingVolume,
      bookingCommission,
      contentBonus: totalContentBonusPay,
      gross,
    },
  };
};

export const generateReceptionPaystubPreviewV2 = async (
  req: Request,
  res: Response,
) => {
  try {
    const actorId = (req as any).user?.userId;
    if (!actorId) return res.status(401).json({ error: "Unauthorized" });

    const actor = await prisma.user.findUnique({
      where: { id: actorId },
      select: { isOwner: true },
    });
    if (!actor?.isOwner) {
      return res.status(403).json({ error: "You do not have permission" });
    }

    const { userId, start_date, end_date } = req.body ?? {};
    if (
      typeof userId !== "string" ||
      !userId.trim() ||
      typeof start_date !== "string" ||
      typeof end_date !== "string"
    ) {
      return res.status(400).json({ error: "Employee and date range are required" });
    }
    const fromDate = dayjs(start_date, "YYYY-MM-DD", true);
    const toDate = dayjs(end_date, "YYYY-MM-DD", true);
    if (!fromDate.isValid() || !toDate.isValid() || toDate.isBefore(fromDate)) {
      return res.status(400).json({ error: "Invalid date range" });
    }

    const employee = await prisma.user.findUnique({ where: { id: userId } });
    if (!employee || employee.position !== "receptionist") {
      return res.status(404).json({ error: "Receptionist not found" });
    }

    const report = await buildReceptionPaystubV2(
      employee,
      fromDate,
      toDate,
      dayjs(),
    );
    if (!report) return res.status(404).json({ error: "Receptionist not found" });

    return res.json({
      employee: { id: employee.id, name: employee.name },
      period: { start: start_date, end: end_date },
      stats: report.stats,
      htmlContent: report.htmlContent,
    });
  } catch (error) {
    console.error("Reception paystub preview failed:", error);
    return res.status(500).json({ error: "Unable to generate reception paystub" });
  }
};

export const generateYenPaystubDataV2 = async (req: Request, res: Response) => {
  try {
    const { start_date, end_date } = req.body;

    // Yen's Configuration (Defaults based on your logic)
    const artistName = "Yen";
    const isHourlyPaid = false; // Set to true if Yen is hourly
    const hourlyRate = 35.0;
    const commRate = 0.5; // 50% commission

    const fromDate = dayjs(start_date).toDate();
    const toDate = dayjs(end_date).toDate();
    const salesByDay = await loadPaystubSales(dayjs(fromDate), dayjs(toDate));

    const dailyLogs: any[] = [];
    let cursor = new Date(fromDate);

    // 1. Data Fetching & Calculation Loop
    while (cursor <= toDate) {
      const formatted = dayjs(cursor).format("MMDDYYYY");
      let dayPiercingTotal = 0,
        dayServiceTotal = 0,
        dayJewelry = 0;
      let daySaline = 0,
        dayTips = 0,
        dayHours = 0;
      let dayCash = 0,
        dayCashApp = 0,
        dayCard = 0,
        daySaleTax = 0,
        dayCashSaleTax = 0;

      try {
        const items = salesByDay.get(formatted) ?? [];

        // Filter for Yen + Status + Piercing category
        const artistItems = items.filter(
          (i: any) =>
            i.artist?.toLowerCase() === artistName.toLowerCase() &&
            ["paid", "done"].includes(i.status?.toLowerCase()) &&
            (i.color ?? "piercing") === "piercing",
        );

        if (artistItems.length > 0) {
          artistItems.forEach((i: any) => {
            const fullName = `${i?.firstName} ${i?.lastName}`;
            const price = Number(i?.price) || 0;
            const pJewelry = Number(i?.priceJewelry) || 0;
            const pSaline = Number(i?.priceSaline) || 0;
            const payment = getPiercingPaymentBreakdown(i);

            // Logic: Asterisk separates "Service" from "Piercing"
            if (fullName.includes("*")) {
              dayServiceTotal += price;
            } else {
              dayPiercingTotal += price;
            }

            dayJewelry += pJewelry;
            daySaline += pSaline;
            dayTips += Number(i?.tip) || 0;

            dayCash += payment.cash;
            dayCashApp += payment.cashApp;
            dayCard += payment.card;
            daySaleTax += payment.saleTax;
            dayCashSaleTax += payment.cashSaleTax;
          });

          // Hour Calculation based on signedDate timestamps
          const timestamps = artistItems
            .map((i: any) => dayjs(i.signedDate).valueOf())
            .filter((t: number) => !isNaN(t));

          if (timestamps.length > 1) {
            const diff = dayjs(Math.max(...timestamps)).diff(
              dayjs(Math.min(...timestamps)),
              "minute",
            );
            dayHours = Number((diff / 60).toFixed(2));
          } else if (timestamps.length === 1) {
            dayHours = 0.5;
          }
        }
      } catch (err) {
        throw err;
      }

      // Daily breakdown math
      const dLabor = isHourlyPaid ? dayHours * hourlyRate : 0;
      const dPiercingComm = isHourlyPaid ? 0 : dayPiercingTotal * commRate;
      const dServiceComm = dayServiceTotal * commRate;
      const dJewelryComm = dayJewelry * commRate;
      const dSalineComm = daySaline * commRate;

      const dayNet =
        dLabor +
        dPiercingComm +
        dServiceComm +
        dJewelryComm +
        dSalineComm +
        dayTips;

      dailyLogs.push({
        date: dayjs(cursor).format("MMM DD, YYYY"),
        hrs: dayHours,
        piercing: dayPiercingTotal,
        service: dayServiceTotal,
        jewelry: dayJewelry,
        saline: daySaline,
        tips: dayTips,
        cash: dayCash,
        cashApp: dayCashApp,
        card: dayCard,
        saleTax: daySaleTax,
        cashSaleTax: dayCashSaleTax,
        subtotal: dayNet,
      });

      cursor.setDate(cursor.getDate() + 1);
    }

    // 2. Final Aggregations
    const totalHours = dailyLogs.reduce((acc, d) => acc + d.hrs, 0);
    const totalPiercing = dailyLogs.reduce((acc, d) => acc + d.piercing, 0);
    const totalService = dailyLogs.reduce((acc, d) => acc + d.service, 0);
    const totalJ = dailyLogs.reduce((acc, d) => acc + d.jewelry, 0);
    const totalS = dailyLogs.reduce((acc, d) => acc + d.saline, 0);
    const totalTips = dailyLogs.reduce((acc, d) => acc + d.tips, 0);
    const totalCash = dailyLogs.reduce((acc, d) => acc + d.cash, 0);
    const totalCashApp = dailyLogs.reduce((acc, d) => acc + d.cashApp, 0);
    const totalCard = dailyLogs.reduce((acc, d) => acc + d.card, 0);
    const totalSaleTax = Number(
      dailyLogs.reduce((acc, d) => acc + d.saleTax, 0).toFixed(2),
    );
    const totalCashSaleTax = Number(
      dailyLogs.reduce((acc, d) => acc + d.cashSaleTax, 0).toFixed(2),
    );
    const totalSales = totalPiercing + totalService + totalJ + totalS;
    const totalCollected = totalCash + totalCashApp + totalCard;
    const laborPay = isHourlyPaid ? totalHours * hourlyRate : 0;
    const piercingComm = isHourlyPaid ? 0 : totalPiercing * commRate;
    const totalCommission =
      (totalService + totalJ + totalS) * commRate + piercingComm;
    const netPay = laborPay + totalCommission + totalTips;

    // 3. Structured JSON Response for Expo
    return res.json({
      success: true,
      artist: { name: artistName, hourlyRate, commRate, isHourlyPaid },
      period: {
        formatted: `${dayjs(start_date).format("MMM DD")} - ${dayjs(end_date).format("MMM DD, YYYY")}`,
      },
      stats: {
        totalHours: totalHours.toFixed(2),
        totalCommission,
        totalTips,
        netPay,
        totalWorkDays: dailyLogs.filter((d) => d.subtotal > 0).length,
        totalCash: totalCash,
        totalCashApp,
        totalCard,
        totalSaleTax,
        totalCashSaleTax,
        totalSales,
        paymentReconciliation: {
          cash: totalCash,
          cashApp: totalCashApp,
          card: totalCard,
          saleTax: totalSaleTax,
          collected: totalCollected,
          sales: totalSales,
          salesBreakdown: {
            piercing: totalPiercing,
            replaceBuy: totalService,
            jewelry: totalJ,
            saline: totalS,
          },
          difference: Number(
            (totalCollected - totalSaleTax - totalSales).toFixed(2),
          ),
        },
        paymentReconciliationDifference: Number(
          (totalCollected - totalSaleTax - totalSales).toFixed(2),
        ),
      },
      dailyLogs: dailyLogs.filter(
        (d) => d.subtotal > 0 || d.cash > 0 || d.cashApp > 0 || d.card > 0,
      ),
    });
  } catch (error) {
    console.error("Yen V2 paystub failed:", error instanceof Error ? error.message : "Unknown error");
    return res.status(500).json({ error: "Unable to generate paystub" });
  }
};
export const generateNicolePaystubDataV2 = async (
  req: Request,
  res: Response,
) => {
  try {
    const { start_date, end_date } = req.body;
    const artistName = "Nicole";
    // Fee Effective Dates
    const feeChangeDateMay = dayjs("2026-05-10");
    const feeChangeDateJune = dayjs("2026-06-26");

    const fromDate = dayjs(start_date).toDate();
    const toDate = dayjs(end_date).toDate();
    const salesByDay = await loadPaystubSales(dayjs(fromDate), dayjs(toDate));

    const dailyLogs: any[] = [];
    let cursor = new Date(fromDate);

    while (cursor <= toDate) {
      const currentCursorDayjs = dayjs(cursor);
      const formatted = currentCursorDayjs.format("MMDDYYYY");

      // Reset Daily Accumulators
      let jDirect = 0,
        jYen = 0,
        jZoe = 0;
      let sDirect = 0,
        sYen = 0,
        sZoe = 0;
      let piercing = 0,
        service = 0,
        grossPiercing = 0,
        grossService = 0,
        grossJewelry = 0,
        grossSaline = 0,
        tips = 0,
        studioFeeOne = 0,
        studioFeeTwo = 0;
      let totalPiercingForFee = 0;
      let dayCash = 0,
        dayCard = 0,
        dayCashApp = 0,
        dayTax = 0,
        dayCashTax = 0;

      try {
        const items = salesByDay.get(formatted) ?? [];

        const relevantItems = items.filter(
          (i: any) =>
            ["nicole", "yen", "zoe"].includes(i.artist?.toLowerCase()) &&
            ["paid", "done"].includes(i.status?.toLowerCase()) &&
            (i.color ?? "piercing") === "piercing",
        );

        relevantItems.forEach((i: any) => {
          const artist = i.artist.toLowerCase();
          const isService = `${i.firstName}${i.lastName}`.includes("*");
          const p = parseFloat(i.price) || 0;
          const pJ = parseFloat(i.priceJewelry) || 0;
          const pS = parseFloat(i.priceSaline) || 0;
          const pT = parseFloat(i.tip) || 0;
          const payment = getPiercingPaymentBreakdown(i);

          if (p > 0) totalPiercingForFee += p;

          if (artist === "nicole") {
            dayCash += payment.cash;
            dayCard += payment.card;
            dayCashApp += payment.cashApp;
            dayTax += payment.saleTax;
            dayCashTax += payment.cashSaleTax;
            if (isService) grossService += p;
            else grossPiercing += p;
            grossJewelry += pJ;
            grossSaline += pS;

            if (isService)
              service += p * 0.6; // 60% Service
            else piercing += p * 0.6; // 60% Piercing
            jDirect += pJ * 0.6; // 60% Jewelry
            sDirect += pS * 1.0; // 100% Saline
            tips += pT; // 100% Tips
          } else if (artist === "yen") {
            jYen += pJ * 0;
            sYen += pS * 0.5; // 50% Saline from Yen
          } else if (artist === "zoe") {
            jZoe += pJ * 0.3; // 30% Jewelry from Zoe
            sZoe += pS * 0.9; // 90% Saline from Zoe
          }
        });

        // Apply Studio Fees only if there was piercing activity
        if (totalPiercingForFee > 0) {
          studioFeeOne = currentCursorDayjs.isBefore(feeChangeDateJune, "day")
            ? 65.0
            : 75.0;

          if (currentCursorDayjs.isBefore(feeChangeDateMay, "day")) {
            studioFeeTwo = 0.0;
          } else if (currentCursorDayjs.isBefore(feeChangeDateJune, "day")) {
            studioFeeTwo = 50.0;
          } else {
            studioFeeTwo = 69.0;
          }
        }
      } catch (err) {
        throw err;
      }

      const daySubtotal =
        jDirect +
        jYen +
        jZoe +
        sDirect +
        sYen +
        sZoe +
        piercing +
        service +
        tips -
        (studioFeeOne + studioFeeTwo);

      dailyLogs.push({
        date: currentCursorDayjs.format("MMM DD, YYYY"),
        jDirect,
        jYen,
        jZoe,
        sDirect,
        sYen,
        sZoe,
        piercing,
        service,
        grossPiercing,
        grossService,
        grossJewelry,
        grossSaline,
        tips,
        studioFeeOne,
        studioFeeTwo,
        cash: dayCash,
        cashApp: dayCashApp,
        card: dayCard,
        saleTax: dayTax,
        cashSaleTax: dayCashTax,
        subtotal: daySubtotal,
        dailyNet: daySubtotal,
        direct: jDirect + sDirect + piercing + service,
        passive: jYen + jZoe + sYen + sZoe,
      });

      cursor.setDate(cursor.getDate() + 1);
    }

    const stats = {
      totalDirect: dailyLogs.reduce((acc, d) => acc + d.direct, 0),
      totalPassive: dailyLogs.reduce((acc, d) => acc + d.passive, 0),
      totalTips: dailyLogs.reduce((acc, d) => acc + d.tips, 0),
      totalFeesOne: dailyLogs.reduce((acc, d) => acc + d.studioFeeOne, 0),
      totalFeesTwo: dailyLogs.reduce((acc, d) => acc + d.studioFeeTwo, 0),
      totalCash: dailyLogs.reduce((acc, d) => acc + d.cash, 0),
      totalCashApp: dailyLogs.reduce((acc, d) => acc + d.cashApp, 0),
      totalCard: dailyLogs.reduce((acc, d) => acc + d.card, 0),
      totalTaxToPayback: dailyLogs.reduce((acc, d) => acc + d.saleTax, 0),
      totalSaleTax: Number(
        dailyLogs.reduce((acc, d) => acc + d.saleTax, 0).toFixed(2),
      ),
      totalCashSaleTax: Number(
        dailyLogs.reduce((acc, d) => acc + d.cashSaleTax, 0).toFixed(2),
      ),
      netPay: 0,
      totalWorkDays: dailyLogs.filter((d) => d.direct > 0).length,
      totalOpenDays: dailyLogs.filter((d) => d.studioFeeOne > 0).length,
    };

    stats.netPay =
      stats.totalDirect +
      stats.totalPassive +
      stats.totalTips -
      (stats.totalFeesOne + stats.totalFeesTwo);
    const salesBreakdown = {
      piercing: dailyLogs.reduce((sum, day) => sum + day.grossPiercing, 0),
      replaceBuy: dailyLogs.reduce((sum, day) => sum + day.grossService, 0),
      jewelry: dailyLogs.reduce((sum, day) => sum + day.grossJewelry, 0),
      saline: dailyLogs.reduce((sum, day) => sum + day.grossSaline, 0),
    };
    const totalSales = Object.values(salesBreakdown).reduce(
      (sum, value) => sum + value,
      0,
    );
    const totalSaleTax = stats.totalSaleTax;
    const totalCollected =
      stats.totalCash + stats.totalCashApp + stats.totalCard;
    const paymentReconciliation = {
      cash: stats.totalCash,
      cashApp: stats.totalCashApp,
      card: stats.totalCard,
      saleTax: totalSaleTax,
      collected: totalCollected,
      sales: totalSales,
      salesBreakdown,
      difference: Number(
        (totalCollected - totalSaleTax - totalSales).toFixed(2),
      ),
    };
    return res.json({
      success: true,
      artist: { name: artistName },
      period: {
        formatted: `${dayjs(start_date).format("MMM DD")} - ${dayjs(end_date).format("MMM DD, YYYY")}`,
      },
      stats,
      paymentReconciliation,
      dailyLogs: dailyLogs.filter(
        (d) => d.subtotal !== 0 || d.cash > 0 || d.cashApp > 0 || d.card > 0,
      ),
    });
  } catch (error) {
    console.error("Nicole V2 paystub failed:", error instanceof Error ? error.message : "Unknown error");
    return res.status(500).json({ error: "Unable to generate paystub" });
  }
};
