import { PrismaClient } from "@prisma/client";
import { Request, Response } from "express";
import axios from "axios";
import dayjs from "dayjs";
import puppeteer from "puppeteer";
import { imageKit } from "../utils/imagekit";
import { getPiercingPaymentBreakdown } from "../utils/piercingPaymentBreakdown";
import { loadPaystubSales } from "./paystubGeneratorV2Sales";

const prisma = new PrismaClient();

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });

const receiptAmount = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const amount = Number(value);
    return Number.isFinite(amount) ? amount : null;
  }
  return null;
};

const getReceiptActivityCounts = (
  value: unknown,
): { cash: number; card: number } => {
  const entries = Array.isArray(value)
    ? value
    : value && typeof value === "object"
      ? Object.values(value)
      : [];

  return entries.reduce(
    (counts, transaction) => {
      if (
        typeof transaction !== "object" ||
        transaction === null ||
        Array.isArray(transaction) ||
        (transaction as Record<string, unknown>).voided === true
      ) {
        return counts;
      }

      const payment = transaction as Record<string, unknown>;
      if ((receiptAmount(payment.cash) ?? 0) > 0) {
        counts.cash += 1;
      }
      if ((receiptAmount(payment.card) ?? 0) > 0) {
        counts.card += 1;
      }
      return counts;
    },
    { cash: 0, card: 0 },
  );
};

export const generateTattooPaystubV2 = async (
  req: Request,
  res: Response,
) => {
  try {
    const { user_id, start_date, end_date } = req.body;

    if (!user_id || !start_date || !end_date) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    // 1. Fetch Artist Details
    const user = await prisma.user.findUnique({
      where: { id: user_id },
    });

    if (!user) {
      return res.status(404).json({ error: "Artist not found" });
    }

    const artistName = user.name;
    const commRate = user.commission_service ?? 0.1;

    // 2. Setup Date Range
    const fromDate = dayjs(start_date);
    const toDate = dayjs(end_date);
    if (!fromDate.isValid() || !toDate.isValid() || fromDate.isAfter(toDate)) {
      return res.status(400).json({ error: "Invalid date range" });
    }

    const dailyLogs: any[] = [];
    const bookingFeeDetails: any[] = [];
    const receiptRows: Array<{
      date: string;
      name: string;
      deposit: number;
      depositCategory: string;
      total: number;
      tip: number;
      cashActivityCount: number;
      cardActivityCount: number;
    }> = [];
    const bookingFeeCandidates: {
      date: string;
      customer: string;
      volume: number;
      appointmentId: string;
    }[] = [];

    const dates: { date: dayjs.Dayjs; formattedDate: string }[] = [];
    for (
      let cursor = fromDate;
      cursor.isBefore(toDate) || cursor.isSame(toDate, "day");
      cursor = cursor.add(1, "day")
    ) {
      dates.push({
        date: cursor,
        formattedDate: cursor.format("MMDDYYYY"),
      });
    }

    const salesByDay = await loadPaystubSales(fromDate, toDate);
    for (const { date, formattedDate } of dates) {
      const items = salesByDay.get(formattedDate) ?? [];
        // Filter for this specific artist
        const artistItems = items.filter(
          (i: any) =>
            i.artist?.toLowerCase() === artistName.toLowerCase() &&
            (i.status?.toLowerCase() === "paid" ||
              i.status?.toLowerCase() === "done"),
        );

        let dayPaidMoney = 0;
        let dayDeposit = 0;
        let dayTips = 0;

        artistItems.forEach((i: any) => {
          const paid = parseFloat(i?.paid_money) || 0;
          const deposit =
            i?.deposit_has_been_used === false
              ? 0
              : parseFloat(i?.deposit) || 0;
          const tip = parseFloat(i?.tip) || 0;
          const volume = paid + deposit;
          const customerName =
            `${i?.firstName ?? ""} ${i?.lastName ?? ""}`.trim() ||
            "Unknown customer";
          const depositCategory =
            typeof i?.deposit_category === "string"
              ? i.deposit_category.trim()
              : "";
          const activityCounts = getReceiptActivityCounts(i?.transactions);

          dayPaidMoney += paid;
          dayDeposit += deposit;
          dayTips += tip;
          receiptRows.push({
            date: date.format("MMM DD, YYYY"),
            name: customerName,
            deposit,
            depositCategory,
            total: volume,
            tip,
            cashActivityCount: activityCounts.cash,
            cardActivityCount: activityCounts.card,
          });

          // Check for Booking Fee (0.5%)
          if (typeof i?.appointment_id === "string" && i.appointment_id) {
            bookingFeeCandidates.push({
              date: date.format("MMM DD, YYYY"),
              customer: customerName,
              volume,
              appointmentId: i.appointment_id,
            });
          }
        });

        const dailyComm = (dayPaidMoney + dayDeposit) * commRate;

        dailyLogs.push({
          date: date.format("MMM DD, YYYY"),
          paidMoney: dayPaidMoney,
          deposit: dayDeposit,
          commission: dailyComm,
          tips: dayTips,
          subtotal: dailyComm + dayTips,
        });
    }

    const appointmentIds = Array.from(
      new Set(bookingFeeCandidates.map((candidate) => candidate.appointmentId)),
    );
    if (appointmentIds.length > 0) {
      const bookedAppointments = await prisma.appointment.findMany({
        where: {
          id: { in: appointmentIds },
          assignedBy: {
            is: {
              position: "receptionist",
            },
          },
        },
        select: { id: true },
      });
      const bookedIds = new Set(
        bookedAppointments.map((appointment) => appointment.id),
      );
      for (const candidate of bookingFeeCandidates) {
        if (bookedIds.has(candidate.appointmentId)) {
          bookingFeeDetails.push({
            date: candidate.date,
            customer: candidate.customer,
            volume: candidate.volume,
            fee: candidate.volume * 0.005,
          });
        }
      }
    }

    // 3. Calculate Totals
    const totalVolume = dailyLogs.reduce(
      (acc, d) => acc + d.paidMoney + d.deposit,
      0,
    );
    const totalTips = dailyLogs.reduce((acc, d) => acc + d.tips, 0);
    const totalCommission = totalVolume * commRate;
    const totalBookingFees = bookingFeeDetails.reduce(
      (acc, f) => acc + f.fee,
      0,
    );
    const netPay = totalCommission + totalTips - totalBookingFees;

    const money = (value: number) => `$${value.toFixed(2)}`;
    const cashIcon =
      '<svg class="payment-icon" viewBox="0 0 24 16" role="img" aria-label="Cash"><rect x="1" y="1" width="22" height="14" rx="1.5"/><circle cx="12" cy="8" r="3"/><path d="M4 4c1 0 1.5-.5 1.5-1M20 12c-1 0-1.5.5-1.5 1"/></svg>';
    const cardIcon =
      '<svg class="payment-icon" viewBox="0 0 24 16" role="img" aria-label="Card"><rect x="1" y="1" width="22" height="14" rx="1.5"/><path d="M1 5h22M4 11h6"/></svg>';
    const receiptRowsByDate = receiptRows.reduce<
      Record<string, typeof receiptRows>
    >((groups, row) => {
      (groups[row.date] ??= []).push(row);
      return groups;
    }, {});
    const printableRows = Object.entries(receiptRowsByDate)
      .map(
        ([date, rows]) => `
          <section class="day-group">
            <div class="date">${escapeHtml(date)}</div>
            <div class="receipt-grid column-headings">
              <span>Name</span><span>Deposit</span><span>Total*</span><span>Tip</span>
            </div>
            ${rows
              .map(
                (row) => {
                  const depositLabel = row.depositCategory
                    ? `${money(row.deposit)} (${escapeHtml(row.depositCategory)})`
                    : money(row.deposit);
                  const hideSingleCardIcon =
                    row.cashActivityCount === 0 && row.cardActivityCount === 1;
                  const paymentIcons = hideSingleCardIcon
                    ? ""
                    : `${cashIcon.repeat(row.cashActivityCount)}${cardIcon.repeat(row.cardActivityCount)}`;

                  return `
                    <div class="receipt-grid entry">
                      <span class="name">${escapeHtml(row.name)}</span>
                      <span>${depositLabel}</span>
                      <span class="total-cell">
                        <span>${money(row.total)}</span>
                        <span class="payment-icons">${paymentIcons}</span>
                      </span>
                      <span>${money(row.tip)}</span>
                    </div>
                  `;
                },
              )
              .join("")}
          </section>
        `,
      )
      .join("");
    const receiptHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <style>
            @page { margin: 0; }
            * { box-sizing: border-box; }
            body { width: 80mm; margin: 0; padding: 1.5mm; color: #000; font: 11px Arial, sans-serif; }
            h1 { margin: 0 0 3px; font-size: 16px; text-align: center; }
            .subtitle { margin-bottom: 2px; text-align: center; font-size: 10px; }
            .rule { border-top: 1px dashed #000; margin: 5px 0; }
            .day-group { padding: 3px 0; border-bottom: 1px dashed #888; }
            .date { margin-bottom: 3px; font-size: 10px; font-weight: bold; }
            .receipt-grid { display: grid; grid-template-columns: 1.35fr 1.25fr 0.8fr 0.8fr; gap: 2px; align-items: start; }
            .receipt-grid > span { min-width: 0; overflow-wrap: anywhere; }
            .column-headings { padding-bottom: 2px; font-size: 8px; font-weight: bold; text-transform: uppercase; }
            .column-headings span:not(:first-child), .entry span:not(:first-child) { text-align: right; }
            .entry { padding: 2px 0; font-size: 9px; }
            .name { min-width: 0; overflow-wrap: anywhere; }
            .total-cell { display: flex; justify-content: flex-end; align-items: center; gap: 2px; flex-wrap: wrap; }
            .payment-icons { display: inline-flex; align-items: center; gap: 1px; }
            .payment-icon { width: 9px; height: 7px; fill: none; stroke: #000; stroke-width: 1.5; flex: 0 0 auto; }
            .note { margin: 4px 0; font-size: 9px; }
            .totals div { display: flex; justify-content: space-between; padding: 2px 0; }
            .total { margin-top: 3px; border-top: 1px solid #000; padding-top: 4px !important; font-size: 12px; font-weight: bold; }
          </style>
        </head>
        <body>
          <h1>HYPER INKER STUDIO</h1>
          <div class="subtitle">TATTOO ARTIST RECEIPT</div>
          <div class="subtitle">GENERATOR V2 - IMPORTED SIGN-INS</div>
          <div class="subtitle">${escapeHtml(artistName)}</div>
          <div class="subtitle">${escapeHtml(fromDate.format("MMM DD, YYYY"))} - ${escapeHtml(toDate.format("MMM DD, YYYY"))}</div>
          <div class="rule"></div>
          ${
            printableRows ||
            '<div class="subtitle">No paid appointments for this period.</div>'
          }
          <div class="note">*Total includes deposit.</div>
          <div class="rule"></div>
          <div class="totals">
            <div><span>Commission (${(commRate * 100).toFixed(1)}%)</span><span>${money(totalCommission)}</span></div>
            <div><span>Tips</span><span>${money(totalTips)}</span></div>
            ${
              totalBookingFees > 0
                ? `<div><span>Booking fee deduction</span><span>-${money(totalBookingFees)}</span></div>`
                : ""
            }
            <div class="total"><span>FINAL PAYOUT</span><span>${money(netPay)}</span></div>
          </div>
        </body>
      </html>
    `;

    const safeArtistName =
      artistName.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") ||
      user.id;
    const browser = await puppeteer.launch({
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
    let pdfBuffer: Uint8Array;
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 302, height: 100 });
      await page.setContent(receiptHtml, { waitUntil: "domcontentloaded" });
      const contentHeightPx = await page.evaluate(
        () => document.body.scrollHeight,
      );
      const receiptHeightMm = Math.ceil((contentHeightPx * 25.4) / 96 + 2);
      pdfBuffer = await page.pdf({
        width: "80mm",
        height: `${receiptHeightMm}mm`,
        printBackground: true,
        margin: { top: "0", right: "0", bottom: "0", left: "0" },
      });
    } finally {
      await browser.close();
    }

    const upload = await imageKit.upload({
      file: Buffer.from(pdfBuffer),
      fileName: `tattoo_receipt_v2_${safeArtistName}_${fromDate.format("YYYYMMDD")}_${toDate.format("YYYYMMDD")}_${Date.now()}.pdf`,
      folder: "/tattoo-artist-paystub-prints",
    });
    const savedReceipt = await prisma.tattooArtistPaystubPrint.create({
      data: {
        start_date: fromDate.toDate(),
        end_date: toDate.toDate(),
        artist: artistName,
        pdf: upload.url,
      },
    });

    // 6. Return Data for Client-Side Rendering
    return res.json({
      success: true,
      receiptPdfUrl: savedReceipt.pdf,
      receiptRows,
      artist: {
        id: user.id,
        name: artistName,
        email: user.email,
        commRate: commRate,
      },
      period: {
        start: start_date,
        end: end_date,
        formatted: `${fromDate.format("MMM DD")} - ${toDate.format("MMM DD, YYYY")}`,
      },
      stats: {
        totalVolume,
        totalTips,
        totalCommission,
        totalBookingFees,
        netPay,
        totalWorkDays: dailyLogs.filter((d) => d.paidMoney > 0 || d.deposit > 0)
          .length,
      },
      dailyLogs,
      bookingFeeDetails,
    });
  } catch (error) {
    console.error("Tattoo V2 paystub failed:", error instanceof Error ? error.message : "Unknown error");
    return res.status(500).json({ error: "Unable to generate paystub" });
  }
};

export const generatePiercingPaystubV2 = async (
  req: Request,
  res: Response,
) => {
  try {
    const { start_date, end_date, userId, artist_name } = req.body;

    if (!userId && !artist_name) {
      return res
        .status(400)
        .json({ error: "Either userId or artist_name is required" });
    }

    // 1. Fetch Employee configuration dynamically from database
    const employee = await prisma.user.findFirst({
      where: userId
        ? { id: userId }
        : { name: { equals: artist_name, mode: "insensitive" } },
    });

    if (!employee) {
      return res.status(404).json({ error: "Piercing artist not found" });
    }

    const artistName = employee.name;
    const hourlyRate = employee.wage ?? 13.5;
    const piercingCommRate = employee.commission_piercing ?? 0.1;
    const serviceCommRate = employee.commission_service ?? 0.1;
    const jewelryCommRate = employee.commission_jewelry ?? 0.2;
    const salineCommRate = employee.commission_saline ?? 0.1;
    const reviewBonusRate = employee.review_bonus_rate ?? 3.0;
    const targetPiercingServiceBonus =
      employee.kpi_piercing_service_bonus ?? 200.0;
    const targetJewelryBonus = employee.kpi_jewelry_bonus ?? 200.0;

    const fromDate = dayjs(start_date).toDate();
    const toDate = dayjs(end_date).toDate();
    const salesByDay = await loadPaystubSales(dayjs(fromDate), dayjs(toDate));

    const dailyLogs: any[] = [];
    let cursor = new Date(fromDate);

    // 2. Main Processing Loop
    while (cursor <= toDate) {
      const formatted = dayjs(cursor).format("MMDDYYYY");
      let dayServiceTotal = 0,
        dayPiercingTotal = 0,
        dayJewelry = 0,
        daySaline = 0,
        dayTips = 0,
        dayHours = 0,
        dayCash = 0,
        dayCashApp = 0,
        dayCard = 0,
        daySaleTax = 0;

      try {
        const promoRes = await axios.post(
          "https://hyperinkersform.com/api/fetching/promotion",
          { endDate: formatted },
          { timeout: 30000 },
        );
        if (
          promoRes.data?.success !== true ||
          (promoRes.data.data !== null &&
            (typeof promoRes.data.data !== "object" || Array.isArray(promoRes.data.data)))
        ) {
          throw new Error(`Invalid clock-in response for ${formatted}`);
        }
        const items = salesByDay.get(formatted) ?? [];
        const promoData = promoRes.data?.data || {};

        const artistItems = items.filter(
          (i: any) =>
            i.artist?.toLowerCase() === artistName.toLowerCase() &&
            ["paid", "done"].includes(i.status?.toLowerCase()) &&
            (i.color ?? "piercing") === "piercing",
        );

        if (artistItems.length > 0) {
          const trackingIds = artistItems
            .map((i: any) => i.tracking_payment_id)
            .filter(Boolean);
          const payments = await prisma.trackingPayment.findMany({
            where: { id: { in: trackingIds } },
            select: { createdAt: true },
          });

          const sortedPayments = payments.sort(
            (a, b) =>
              dayjs(a.createdAt).valueOf() - dayjs(b.createdAt).valueOf(),
          );

          artistItems.forEach((i: any) => {
            const fullName = `${i?.firstName} ${i?.lastName}`;
            const price = Number(i?.price) || 0;
            const payment = getPiercingPaymentBreakdown(i);

            if (fullName.includes("*")) {
              dayServiceTotal += price;
            } else {
              dayPiercingTotal += price;
            }

            dayJewelry += Number(i?.priceJewelry) || 0;
            daySaline += Number(i?.priceSaline) || 0;
            dayTips += Number(i?.tip) || 0;
            dayCash += payment.cash;
            dayCashApp += payment.cashApp;
            dayCard += payment.card;
            daySaleTax += payment.saleTax;
          });

          const clockInStr =
            promoData[artistName]?._fullTimestamp ||
            promoData[artistName]?.fullTimestamp ||
            promoData[artistName];
          const lastPayment = sortedPayments[sortedPayments.length - 1];
          const clockOutTime = lastPayment?.createdAt;

          if (typeof clockInStr === "string" && clockOutTime) {
            const diffMinutes = dayjs(clockOutTime).diff(
              dayjs(clockInStr),
              "minute",
            );
            dayHours =
              diffMinutes > 0 ? Number((diffMinutes / 60).toFixed(2)) : 0.5;
          }
        }
        await delay(300);
      } catch (err) {
        throw err;
      }

      const dLabor = dayHours * hourlyRate;
      const dComm =
        dayJewelry * jewelryCommRate +
        dayPiercingTotal * piercingCommRate +
        dayServiceTotal * serviceCommRate +
        daySaline * salineCommRate;

      dailyLogs.push({
        date: dayjs(cursor).format("MMM DD, YYYY"),
        hrs: dayHours,
        labor: dLabor,
        jewelry: dayJewelry,
        saline: daySaline,
        piercingPrice: dayPiercingTotal,
        servicePrice: dayServiceTotal,
        cash: dayCash,
        cashApp: dayCashApp,
        card: dayCard,
        saleTax: daySaleTax,
        tips: dayTips,
        commission: dComm,
        subtotal: dLabor + dComm + dayTips,
      });

      cursor.setDate(cursor.getDate() + 1);
    }

    // 3. Final Aggregations
    const totalHours = dailyLogs.reduce((acc, d) => acc + d.hrs, 0);
    const laborPay = totalHours * hourlyRate;
    const totalJ = dailyLogs.reduce((acc, d) => acc + d.jewelry, 0);
    const totalS = dailyLogs.reduce((acc, d) => acc + d.saline, 0);
    const totalPiercing = dailyLogs.reduce(
      (acc, d) => acc + d.piercingPrice,
      0,
    );
    const totalService = dailyLogs.reduce((acc, d) => acc + d.servicePrice, 0);
    const totalTips = dailyLogs.reduce((acc, d) => acc + d.tips, 0);
    const totalCash = dailyLogs.reduce((acc, d) => acc + d.cash, 0);
    const totalCashApp = dailyLogs.reduce((acc, d) => acc + d.cashApp, 0);
    const totalCard = dailyLogs.reduce((acc, d) => acc + d.card, 0);
    const totalSaleTax = Number(
      dailyLogs.reduce((acc, d) => acc + d.saleTax, 0).toFixed(2),
    );
    const totalCollected = totalCash + totalCashApp + totalCard;
    const totalSales = totalPiercing + totalService + totalJ + totalS;

    const piercingComm = totalPiercing * piercingCommRate;
    const jewelryComm = totalJ * jewelryCommRate;
    const serviceComm = totalService * serviceCommRate;
    const salineComm = totalS * salineCommRate;
    const totalCommission =
      piercingComm + jewelryComm + serviceComm + salineComm;

    // 4. Fetch 5-Star Reviews
    const baseReviewFilter = {
      comment: {
        contains: artistName,
        mode: "insensitive" as const,
      },
    };

    const totalFiveStarReviews = await prisma.review.count({
      where: {
        ...baseReviewFilter,
        createTime: { gte: fromDate, lte: toDate },
      },
    });

    // 5. KPI Peak Analysis & Bonus Calculation
    const twelveMonthsAgo = dayjs(fromDate).subtract(12, "month").toDate();
    const pastPaystubs = await prisma.paystub.findMany({
      where: {
        name: { equals: artistName, mode: "insensitive" },
        createdAt: { gte: twelveMonthsAgo },
        startDate: { lt: fromDate },
      },
    });

    const currentPiercingServiceTotal = totalPiercing + totalService;
    const maxPastPiercingService = pastPaystubs.reduce((max, stub) => {
      const stubPiercing = stub.piercing_piercing || 0;
      const stubService = stub.piercing_service || 0;
      return Math.max(max, stubPiercing + stubService);
    }, 0);

    let piercingServiceBonus = 0;
    let piercingServiceKpiPercentage = 100;
    let piercingServiceRemaining = 0;

    if (maxPastPiercingService > 0) {
      piercingServiceKpiPercentage =
        (currentPiercingServiceTotal / maxPastPiercingService) * 100;
      if (currentPiercingServiceTotal > maxPastPiercingService) {
        piercingServiceBonus = targetPiercingServiceBonus;
      } else {
        piercingServiceRemaining =
          maxPastPiercingService - currentPiercingServiceTotal;
      }
    } else {
      piercingServiceBonus =
        currentPiercingServiceTotal > 0 ? targetPiercingServiceBonus : 0;
    }

    const maxPastJewelry = pastPaystubs.reduce((max, stub) => {
      return Math.max(max, stub.piercing_jewlery || 0);
    }, 0);

    let jewelryBonus = 0;
    let jewelryKpiPercentage = 100;
    let jewelryRemaining = 0;

    if (maxPastJewelry > 0) {
      jewelryKpiPercentage = (totalJ / maxPastJewelry) * 100;
      if (totalJ > maxPastJewelry) {
        jewelryBonus = targetJewelryBonus;
      } else {
        jewelryRemaining = maxPastJewelry - totalJ;
      }
    } else {
      jewelryBonus = totalJ > 0 ? targetJewelryBonus : 0;
    }

    const reviewBonus = totalFiveStarReviews * reviewBonusRate;

    const netPay =
      laborPay +
      totalCommission +
      totalTips +
      piercingServiceBonus +
      jewelryBonus +
      reviewBonus;
    const totalWorkDays = dailyLogs.filter((d) => d.subtotal > 0).length;

    return res.json({
      success: true,
      artist: {
        id: employee.id,
        name: artistName,
        hourlyRate,
        commRates: {
          piercing: piercingCommRate * 100,
          service: serviceCommRate * 100,
          jewelry: jewelryCommRate * 100,
          saline: salineCommRate * 100,
        },
      },
      period: {
        formatted: `${dayjs(fromDate).format("MMM DD")} - ${dayjs(toDate).format("MMM DD, YYYY")}`,
      },
      stats: {
        totalHours: totalHours.toFixed(2),
        laborPay,
        totalCommission,
        breakdown: { piercingComm, jewelryComm, serviceComm, salineComm },
        totalTips,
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
        kpiMetrics: {
          piercingService: {
            current: currentPiercingServiceTotal,
            peak: maxPastPiercingService,
            kpiPercentage: piercingServiceKpiPercentage.toFixed(1) + "%",
            amountNeededToReach:
              piercingServiceRemaining > 0
                ? piercingServiceRemaining.toFixed(2)
                : "0.00",
            bonusEarned: piercingServiceBonus,
          },
          jewelry: {
            current: totalJ,
            peak: maxPastJewelry,
            kpiPercentage: jewelryKpiPercentage.toFixed(1) + "%",
            amountNeededToReach:
              jewelryRemaining > 0 ? jewelryRemaining.toFixed(2) : "0.00",
            bonusEarned: jewelryBonus,
          },
          reviews: { count: totalFiveStarReviews, amount: reviewBonus },
        },
        netPay,
        totalWorkDays,
      },
      dailyLogs: dailyLogs.filter(
        (d) =>
          d.subtotal > 0 || d.cash > 0 || d.cashApp > 0 || d.card > 0,
      ),
    });
  } catch (error) {
    console.error("Piercing V2 paystub failed:", error instanceof Error ? error.message : "Unknown error");
    return res.status(500).json({ error: "Unable to generate paystub" });
  }
};
