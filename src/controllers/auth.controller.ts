import { PrismaClient, User } from "@prisma/client";
import { Request, Response } from "express";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { config } from "../config";
import slugify from "slugify";
import { customAlphabet } from "nanoid";
import axios from "axios";
import { sendSMS } from "../utils/sms";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import isBetween from "dayjs/plugin/isBetween";
import { normalizeSignedDate } from "../utils/time";
import Mailgun from "mailgun.js";
import puppeteer from "puppeteer";
import { getReceptionWeekData } from "../services/paystub.service";
import minMax from "dayjs/plugin/minMax";
import { imageKit } from "../utils/imagekit";
import customParseFormat from "dayjs/plugin/customParseFormat";
import { getPiercingPaymentBreakdown } from "../utils/piercingPaymentBreakdown";

const ST_TIMEZONE = "America/Chicago";
// This line is crucial for both JS logic and TS types
dayjs.extend(minMax);
dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(isBetween);
// Extend dayjs to handle custom formats like MMDDYYYY
dayjs.extend(customParseFormat);
const prisma = new PrismaClient();

export const register = async (req: Request, res: Response) => {
  const { email, password, name, role, colour, start_price } = req.body;
  const hashed = await bcrypt.hash(password, 10);
  const nano = customAlphabet("abcdefghijklmnopqrstuvwxyz0123456789", 5);
  const base = slugify(name || "user", { lower: true, strict: true }) || "user";
  const slug = `${base}-${nano()}`;
  const user = await prisma.user.create({
    data: {
      email,
      password: hashed,
      name,
      role,
      colour,
      start_price,
      isAdmin: false,
      phone_number: "6471234567",
      slug,
      isOwner: false,
      show_on_calendar_booking: false,
    },
  });
  res.status(201).json({ id: user.id, email: user.email, role: user.role });
};

export const login = async (req: Request, res: Response) => {
  const { email, password, deviceId } = req.body as {
    email: string;
    password: string;
    deviceId?: string;
  };
  const user = await prisma.user.findUnique({ where: { email } });

  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).json({ message: "Invalid credentials" });
  }

  const isEmployee = (user.role as any) === "employee";
  if (isEmployee && deviceId && !user.currentDeviceId) {
    await prisma.user.update({
      where: { id: user.id },
      data: { currentDeviceId: deviceId },
    });
  }

  if (
    isEmployee &&
    deviceId &&
    user.currentDeviceId &&
    user.currentDeviceId !== deviceId
  ) {
    return res.status(423).json({
      error: "DEVICE_LOCKED",
      message: "This device is not authorized.",
    });
  }

  const token = jwt.sign(
    {
      userId: user.id,
      role: user.role,
      isAdmin: user.isAdmin,
      name: user.name,
      isOwner: user.isOwner,
      is_reception: user.is_reception,
      deviceId: deviceId ?? null,
      slug: user.slug,
    },
    config.jwtSecret,
    { expiresIn: "1y" },
  );

  const safeUser = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    slug: user.slug,
  };

  res.json({ token: token, ...safeUser });
};

export const logInByIdToken = async (req: Request, res: Response) => {
  try {
    const { idToken, deviceId } = req.body as {
      idToken: string;
      deviceId?: string;
    };
    console.log("Received idToken:", idToken);
    if (!idToken) {
      return res.status(400).json({ message: "idToken is required" });
    }

    // 1️⃣ Verify the incoming token (the token should be signed with your server's secret)
    let decoded: any;
    try {
      decoded = jwt.verify(idToken, config.jwtSecret);
    } catch (err) {
      return res.status(401).json({ message: "Invalid or expired token" });
    }

    // 2️⃣ Check if user exists in database
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
    });

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const isEmployee = (user.role as any) === "employee";
    if (user.role === "employee") {
      if (deviceId && !user.currentDeviceId) {
        await prisma.user.update({
          where: { id: user.id },
          data: { currentDeviceId: deviceId },
        });
      }
      if (
        deviceId &&
        user.currentDeviceId &&
        user.currentDeviceId !== deviceId
      ) {
        return res.status(423).json({
          error: "DEVICE_LOCKED",
          message: "This device is not authorized.",
        });
      }
    }

    // 3️⃣ Generate a new access token for continued use
    const token = jwt.sign(
      {
        userId: user.id,
        role: user.role,
        isAdmin: user.isAdmin,
        name: user.name,
        isOwner: user.isOwner,
        is_reception: user.is_reception,
        deviceId: deviceId ?? null,
        slug: user.slug,
      },
      config.jwtSecret,
      { expiresIn: "1y" },
    );

    const safeUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      slug: user.slug,
    };

    return res.json({ token, ...safeUser });
  } catch (error) {
    console.error("logInByIdToken error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

const validateBatchPaymentRequest = (req: Request): string | null => {
  const { artist, Cash, Card, item_service, extra_data } = req.body;
  const payments = extra_data?.payments;

  if (typeof artist !== "string" || !artist || item_service !== "piercing") {
    return "Artist and piercing service are required";
  }
  if (!Array.isArray(payments) || payments.length === 0) {
    return "At least one customer payment is required";
  }
  if (
    typeof Cash !== "number" ||
    !Number.isFinite(Cash) ||
    Cash < 0 ||
    typeof Card !== "number" ||
    !Number.isFinite(Card) ||
    Card < 0 ||
    Cash + Card <= 0
  ) {
    return "Cash and card amounts must be valid non-negative numbers";
  }
  if (typeof extra_data?.paid_by !== "string" || !extra_data.paid_by) {
    return "Payment method is required";
  }

  let allocatedTotal = 0;
  let allocatedCash = 0;
  let allocatedCard = 0;
  const paymentIds = new Set<string>();
  const documentIds = new Set<string>();
  for (const payment of payments) {
    if (
      !payment ||
      typeof payment.id !== "string" ||
      !payment.id ||
      typeof payment.documentId !== "string" ||
      !payment.documentId ||
      typeof payment.collectionId !== "string" ||
      !payment.collectionId ||
      typeof payment.amount !== "number" ||
      !Number.isFinite(payment.amount) ||
      payment.amount <= 0 ||
      typeof payment.cash !== "number" ||
      !Number.isFinite(payment.cash) ||
      payment.cash < 0 ||
      typeof payment.card !== "number" ||
      !Number.isFinite(payment.card) ||
      payment.card < 0 ||
      Math.abs(payment.amount - payment.cash - payment.card) > 0.01
    ) {
      return "Each customer must have valid identifiers and an allocated payment";
    }
    if (paymentIds.has(payment.id) || documentIds.has(payment.documentId)) {
      return "A customer cannot be included more than once";
    }
    paymentIds.add(payment.id);
    documentIds.add(payment.documentId);

    allocatedTotal += payment.amount;
    allocatedCash += payment.cash;
    allocatedCard += payment.card;
  }

  if (
    Math.abs(allocatedTotal - Cash - Card) > 0.01 ||
    Math.abs(allocatedCash - Cash) > 0.01 ||
    Math.abs(allocatedCard - Card) > 0.01
  ) {
    return "Customer allocations must match the total cash and card amounts";
  }

  return null;
};

export const createPaymentRequest = async (req: Request, res: Response) => {
  let giftCardWasRedeemed = false;
  try {
    const { artist, Cash, Card, item_service, is_cashapp, extra_data } =
      req.body;

    let isCashApp = is_cashapp ?? false;
    if (!artist) {
      return res
        .status(400)
        .json({ success: false, error: "Amount and artist are required" });
    }

    const giftCardAmount = Number(extra_data?.gift_card_amount ?? 0);
    const giftCardCode =
      typeof extra_data?.gift_card_code === "string"
        ? extra_data.gift_card_code.trim().toUpperCase()
        : "";
    let giftCardForPayment: {
      id: string;
      code: string;
      balance: number;
      status: string;
      paymentMethod: string;
    } | null = null;
    const totalAmount = Number(
      extra_data?.total_amount ?? extra_data?.price ?? NaN,
    );
    if (giftCardAmount < 0 || !Number.isFinite(giftCardAmount)) {
      return res.status(400).json({
        success: false,
        error: "Gift card amount must be a valid positive amount",
      });
    }
    if (giftCardAmount > 0) {
      const cashAmount = Number(Cash ?? 0);
      const cardAmount = Number(Card ?? 0);
      if (
        !/^[A-Z0-9]{10}$/.test(giftCardCode) ||
        !Number.isFinite(totalAmount) ||
        totalAmount <= 0 ||
        giftCardAmount > totalAmount ||
        !Number.isFinite(cashAmount) ||
        !Number.isFinite(cardAmount) ||
        cashAmount < 0 ||
        cardAmount < 0
      ) {
        return res.status(400).json({
          success: false,
          error: "Gift card and payment amounts are invalid",
        });
      }
      if (
        Math.abs(cashAmount + cardAmount + giftCardAmount - totalAmount) > 0.01
      ) {
        return res.status(400).json({
          success: false,
          error: "Payment tender amounts must match the total due",
        });
      }

      giftCardForPayment = await prisma.giftCard.findUnique({
        where: { code: giftCardCode },
        select: {
          id: true,
          code: true,
          balance: true,
          status: true,
          paymentMethod: true,
        },
      });
      if (
        !giftCardForPayment ||
        giftCardForPayment.status !== "ACTIVE" ||
        giftCardForPayment.balance < giftCardAmount
      ) {
        return res.status(400).json({
          success: false,
          error: "Gift card is unavailable or has insufficient balance",
        });
      }
      if (
        giftCardForPayment.paymentMethod.trim().toLowerCase() ===
          "toy donation" &&
        (String(item_service).toLowerCase() !== "tattoo" ||
          Number(extra_data?.service_price ?? totalAmount) < 200)
      ) {
        return res.status(400).json({
          success: false,
          error:
            "Toy Donation gift cards can only be redeemed toward a tattoo valued at $200 or more instore.",
        });
      }
    } else if (giftCardCode) {
      return res.status(400).json({
        success: false,
        error: "A positive gift card amount is required",
      });
    }

    // --- Generate ReferenceId (day starts at 06:00) ---

    const startOfTodayUTC = dayjs()
      .tz("America/Chicago")
      .startOf("day")

      .toDate();

    const endOfTodayUTC = dayjs()
      .tz("America/Chicago")
      .endOf("day")

      .toDate();

    const lastPaymentToday = await prisma.trackingPayment.findFirst({
      where: {
        createdAt: {
          gte: startOfTodayUTC,
          lte: endOfTodayUTC,
        },

        device_number: "terminal_1",
      },
      orderBy: {
        createdAt: "desc",
      },
    });
    console.log(
      "lastPaymentToday?.referenceId:",
      lastPaymentToday?.referenceId,
    );
    console.log("lastPaymentToday?.id:", lastPaymentToday?.id);
    const nextReferenceId = lastPaymentToday
      ? (parseInt(lastPaymentToday.referenceId, 10) + 1)
          .toString()
          .padStart(3, "0")
      : "001";

    if (isNaN(Card) && isNaN(Cash)) {
      return res.status(400).json({
        success: false,
        error: "Amount must be a valid number",
      });
    }
    let cashRecord = null;
    let cardRecord = null;
    let giftCardRecord = null;
    let giftCardRedemption = null;
    let dejavoo = null;
    // --- CASH PAYMENT ---
    if (typeof Cash === "number" && Cash > 0) {
      cashRecord = await prisma.trackingPayment.create({
        data: {
          referenceId: nextReferenceId,
          paymentType: isCashApp ? "CashApp" : "Cash",
          transactionType: isCashApp ? "CashAppPayment" : "CashPayment",
          amount: Cash,
          artist,
          payment_method: extra_data?.paid_by ?? "Cash",
          item_service: item_service ? item_service : "Undefined",
          service_price:
            extra_data?.service_price &&
            typeof extra_data?.service_price === "number"
              ? extra_data?.service_price
              : 0,
          jewelry_price:
            extra_data?.jewelry_price &&
            typeof extra_data?.jewelry_price === "number"
              ? extra_data?.jewelry_price
              : 0,
          saline_price:
            extra_data?.saline_price &&
            typeof extra_data?.saline_price === "number"
              ? extra_data?.saline_price
              : 0,
          document_id: extra_data?.documentId ?? "",
          customer_name: extra_data?.customer_name ?? "",
          customer_phone: extra_data?.customer_phone ?? "",
        },
      });
    }
    if (typeof Card === "number" && Card > 0) {
      // --- CARD PAYMENT ---
      const Tpn = process.env.DEJAVOO_TPN!;
      const Authkey = process.env.DEJAVOO_AUTH_KEY!;
      const RegisterId = process.env.DEJAVOO_REGISTER_ID!;
      const MerchantNumber = process.env.DEJAVOO_MERCHANT_NUMBER!;

      if (!Tpn || !Authkey || !RegisterId) {
        return res
          .status(500)
          .json({ success: false, error: "Missing terminal credentials" });
      }

      const payload = {
        Amount: Card,
        PaymentType: "Credit",
        ReferenceId: nextReferenceId,
        Tpn,
        RegisterId,
        Authkey,
        MerchantNumber,
        PrintReceipt: "No",
        GetReceipt: "No",
        CaptureSignature: true,
        CallbackInfo: { Url: "" },
        GetExtendedData: true,
        IsReadyForIS: true,
        CustomFields: { document_id: "hello", id: "10" },
        SPInProxyTimeout: 240,
      };

      const response = await axios.post(
        "https://spinpos.net/v2/Payment/Sale",
        payload,
        { headers: { "Content-Type": "application/json" }, timeout: 240000 },
      );

      dejavoo = response.data;
      if (dejavoo?.GeneralResponse?.StatusCode! != "0000") {
        console.log("Dejavoo Response:", dejavoo);
      }
      // ** Retry once if request format error **
      if (
        dejavoo?.GeneralResponse?.StatusCode === "1999" &&
        dejavoo?.GeneralResponse?.DetailedMessage === "Request format error"
      ) {
        console.log("Dejavoo format error → polling StatusList…");

        const lastCardPaymentToday = await prisma.trackingPayment.findFirst({
          where: {
            createdAt: {
              gte: startOfTodayUTC,
              lte: endOfTodayUTC,
            },
            statusCode: "0000",
            device_number: "terminal_1",
          },
          orderBy: { createdAt: "desc" },
        });

        const transactionIndex =
          Number(lastCardPaymentToday?.transactionNumber || 0) + 1;

        for (let attempt = 1; attempt <= 20; attempt++) {
          console.log(
            `StatusList attempt for transactionIndex ${transactionIndex} at attemp number ${attempt}/10`,
          );

          const statusPayload = {
            PaymentType: "Credit",
            Tpn,
            Authkey,
            RegisterId,
            MerchantNumber,
            TransactionFromIndex: transactionIndex,
            TransactionToIndex: transactionIndex,
          };

          try {
            const statusRes = await axios.post(
              "https://spinpos.net/v2/Payment/StatusList",
              statusPayload,
              { timeout: 240000 },
            );

            const match = statusRes.data?.Transactions?.find(
              (t: any) => t?.ReferenceId === nextReferenceId,
            );

            if (match?.GeneralResponse?.StatusCode === "0000") {
              console.log("Dejavoo recovered transaction: !", match);
              dejavoo = match;
              break;
            }
          } catch (err) {
            console.error("StatusList error:", err);
          }

          // Wait 500ms before next poll
          await sleep(500);
        }
      }

      // --- Insert into DB ---
      cardRecord = await prisma.trackingPayment.create({
        data: {
          referenceId: nextReferenceId,
          paymentType: "Credit",
          transactionType: dejavoo?.TransactionType ?? "CardPayment",
          invoiceNumber: dejavoo?.InvoiceNumber,
          batchNumber: dejavoo?.BatchNumber,
          transactionNumber: dejavoo?.TransactionNumber,
          authCode: dejavoo?.AuthCode,
          voided: dejavoo?.Voided ?? false,
          pnReferenceId: dejavoo?.PNReferenceId,

          totalAmount: dejavoo?.Amounts?.TotalAmount,
          amount: dejavoo?.Amounts?.Amount,
          tipAmount: dejavoo?.Amounts?.TipAmount,
          feeAmount: dejavoo?.Amounts?.FeeAmount,
          taxAmount: dejavoo?.Amounts?.TaxAmount,

          cardType: dejavoo?.CardData?.CardType,
          entryType: dejavoo?.CardData?.EntryType,
          last4: dejavoo?.CardData?.Last4,
          first4: dejavoo?.CardData?.First4,
          BIN: dejavoo?.CardData?.BIN,
          name: dejavoo?.CardData?.Name,

          emvApplicationName: dejavoo?.EMVData?.ApplicationName,
          emvAID: dejavoo?.EMVData?.AID,
          emvTVR: dejavoo?.EMVData?.TVR,
          emvTSI: dejavoo?.EMVData?.TSI,
          emvIAD: dejavoo?.EMVData?.IAD,
          emvARC: dejavoo?.EMVData?.ARC,

          hostResponseCode: dejavoo?.GeneralResponse?.HostResponseCode,
          hostResponseMessage: dejavoo?.GeneralResponse?.HostResponseMessage,
          resultCode: dejavoo?.GeneralResponse?.ResultCode,
          statusCode: dejavoo?.GeneralResponse?.StatusCode,
          message: dejavoo?.GeneralResponse?.Message,
          detailedMessage: dejavoo?.GeneralResponse?.DetailedMessage,
          artist,
          payment_method: extra_data?.paid_by ?? "Card",
          item_service: item_service ? item_service : "Undefined",
          service_price:
            extra_data?.service_price &&
            typeof extra_data?.service_price === "number"
              ? extra_data?.service_price
              : 0,
          jewelry_price:
            extra_data?.jewelry_price &&
            typeof extra_data?.jewelry_price === "number"
              ? extra_data?.jewelry_price
              : 0,
          saline_price:
            extra_data?.saline_price &&
            typeof extra_data?.saline_price === "number"
              ? extra_data?.saline_price
              : 0,
          document_id: extra_data?.documentId ?? "",
          customer_name: extra_data?.customer_name ?? "",
          customer_phone: extra_data?.customer_phone ?? "",
        },
      });
    }
    if (
      giftCardAmount > 0 &&
      typeof Card === "number" &&
      Card > 0 &&
      !dejavoo?.GeneralResponse?.Message?.toLowerCase().includes("approved")
    ) {
      return res.status(400).json({
        success: false,
        partial: Boolean(cashRecord?.id),
        error: cashRecord?.id
          ? "Cash was recorded, but the card payment failed and the gift card was not redeemed. Verify the cash payment before retrying."
          : "Card payment failed; gift card was not redeemed.",
        dejavoo,
        cashRecord,
        cardRecord,
        referenceId: nextReferenceId,
      });
    }

    if (giftCardAmount > 0 && giftCardForPayment) {
      try {
        const redemptionResult = await prisma.$transaction(async (tx) => {
          const currentGiftCard = await tx.giftCard.findUnique({
            where: { id: giftCardForPayment!.id },
          });
          if (
            !currentGiftCard ||
            currentGiftCard.status !== "ACTIVE" ||
            currentGiftCard.balance < giftCardAmount
          ) {
            throw new Error(
              "Gift card is unavailable or has insufficient balance",
            );
          }

          const updatedCount = await tx.giftCard.updateMany({
            where: {
              id: currentGiftCard.id,
              status: "ACTIVE",
              balance: { gte: giftCardAmount },
            },
            data: { balance: { decrement: giftCardAmount } },
          });
          if (updatedCount.count !== 1) {
            throw new Error(
              "Gift card balance changed. Validate it and try again.",
            );
          }

          let updatedGiftCard = await tx.giftCard.findUniqueOrThrow({
            where: { id: currentGiftCard.id },
          });
          if (updatedGiftCard.balance < 0.01) {
            updatedGiftCard = await tx.giftCard.update({
              where: { id: currentGiftCard.id },
              data: { balance: 0, status: "REDEEMED" },
            });
          }

          const redemption = await tx.giftCardRedemption.create({
            data: {
              giftCardId: currentGiftCard.id,
              amount: giftCardAmount,
              balanceAfter: updatedGiftCard.balance,
              appointmentId: extra_data?.appointment_id ?? null,
              note: `POS payment - ${String(item_service || "service")}`,
            },
          });
          const trackingPayment = await tx.trackingPayment.create({
            data: {
              referenceId: nextReferenceId,
              paymentType: "Gift Card",
              transactionType: "GiftCardPayment",
              amount: giftCardAmount,
              artist,
              payment_method: "Gift Card",
              item_service: item_service ? item_service : "Undefined",
              service_price: totalAmount,
              document_id: extra_data?.documentId ?? "",
              customer_name: extra_data?.customer_name ?? "",
              customer_phone: extra_data?.customer_phone ?? "",
            },
          });
          return { giftCard: updatedGiftCard, redemption, trackingPayment };
        });
        giftCardRecord = redemptionResult.trackingPayment;
        giftCardRedemption = redemptionResult.redemption;
        giftCardWasRedeemed = true;
      } catch (redemptionError) {
        console.error("Gift card payment redemption failed:", redemptionError);
        const tenderWasRecorded = Boolean(cashRecord?.id || cardRecord?.id);
        return res.status(409).json({
          success: false,
          partial: tenderWasRecorded,
          error: tenderWasRecorded
            ? "The other payment tender was recorded, but the gift card was not redeemed. Do not retry; verify the payment before proceeding."
            : "Gift card redemption failed. Validate the code and try again.",
        });
      }
    }

    // UPDATE PAY IN FIREBASE DATABASE
    let is_failed = false;
    const isBatchPayment = Array.isArray(extra_data?.payments);
    if (
      extra_data?.paid_by &&
      (isBatchPayment || (extra_data?.id && extra_data?.documentId))
    ) {
      if (typeof Card === "number" && Card > 0) {
        if (
          !dejavoo?.GeneralResponse?.Message?.toLowerCase().includes("approved")
        ) {
          is_failed = true;
          return res.json({
            success: true,
            dejavoo,
            cashRecord,
            cardRecord,
            id: cashRecord?.id ?? cardRecord?.id ?? giftCardRecord?.id ?? "",
            cash_id: cashRecord?.id ?? "",
            card_id: cardRecord?.id ?? "",
            referenceId: nextReferenceId,
          });
        }
      }
      if (
        cardRecord?.message &&
        cardRecord?.message?.length > 2 &&
        !cardRecord?.message?.toLowerCase()?.includes("approved")
      ) {
        is_failed = true;
        return res.status(400).json({
          success: false,
          dejavoo,
          cashRecord,
          cardRecord,
          id: cashRecord?.id ?? cardRecord?.id ?? "",
          cash_id: cashRecord?.id ?? "",
          card_id: cardRecord?.id ?? "",
          referenceId: nextReferenceId,
        });
      }
      let deposit_has_been_used = false;
      let deposit_amount = 0;
      // Check if appointment_id is provided in extra_data and update the appointment
      if (
        extra_data?.appointment_id &&
        typeof extra_data?.deposit_has_been_used === "boolean" &&
        extra_data?.deposit_has_been_used
      ) {
        // Fetch the current appointment to check the current value of deposit_has_been_used
        const currentAppointment = await prisma.appointment.findUnique({
          where: { id: extra_data.appointment_id },
          select: {
            deposit_has_been_used: true,
            deposit_amount: true,
            deposit_status: true,
          },
        });
        deposit_has_been_used =
          currentAppointment?.deposit_has_been_used || false;
        deposit_amount =
          currentAppointment?.deposit_status === "accepted"
            ? currentAppointment?.deposit_amount || 0
            : 0;
        // Only update if the current deposit_has_been_used is false
        if (currentAppointment?.deposit_has_been_used === false) {
          await prisma.appointment.update({
            where: { id: extra_data.appointment_id },
            data: {
              deposit_has_been_used: extra_data?.deposit_has_been_used ?? false,
            },
          });
          deposit_has_been_used = true;
        }
      }
      // PAYMENT SUCCESFULLY
      if (!cardRecord?.id && !cashRecord?.id && !giftCardRecord?.id) {
        is_failed = true;
      }
      console.log("is_failed:", is_failed);
      if (!is_failed) {
        const payments = isBatchPayment ? extra_data.payments : [extra_data];
        const completedPaymentIds: string[] = [];
        for (const payment of payments) {
          try {
            await axios.patch(
              `https://hyperinkersform.com/api/${item_service}/payment`,
              {
                tracking_payment_id:
                  cashRecord?.id ?? cardRecord?.id ?? giftCardRecord?.id ?? "",
                cash_id: cashRecord?.id ?? "",
                card_id: cardRecord?.id ?? "",
                gift_card_id: giftCardRecord?.id ?? "",
                status: "paid",
                paid_by: extra_data?.paid_by ?? "",
                cash: payment.cash ?? Cash ?? 0,
                card: payment.card ?? Card ?? 0,
                gift_card_amount:
                  payment.gift_card_amount ?? extra_data?.gift_card_amount ?? 0,
                id: payment.id ?? extra_data?.id,
                tip: dejavoo?.Amounts?.TipAmount ?? 0,
                documentId: payment.documentId ?? extra_data?.documentId,
                collectionId: payment.collectionId ?? extra_data?.collectionId,
                paid_money:
                  payment.amount ??
                  (payment.cash ?? Cash ?? 0) +
                    (payment.card ?? Card ?? 0) +
                    (payment.gift_card_amount ??
                      extra_data?.gift_card_amount ??
                      0),
                deposit_has_been_used: deposit_has_been_used,
                ...(deposit_amount > 0 && { deposit: deposit_amount }),
                terminal: "terminal_1",
                tip_cash: payment.tip_cash ?? extra_data?.tip_cash ?? 0,
              },
            );
            completedPaymentIds.push(payment.id ?? extra_data?.id);
          } catch (error: any) {
            console.error(
              "Payment sync failed:",
              error.response?.data || error.message,
            );
            if (isBatchPayment) {
              return res.status(502).json({
                success: false,
                partial: true,
                error:
                  "The terminal payment was recorded, but one or more customer records could not be updated. Do not retry until the payment is verified.",
                completedPaymentIds,
                failedPaymentId: payment.id,
                cashRecord,
                cardRecord,
                referenceId: nextReferenceId,
              });
            }
            throw error;
          }
        }
        if (
          item_service === "tattoo" ||
          extra_data?.item_service === "tattoo"
        ) {
          const newPaymentAmount =
            (Cash ?? 0) + (Card ?? 0) + giftCardAmount;
          try {
            const existingCustomer = await prisma.signInCustomer.findUnique({
              where: { document_id: extra_data?.documentId },
              select: { spending_amount: true },
            });

            if (existingCustomer) {
              await prisma.signInCustomer.update({
                where: { document_id: extra_data?.documentId },
                data: {
                  spending_amount:
                    existingCustomer.spending_amount === null
                      ? newPaymentAmount
                      : { increment: newPaymentAmount },
                  spending_artist: artist,

                  ...(extra_data?.appointment_id && {
                    appointment_id: extra_data.appointment_id,
                  }),
                },
              });
            }
          } catch (error) {
            console.error("Tattoo payment update sign in:", error);
          }
        }
      }
    }
    return res.json({
      success: true,
      dejavoo,
      cashRecord,
      cardRecord,
      giftCardRecord,
      giftCardRedemption,
      id: cashRecord?.id ?? cardRecord?.id ?? giftCardRecord?.id ?? "",
      cash_id: cashRecord?.id ?? "",
      card_id: cardRecord?.id ?? "",
      referenceId: nextReferenceId,
    });
  } catch (err: any) {
    console.error("Payment Error:", err.response?.data || err.message);

    if (giftCardWasRedeemed) {
      return res.status(502).json({
        success: false,
        partial: true,
        error:
          "The gift card was redeemed, but the payment record could not be fully synchronized. Do not retry; verify the payment first.",
      });
    }

    // Terminal busy
    if (err.response?.data?.GeneralResponse?.StatusCode === "2008") {
      const delay = err.response.data.GeneralResponse.DelayBeforeNextRequest;
      return res.status(429).json({
        success: false,
        error: `Terminal busy. Please wait ${Math.ceil(delay / 60)} min.`,
      });
    }
    if (err.response?.data?.GeneralResponse?.StatusCode === "2007") {
      return res.status(429).json({
        success: false,
        error: `Timeout waiting for card swipe. Please try again.`,
      });
    }

    return res
      .status(500)
      .json({ success: false, error: err.response?.data || err.message });
  }
};

export const createBatchPaymentRequest = async (
  req: Request,
  res: Response,
) => {
  const error = validateBatchPaymentRequest(req);
  if (error) {
    return res.status(400).json({ success: false, error });
  }
  return createPaymentRequest(req, res);
};

export const markDepositHasBeenUsed = async (req: Request, res: Response) => {
  // Extract id from query parameters instead of params (e.g., /appointments/mark-deposit?id=xyz)
  const { id } = req.query;

  if (!id || typeof id !== "string") {
    return res
      .status(400)
      .json({ message: "Appointment ID query parameter is required." });
  }

  try {
    // 1. Fetch the targeted appointment record
    const appointment = await prisma.appointment.findUnique({
      where: { id },
      select: {
        id: true,
        deposit_amount: true,
        deposit_has_been_used: true,
        deposit_status: true,
        deposit_category: true,
      },
    });

    if (!appointment) {
      return res.status(404).json({ message: "Appointment not found." });
    }

    // 2. Validate deposit amount constraints (null or 0)
    if (!appointment.deposit_amount || appointment.deposit_amount === 0) {
      return res.status(400).json({
        message:
          "Action rejected. This appointment has no associated deposit value. Remove mark of use of deposit.",
      });
    }

    // 4. Ensure deposit record tracking is in an 'accepted' status
    if (appointment.deposit_status !== "accepted") {
      return res.status(400).json({
        message: `Action rejected. Only accepted deposits can be used (Current status: ${appointment.deposit_status}).`,
      });
    }

    // 5. Restrict use if deposit category falls under transfer rules
    if (appointment.deposit_category === "Has been moved") {
      return res.status(400).json({
        message:
          "Action rejected. This deposit cannot be used because it has been moved to another appointment.",
      });
    }

    // 6. Update document flag state if all guardrails pass successfully
    const updatedAppointment = await prisma.appointment.update({
      where: { id },
      data: { deposit_has_been_used: true },
    });

    return res.json({
      message: "Deposit successfully marked as used.",
      appointment: updatedAppointment,
    });
  } catch (err) {
    console.error("Failed to mark deposit as used:", err);
    return res
      .status(500)
      .json({ message: "Failed to process deposit update." });
  }
};

export const trackToSeeDepositHasbeenused = async (
  req: Request,
  res: Response,
) => {
  const { id } = req.body;

  if (!id || typeof id !== "string") {
    return res
      .status(400)
      .json({ message: "Appointment ID in request body is required." });
  }

  try {
    const appointment = await prisma.appointment.findUnique({
      where: { id },
      select: {
        id: true,
        deposit_has_been_used: true,
      },
    });

    if (!appointment) {
      return res.status(404).json({ message: "Appointment not found." });
    }

    return res.json({
      id: appointment.id,
      deposit_has_been_used: Boolean(appointment.deposit_has_been_used),
    });
  } catch (err) {
    console.error("Failed to check deposit status:", err);
    return res
      .status(500)
      .json({ message: "Failed to process deposit tracking check." });
  }
};

export const createAdminPaymentRequest = async (
  req: Request,
  res: Response,
) => {
  try {
    const { artist, Cash, Card, item_service, is_cashapp, extra_data } =
      req.body;

    let isCashApp = is_cashapp ?? false;
    if (!artist) {
      return res
        .status(400)
        .json({ success: false, error: "Amount and artist are required" });
    }

    // --- Generate ReferenceId (day starts at 06:00) ---

    const startOfTodayUTC = dayjs()
      .tz("America/Chicago")
      .startOf("day")

      .toDate();

    const endOfTodayUTC = dayjs()
      .tz("America/Chicago")
      .endOf("day")

      .toDate();

    const lastPaymentToday = await prisma.trackingPayment.findFirst({
      where: {
        createdAt: {
          gte: startOfTodayUTC,
          lte: endOfTodayUTC,
        },

        device_number: "terminal_2",
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    const nextReferenceId = lastPaymentToday
      ? (parseInt(lastPaymentToday.referenceId, 10) + 1)
          .toString()
          .padStart(3, "0")
      : "001";

    if (isNaN(Card) && isNaN(Cash)) {
      return res.status(400).json({
        success: false,
        error: "Amount must be a valid number",
      });
    }
    let cashRecord = null;
    let cardRecord = null;
    let dejavoo = null;
    // --- CASH PAYMENT ---
    if (typeof Cash === "number" && Cash > 0) {
      cashRecord = await prisma.trackingPayment.create({
        data: {
          referenceId: nextReferenceId,
          paymentType: isCashApp ? "CashApp" : "Cash",
          transactionType: isCashApp ? "CashAppPayment" : "CashPayment",
          amount: Cash,
          artist,
          payment_method: extra_data?.paid_by ?? "Cash",
          item_service: item_service ? item_service : "Undefined",
          service_price:
            extra_data?.service_price &&
            typeof extra_data?.service_price === "number"
              ? extra_data?.service_price
              : 0,
          jewelry_price:
            extra_data?.jewelry_price &&
            typeof extra_data?.jewelry_price === "number"
              ? extra_data?.jewelry_price
              : 0,
          saline_price:
            extra_data?.saline_price &&
            typeof extra_data?.saline_price === "number"
              ? extra_data?.saline_price
              : 0,
          document_id: extra_data?.documentId ?? "",
          customer_name: extra_data?.customer_name ?? "",
          customer_phone: extra_data?.customer_phone ?? "",
          device_number: "terminal_2",
        },
      });
    }
    if (typeof Card === "number" && Card > 0) {
      // --- CARD PAYMENT ---
      const Tpn = process.env.DEJAVOO_TPN_SECOND!;
      const Authkey = process.env.DEJAVOO_AUTH_KEY_SECOND!;
      const RegisterId = process.env.DEJAVOO_REGISTER_ID_SECOND!;
      const MerchantNumber = process.env.DEJAVOO_MERCHANT_NUMBER!;

      if (!Tpn || !Authkey || !RegisterId) {
        return res
          .status(500)
          .json({ success: false, error: "Missing terminal credentials" });
      }

      const payload = {
        Amount: Card,
        PaymentType: "Credit",
        ReferenceId: nextReferenceId,
        Tpn,
        RegisterId,
        Authkey,
        MerchantNumber,
        PrintReceipt: "No",
        GetReceipt: "No",
        CaptureSignature: true,
        CallbackInfo: { Url: "" },
        GetExtendedData: true,
        IsReadyForIS: true,
        CustomFields: { document_id: "hello", id: "10" },
        SPInProxyTimeout: 240,
      };

      const response = await axios.post(
        "https://spinpos.net/v2/Payment/Sale",
        payload,
        { headers: { "Content-Type": "application/json" }, timeout: 240000 },
      );

      dejavoo = response.data;
      if (dejavoo?.GeneralResponse?.StatusCode! != "0000") {
        console.log("Dejavoo Response:", dejavoo);
      }
      // ** Retry once if request format error **
      if (
        dejavoo?.GeneralResponse?.StatusCode === "1999" &&
        dejavoo?.GeneralResponse?.DetailedMessage === "Request format error"
      ) {
        console.log("Dejavoo format error → polling StatusList…");

        const lastCardPaymentToday = await prisma.trackingPayment.findFirst({
          where: {
            createdAt: {
              gte: startOfTodayUTC,
              lte: endOfTodayUTC,
            },
            statusCode: "0000",
            device_number: "terminal_2",
          },
          orderBy: { createdAt: "desc" },
        });

        const transactionIndex =
          Number(lastCardPaymentToday?.transactionNumber || 0) + 1;

        for (let attempt = 1; attempt <= 20; attempt++) {
          console.log(
            `StatusList attempt for transactionIndex ${transactionIndex} at attemp number ${attempt}/10`,
          );

          const statusPayload = {
            PaymentType: "Credit",
            Tpn,
            Authkey,
            RegisterId,
            MerchantNumber,
            TransactionFromIndex: transactionIndex,
            TransactionToIndex: transactionIndex,
          };

          try {
            const statusRes = await axios.post(
              "https://spinpos.net/v2/Payment/StatusList",
              statusPayload,
              { timeout: 240000 },
            );

            const match = statusRes.data?.Transactions?.find(
              (t: any) => t?.ReferenceId === nextReferenceId,
            );

            if (match?.GeneralResponse?.StatusCode === "0000") {
              console.log("Dejavoo recovered transaction: !", match);
              dejavoo = match;
              break;
            }
          } catch (err) {
            console.error("StatusList error:", err);
          }

          // Wait 500ms before next poll
          await sleep(500);
        }
      }

      // --- Insert into DB ---
      cardRecord = await prisma.trackingPayment.create({
        data: {
          referenceId: nextReferenceId,
          paymentType: "Credit",
          transactionType: dejavoo?.TransactionType ?? "CardPayment",
          invoiceNumber: dejavoo?.InvoiceNumber,
          batchNumber: dejavoo?.BatchNumber,
          transactionNumber: dejavoo?.TransactionNumber,
          authCode: dejavoo?.AuthCode,
          voided: dejavoo?.Voided ?? false,
          pnReferenceId: dejavoo?.PNReferenceId,

          totalAmount: dejavoo?.Amounts?.TotalAmount,
          amount: dejavoo?.Amounts?.Amount,
          tipAmount: dejavoo?.Amounts?.TipAmount,
          feeAmount: dejavoo?.Amounts?.FeeAmount,
          taxAmount: dejavoo?.Amounts?.TaxAmount,

          cardType: dejavoo?.CardData?.CardType,
          entryType: dejavoo?.CardData?.EntryType,
          last4: dejavoo?.CardData?.Last4,
          first4: dejavoo?.CardData?.First4,
          BIN: dejavoo?.CardData?.BIN,
          name: dejavoo?.CardData?.Name,

          emvApplicationName: dejavoo?.EMVData?.ApplicationName,
          emvAID: dejavoo?.EMVData?.AID,
          emvTVR: dejavoo?.EMVData?.TVR,
          emvTSI: dejavoo?.EMVData?.TSI,
          emvIAD: dejavoo?.EMVData?.IAD,
          emvARC: dejavoo?.EMVData?.ARC,

          hostResponseCode: dejavoo?.GeneralResponse?.HostResponseCode,
          hostResponseMessage: dejavoo?.GeneralResponse?.HostResponseMessage,
          resultCode: dejavoo?.GeneralResponse?.ResultCode,
          statusCode: dejavoo?.GeneralResponse?.StatusCode,
          message: dejavoo?.GeneralResponse?.Message,
          detailedMessage: dejavoo?.GeneralResponse?.DetailedMessage,
          artist,
          payment_method: extra_data?.paid_by ?? "Card",
          item_service: item_service ? item_service : "Undefined",
          service_price:
            extra_data?.service_price &&
            typeof extra_data?.service_price === "number"
              ? extra_data?.service_price
              : 0,
          jewelry_price:
            extra_data?.jewelry_price &&
            typeof extra_data?.jewelry_price === "number"
              ? extra_data?.jewelry_price
              : 0,
          saline_price:
            extra_data?.saline_price &&
            typeof extra_data?.saline_price === "number"
              ? extra_data?.saline_price
              : 0,
          document_id: extra_data?.documentId ?? "",
          customer_name: extra_data?.customer_name ?? "",
          customer_phone: extra_data?.customer_phone ?? "",
          device_number: "terminal_2",
        },
      });
    }
    // UPDATE PAY IN FIREBASE DATABASE
    let is_failed = false;
    const isBatchPayment = Array.isArray(extra_data?.payments);
    if (
      extra_data?.paid_by &&
      (isBatchPayment || (extra_data?.id && extra_data?.documentId))
    ) {
      if (typeof Card === "number" && Card > 0) {
        if (
          !dejavoo?.GeneralResponse?.Message?.toLowerCase().includes("approved")
        ) {
          is_failed = true;
          return res.json({
            success: true,
            dejavoo,
            cashRecord,
            cardRecord,
            id: cashRecord?.id ?? cardRecord?.id ?? "",
            cash_id: cashRecord?.id ?? "",
            card_id: cardRecord?.id ?? "",
            referenceId: nextReferenceId,
          });
        }
      }
      if (
        cardRecord?.message &&
        cardRecord?.message?.length > 2 &&
        !cardRecord?.message?.toLowerCase()?.includes("approved")
      ) {
        is_failed = true;
        return res.status(400).json({
          success: false,
          dejavoo,
          cashRecord,
          cardRecord,
          id: cashRecord?.id ?? cardRecord?.id ?? "",
          cash_id: cashRecord?.id ?? "",
          card_id: cardRecord?.id ?? "",
          referenceId: nextReferenceId,
        });
      }
      let deposit_has_been_used = false;
      // Check if appointment_id is provided in extra_data and update the appointment
      if (
        extra_data?.appointment_id &&
        typeof extra_data?.deposit_has_been_used === "boolean" &&
        extra_data?.deposit_has_been_used
      ) {
        // Fetch the current appointment to check the current value of deposit_has_been_used
        const currentAppointment = await prisma.appointment.findUnique({
          where: { id: extra_data.appointment_id },
          select: { deposit_has_been_used: true },
        });

        // Only update if the current deposit_has_been_used is false
        if (currentAppointment?.deposit_has_been_used === false) {
          await prisma.appointment.update({
            where: { id: extra_data.appointment_id },
            data: {
              deposit_has_been_used: extra_data?.deposit_has_been_used ?? false,
            },
          });
          deposit_has_been_used = true;
        }
      }
      // PAYMENT SUCCESFULLY
      if (!cardRecord?.id && !cashRecord?.id) {
        is_failed = true;
      }
      console.log("is_failed:", is_failed);
      if (!is_failed) {
        const payments = isBatchPayment ? extra_data.payments : [extra_data];
        const completedPaymentIds: string[] = [];
        for (const payment of payments) {
          try {
            await axios.patch(
              `https://hyperinkersform.com/api/${item_service}/payment`,
              {
                tracking_payment_id: cashRecord?.id ?? cardRecord?.id ?? "",
                cash_id: cashRecord?.id ?? "",
                card_id: cardRecord?.id ?? "",
                status: "paid",
                paid_by: extra_data?.paid_by ?? "",
                cash: payment.cash ?? Cash ?? 0,
                card: payment.card ?? Card ?? 0,
                id: payment.id ?? extra_data?.id,
                tip: dejavoo?.Amounts?.TipAmount ?? 0,
                documentId: payment.documentId ?? extra_data?.documentId,
                collectionId: payment.collectionId ?? extra_data?.collectionId,
                paid_money:
                  payment.amount ??
                  (payment.cash ?? Cash ?? 0) + (payment.card ?? Card ?? 0),
                deposit_has_been_used: deposit_has_been_used,
                terminal: "terminal_2",
              },
            );
            completedPaymentIds.push(payment.id ?? extra_data?.id);
          } catch (error: any) {
            console.error(
              "Admin payment sync failed:",
              error.response?.data || error.message,
            );
            if (isBatchPayment) {
              return res.status(502).json({
                success: false,
                partial: true,
                error:
                  "The terminal payment was recorded, but one or more customer records could not be updated. Do not retry until the payment is verified.",
                completedPaymentIds,
                failedPaymentId: payment.id,
                cashRecord,
                cardRecord,
                referenceId: nextReferenceId,
              });
            }
            throw error;
          }
        }
        if (
          item_service === "tattoo" ||
          extra_data?.item_service === "tattoo"
        ) {
          const newPaymentAmount = (Cash ?? 0) + (Card ?? 0);
          try {
            await prisma.signInCustomer.update({
              where: {
                document_id: extra_data?.documentId,
              },
              data: {
                spending_amount: {
                  increment: newPaymentAmount,
                },
                spending_artist: artist,
              },
            });
          } catch (error) {
            console.error("Tattoo payment update sign in:", error);
          }
        }
      }
    }
    return res.json({
      success: true,
      dejavoo,
      cashRecord,
      cardRecord,
      id: cashRecord?.id ?? cardRecord?.id ?? "",
      cash_id: cashRecord?.id ?? "",
      card_id: cardRecord?.id ?? "",
      referenceId: nextReferenceId,
    });
  } catch (err: any) {
    console.error("Payment Error Second:", err.response?.data || err.message);

    // Terminal busy
    if (err.response?.data?.GeneralResponse?.StatusCode === "2008") {
      const delay = err.response.data.GeneralResponse.DelayBeforeNextRequest;
      return res.status(429).json({
        success: false,
        error: `Terminal busy. Please wait ${Math.ceil(delay / 60)} min.`,
      });
    }
    if (err.response?.data?.GeneralResponse?.StatusCode === "2007") {
      return res.status(429).json({
        success: false,
        error: `Timeout waiting for card swipe. Please try again.`,
      });
    }

    return res
      .status(500)
      .json({ success: false, error: err.response?.data || err.message });
  }
};

export const createAdminBatchPaymentRequest = async (
  req: Request,
  res: Response,
) => {
  const error = validateBatchPaymentRequest(req);
  if (error) {
    return res.status(400).json({ success: false, error });
  }
  return createAdminPaymentRequest(req, res);
};

export const verifyAdminPaymentRequest = async (
  req: Request,
  res: Response,
) => {
  try {
    const {
      amount,
      last4,
      requested_at,
      artist,
      item_service,
      extra_data,
      device_number, // "terminal_1" or "terminal_2"
    } = req.body;

    if (!amount || !requested_at) {
      return res.status(400).json({
        success: false,
        error: "Amount and requested_at are required.",
      });
    }

    if (
      !["piercing", "tattoo"].includes(item_service) ||
      !extra_data?.id ||
      !extra_data?.documentId ||
      !extra_data?.collectionId
    ) {
      return res.status(400).json({
        success: false,
        error:
          "item_service, id, documentId, and collectionId are required to sync the recovered payment.",
      });
    }

    const targetTerminal = device_number || "terminal_2";

    const lookbackLimit = dayjs(requested_at).subtract(4, "hour").toDate();

    const lastPaymentBeforeCrash = await prisma.trackingPayment.findFirst({
      where: {
        createdAt: {
          lt: new Date(requested_at),
          gte: lookbackLimit, // Only look back 4 hours from the crash
        },
        statusCode: "0000",
        device_number: targetTerminal,
      },
      orderBy: { createdAt: "desc" },
    });
    // Establish the Dejavoo Transaction Index range
    const startSearchIndex =
      Number(lastPaymentBeforeCrash?.transactionNumber || 0) - 2;
    const endSearchIndex = startSearchIndex + 5;

    // 2. Select credentials based on terminal choice
    const isTerminal1 = targetTerminal === "terminal_1";

    const Tpn = isTerminal1
      ? process.env.DEJAVOO_TPN
      : process.env.DEJAVOO_TPN_SECOND;
    const Authkey = isTerminal1
      ? process.env.DEJAVOO_AUTH_KEY
      : process.env.DEJAVOO_AUTH_KEY_SECOND;
    const RegisterId = isTerminal1
      ? process.env.DEJAVOO_REGISTER_ID
      : process.env.DEJAVOO_REGISTER_ID_SECOND;

    if (!Tpn || !Authkey || !RegisterId) {
      return res.status(500).json({
        success: false,
        error: `Configuration missing for ${targetTerminal}`,
      });
    }

    // 3. Fetch StatusList from Dejavoo
    const statusRes = await axios.post(
      "https://spinpos.net/v2/Payment/StatusList",
      {
        PaymentType: "Credit",
        Tpn,
        Authkey,
        RegisterId,
        MerchantNumber: null,
        SPInProxyTimeout: null,
        TransactionFromIndex: startSearchIndex,
        TransactionToIndex: endSearchIndex,
        CustomFields: {},
      },
      { timeout: 30000 },
    );

    const transactions = statusRes.data?.Transactions || [];

    // 4. Match Logic: Amount + Approved + (Optional) Last4
    const match = transactions.find((t: any) => {
      const amountMatches = Number(t?.Amounts?.Amount) === Number(amount);
      const isApproved = t?.GeneralResponse?.StatusCode === "0000";
      const last4Matches = last4 ? t?.CardData?.Last4 === last4 : true;

      return amountMatches && isApproved && last4Matches;
    });

    if (!match) {
      return res.status(404).json({
        success: false,
        error: `Transaction not found on ${targetTerminal} (Range: ${startSearchIndex}-${endSearchIndex}).`,
      });
    }

    // 6. Sync to Prisma
    const syncedRecordData = {
      referenceId: match.ReferenceId,
      paymentType: "Credit",
      transactionType: match.TransactionType ?? "Sale",
      invoiceNumber: match.InvoiceNumber,
      batchNumber: match.BatchNumber,
      transactionNumber: match.TransactionNumber,
      authCode: match.AuthCode,
      voided: match.Voided ?? false,
      pnReferenceId: match.PNReferenceId,
      totalAmount: match.Amounts?.TotalAmount,
      amount: match.Amounts?.Amount,
      tipAmount: match.Amounts?.TipAmount,
      feeAmount: match.Amounts?.FeeAmount,
      taxAmount: match.Amounts?.TaxAmount,
      cardType: match.CardData?.CardType,
      last4: match.CardData?.Last4,
      name: match.CardData?.Name,
      statusCode: match.GeneralResponse?.StatusCode,
      message: match.GeneralResponse?.Message,
      detailedMessage: match.GeneralResponse?.DetailedMessage,
      artist: artist || "Recovery Sync",
      payment_method: "Card",
      item_service,
      device_number: targetTerminal,
      document_id: extra_data.documentId,
      customer_name: extra_data.customer_name ?? "",
    };
    const existingSyncedRecord =
      match.TransactionNumber != null
        ? await prisma.trackingPayment.findFirst({
            where: {
              transactionNumber: String(match.TransactionNumber),
              batchNumber:
                match.BatchNumber != null ? String(match.BatchNumber) : null,
              device_number: targetTerminal,
            },
            orderBy: { createdAt: "desc" },
          })
        : null;
    const syncedRecord = existingSyncedRecord
      ? await prisma.trackingPayment.update({
          where: { id: existingSyncedRecord.id },
          data: syncedRecordData,
        })
      : await prisma.trackingPayment.create({ data: syncedRecordData });

    // The recovery endpoint replaces the existing payment instead of appending one.
    try {
      const syncResponse = await axios.patch(
        "https://hyperinkersform.com/api/payment/recover",
        {
          item_service,
          tracking_payment_id: syncedRecord.id,
          card: Number(amount),
          id: extra_data.id,
          tip: Number(match.Amounts?.TipAmount ?? 0),
          documentId: extra_data.documentId,
          collectionId: extra_data.collectionId,
          terminal: targetTerminal,
        },
      );

      if (syncResponse.data?.success !== true) {
        throw new Error(
          syncResponse.data?.message || "The form API did not confirm the update.",
        );
      }
    } catch (syncError: any) {
      const syncFailure = syncError.response?.data?.message
        ? String(syncError.response.data.message)
        : syncError.response?.status
          ? `Recovery endpoint returned HTTP ${syncError.response.status}.`
          : "Could not reach the recovery endpoint.";
      console.error(
        "Recovered payment Firebase sync failed:",
        syncError.response?.data || syncError.message,
      );
      return res.status(502).json({
        success: false,
        error:
          `The card transaction was recovered, but the paid status could not be confirmed: ${syncFailure}`,
      });
    }

    return res.json({
      success: true,
      message: `Recovered transaction from ${targetTerminal} at Index ${match.TransactionNumber}`,
      record: syncedRecord,
    });
  } catch (error: any) {
    console.error("Fuzzy Recovery Error:", error.message);
    return res.status(500).json({ success: false, error: error.message });
  }
};

const BASE_URL = "https://spinpos.net/v2";

export const getDailyReport = async (req: Request, res: Response) => {
  try {
    const Tpn = process.env.DEJAVOO_TPN!;
    const Authkey = process.env.DEJAVOO_AUTH_KEY!;

    if (!Tpn || !Authkey) {
      return res.status(500).json({
        success: false,
        error: "Missing Dejavoo credentials",
      });
    }

    const payload = {
      Tpn,
      Authkey,
      SPInProxyTimeout: null, // optional
    };

    const response = await axios.post(
      `https://spinpos.net/v2/Report/Summary`,
      payload,
      {
        headers: { "Content-Type": "application/json" },
        timeout: 20000, // Daily reports can take time
      },
    );

    return res.json({
      success: true,
      report: response.data,
    });
  } catch (err: any) {
    console.error("Daily Report Error:", err.response?.data || err.message);

    return res.status(500).json({
      success: false,
      error: err.response?.data || err.message,
    });
  }
};
export const getTrackingPaymentById = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: "Payment ID is required",
      });
    }

    const payment = await prisma.trackingPayment.findUnique({
      where: { id },
    });

    if (!payment) {
      return res.status(404).json({
        success: false,
        error: "Payment not found",
      });
    }

    return res.status(200).json({
      success: true,
      payment,
    });
  } catch (error) {
    console.error("Get tracking payment error:", error);

    return res.status(500).json({
      success: false,
      error: "Failed to fetch payment",
    });
  }
};

function getChicagoStartEndOfDay() {
  const now = new Date();

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  const [{ value: month }, , { value: day }, , { value: year }] =
    formatter.formatToParts(now);

  const start = new Date(`${year}-${month}-${day}T00:00:00-06:00`);
  const end = new Date(`${year}-${month}-${day}T23:59:59.999-06:00`);

  return { startOfDay: start, endOfDay: end };
}

function normalizePhone(phone: string): string {
  if (!phone) return "";
  let digits = phone.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    digits = digits.substring(1);
  }
  return digits;
}

export const createVerification = async (req: Request, res: Response) => {
  try {
    const { phone } = req.body;

    if (!phone) {
      return res.status(400).json({ message: "Phone number is required" });
    }

    const normalizedInput = normalizePhone(phone);

    if (normalizedInput.length !== 10) {
      return res.status(400).json({ message: "Invalid phone number format" });
    }

    const { startOfDay, endOfDay } = getChicagoStartEndOfDay();

    // 1. Fetch all appointments that overlap today
    const todaysAppointments = await prisma.appointment.findMany({
      where: {
        AND: [
          {
            startTime: {
              lte: endOfDay, // appointment started before day ended
            },
          },
          {
            endTime: {
              gte: startOfDay, // appointment ends after day started
            },
          },
        ],
      },
    });

    // 2. Compare using normalized phone numbers
    const appointment = todaysAppointments.find((appt) => {
      const normalizedDbPhone = normalizePhone(appt.phone);
      return normalizedDbPhone === normalizedInput;
    });

    if (!appointment) {
      return res.status(404).json({
        message: "No appointment found for this phone number today",
      });
    }

    // 3. Generate code
    const code = Math.floor(100000 + Math.random() * 900000).toString();

    await prisma.verificationCode.create({
      data: {
        appointment_id: appointment.id,
        phone: normalizePhone(appointment.phone), // store normalized
        code,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
    });

    await sendSMS(normalizedInput, `Your verification code is: ${code}`);

    return res.status(200).json({
      message: "Verification code sent successfully",
    });
  } catch (error) {
    console.error("Error creating verification:", error);
    return res.status(500).json({
      message: "Failed to create verification",
    });
  }
};

export const validateVerification = async (req: Request, res: Response) => {
  try {
    const { phone, code } = req.body;
    const normalizedInput = normalizePhone(phone);

    // Find latest valid verification record
    const record = await prisma.verificationCode.findFirst({
      where: {
        phone: normalizedInput, // 🔥 compare using normalized phone stored in DB
        code,
        isUsed: false,
        expiresAt: { gt: new Date() },
      },
      orderBy: {
        createdAt: "desc",
      },
      include: {
        appointment: {
          include: {
            employee: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!record) {
      return res.status(400).json({
        message: "Invalid or expired verification code",
      });
    }

    // Mark code as used
    await prisma.verificationCode.update({
      where: { id: record.id },
      data: { isUsed: true },
    });

    return res.status(200).json({
      message: "Verification successful",
      appointment: record.appointment,
    });
  } catch (error) {
    console.error("Error validating verification:", error);
    return res.status(500).json({
      message: "Failed to validate verification",
    });
  }
};

export const fetchAllVisitByPhone = async (req: Request, res: Response) => {
  try {
    const rawPhone = req.body?.phone || req.query?.phone;

    if (!rawPhone) {
      return res.status(400).json({
        success: false,
        message: "Phone number is required",
      });
    }

    const normalizedInput = normalizePhone(String(rawPhone));

    // Query visits matching the phone directly or via the customer relation
    const visits = await prisma.laserVisit.findMany({
      where: {
        OR: [
          { phone: { contains: normalizedInput } },
          { customer: { phoneNumber: { contains: normalizedInput } } },
        ],
      },
      select: {
        uuid: true,
        createdAt: true,
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    // Map to return array of uuid and ISO timestamp string (e.g., 2026-10-19T19:57:58-05:00)
    const result = visits.map((visit) => ({
      uuid: visit.uuid,
      date: visit.createdAt.toISOString(),
    }));

    return res.status(200).json({
      success: true,
      visits: result,
    });
  } catch (error) {
    console.error("Error fetching visits by phone:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch visits",
    });
  }
};

export const changePassword = async (req: Request, res: Response) => {
  try {
    const { oldPassword, newPassword } = req.body;
    const userId = (req as any).user.userId;

    if (!oldPassword || !newPassword) {
      return res
        .status(400)
        .json({ message: "Old password and new password are required" });
    }

    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }
    const isMatch = await bcrypt.compare(oldPassword, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: "Old password is incorrect" });
    }

    const hashedNewPassword = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({
      where: { id: userId },
      data: { password: hashedNewPassword },
    });

    const token = jwt.sign(
      {
        userId: user.id,
        role: user.role,
        isAdmin: user.isAdmin,
        name: user.name,
        isOwner: user.isOwner,
        is_reception: user.is_reception,
        deviceId: user.currentDeviceId ?? null,
      },
      config.jwtSecret,
      { expiresIn: "1y" },
    );
    res.json({ message: "Password changed successfully", token });
  } catch (error) {
    console.error("Change password error:", error);
    return res.status(500).json({ message: "Failed to change password" });
  }
};

export const createSignInCustomer = async (req: Request, res: Response) => {
  try {
    const {
      name,
      email,
      dob,
      phone,
      address,
      city,
      state,
      zip_code,
      document_id,
      service,
      spending_artist,
      spending_services,
      spending_amount,
    } = req.body;

    if (!document_id || !name || !phone) {
      return res.status(400).json({
        message: "document_id, name, and phone are required",
      });
    }

    const existingCustomer = await prisma.signInCustomer.findUnique({
      where: { document_id },
    });

    if (existingCustomer) {
      return res.status(409).json({
        message: "Customer with this document_id already exists",
      });
    }

    const customer = await prisma.signInCustomer.create({
      data: {
        name,
        email,
        dob,
        phone,
        address,
        city,
        state,
        zip_code,
        document_id,
        service,
        spending_artist,
        spending_services,
        spending_amount,
      },
    });

    return res.status(201).json(customer);
  } catch (error) {
    console.error("Create SignInCustomer failed", error);
    return res.status(500).json({
      message: "Failed to create sign-in customer",
    });
  }
};

export const updateSignInCustomerByDocumentId = async (
  req: Request,
  res: Response,
) => {
  try {
    const {
      spending_artist,
      spending_services,
      spending_amount,
      piercing_jewlery,
      piercing_piercing,
      piercing_saline,
      piercing_service,
      document_id,
    } = req.body;

    if (!document_id) {
      return res.status(400).json({
        message: "document_id is required",
      });
    }

    const existingCustomer = await prisma.signInCustomer.findUnique({
      where: { document_id },
    });

    if (!existingCustomer) {
      return res.status(404).json({
        message: "Customer not found",
      });
    }

    const updatedCustomer = await prisma.signInCustomer.update({
      where: { document_id },
      data: {
        spending_artist,
        spending_services,
        spending_amount,
        piercing_jewlery,
        piercing_piercing,
        piercing_saline,
        piercing_service,
      },
    });

    return res.status(200).json(updatedCustomer);
  } catch (error) {
    console.error("Update SignInCustomer failed", error);
    return res.status(500).json({
      message: "Failed to update sign-in customer",
    });
  }
};

export const calculateTotalCapturedHourFromWorkShift = async (
  req: Request,
  res: Response,
) => {
  try {
    const { userId, fromDate, toDate } = req.query;

    if (!userId || !fromDate || !toDate) {
      return res.status(400).json({
        message: "userId, fromDate, and toDate are required",
      });
    }

    const start = dayjs(String(fromDate)).startOf("day");
    const end = dayjs(String(toDate)).endOf("day");

    if (!start.isValid() || !end.isValid()) {
      return res.status(400).json({
        message: "Invalid date format",
      });
    }
    const user = await prisma.user.findUnique({
      where: { id: String(userId) },
    });
    const shifts = await prisma.workShift.findMany({
      where: {
        userId: String(userId),
        clockIn: {
          gte: start.toDate(),
          lte: end.toDate(),
        },
        clockOut: {
          not: null,
        },
      },
      orderBy: { clockIn: "asc" },
    });
    console.log(
      `Found ${shifts.length} shifts for user ${userId} between ${start.toISOString()} and ${end.toISOString()}`,
    );
    let totalMilliseconds = 0;

    for (const shift of shifts) {
      if (!shift.clockOut) continue; // ignore open shifts

      const shiftStart = dayjs(shift.clockIn);
      const shiftEnd = dayjs(shift.clockOut);

      // Clamp shift within range
      const effectiveStart = shiftStart.isBefore(start) ? start : shiftStart;

      const effectiveEnd = shiftEnd.isAfter(end) ? end : shiftEnd;

      if (effectiveEnd.isAfter(effectiveStart)) {
        totalMilliseconds += effectiveEnd.diff(effectiveStart);
      }
    }

    const totalHours = Number(
      (totalMilliseconds / (1000 * 60 * 60)).toFixed(2),
    );

    return res.json({
      userId,
      fromDate: start.toISOString(),
      toDate: end.toISOString(),
      shiftCount: shifts.length,
      totalHours,
      user,
    });
  } catch (error) {
    console.error("Error calculating work hours:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const getPaystubForZoe = async (req: Request, res: Response) => {
  try {
    const { startDate, endDate, artist } = req.query;

    if (!startDate || !endDate) {
      return res.status(400).json({
        message: "Missing startDate or endDate",
      });
    }

    const results: any[] = [];

    const [startY, startM, startD] = String(startDate).split("-").map(Number);
    const [endY, endM, endD] = String(endDate).split("-").map(Number);

    const start = new Date(startY, startM - 1, startD);
    const end = new Date(endY, endM - 1, endD);
    const current = new Date(start);

    // -----------------------------
    // 1️⃣ FETCH ALL DAYS
    // -----------------------------
    while (current <= end) {
      const formattedDate = `${String(current.getMonth() + 1).padStart(2, "0")}${String(
        current.getDate(),
      ).padStart(2, "0")}${current.getFullYear()}`;

      const response = await axios.post(
        "https://hyperinkersform.com/api/fetching",
        { endDate: formattedDate },
      );

      if (response.data?.data) {
        response.data.data.forEach((item: any) => {
          results.push({
            ...item,
            created_at: formattedDate,
          });
        });
      }

      current.setDate(current.getDate() + 1);
    }

    // -----------------------------
    // 2️⃣ FILTER PAID + ARTIST
    // -----------------------------
    let data = results.filter(
      (i) =>
        i?.status?.toLowerCase() === "paid" ||
        i?.status?.toLowerCase() === "done",
    );

    if (artist && artist !== "All") {
      data = data.filter(
        (i) => i.artist?.toLowerCase() === String(artist).toLowerCase(),
      );
    }

    // -----------------------------
    // 3️⃣ GROUP BY DAY
    // -----------------------------
    const grouped: Record<string, any> = {};

    data.forEach((i) => {
      const dateKey = i.created_at;

      if (!grouped[dateKey]) {
        grouped[dateKey] = {
          date: i.created_at,
          totalPrice: 0,
          totalPriceJewelry: 0,
          totalPriceSanity: 0,
          totalTip: 0,
          totalPiercing: 0,
          firstTime: null as dayjs.Dayjs | null,
          lastTime: null as dayjs.Dayjs | null,
        };
      }

      const time = normalizeSignedDate(i.signedDate);

      if (time) {
        if (
          !grouped[dateKey].firstTime ||
          time.isBefore(grouped[dateKey].firstTime)
        ) {
          grouped[dateKey].firstTime = time;
        }

        if (
          !grouped[dateKey].lastTime ||
          time.isAfter(grouped[dateKey].lastTime)
        ) {
          grouped[dateKey].lastTime = time;
        }
      }

      // Piercing only (matches your totals logic)
      if ((i.color ?? "piercing") === "piercing") {
        grouped[dateKey].totalPrice += i.price || 0;
        grouped[dateKey].totalPriceJewelry += i.priceJewelry || 0;
        grouped[dateKey].totalPriceSanity += i.priceSaline || 0;
        grouped[dateKey].totalPiercing += i.price || 0;
        grouped[dateKey].totalTip += i.tip || 0;
      }
    });

    // -----------------------------
    // 4️⃣ FINAL FORMAT
    // -----------------------------
    const final = Object.values(grouped)
      .map((d: any) => {
        let total_work_hour = 0;

        if (d.firstTime && d.lastTime) {
          total_work_hour = Number(
            Number(d.lastTime.diff(d.firstTime, "minute") / 60).toFixed(2),
          );
        }

        return {
          date: d.date,
          totalPrice: Number(d.totalPrice.toFixed(2)),
          totalPriceJewelry: Number(d.totalPriceJewelry.toFixed(2)),
          totalPriceSanity: Number(d.totalPriceSanity.toFixed(2)),
          totalTip: Number(d.totalTip.toFixed(2)),
          totalPiercing: Number(d.totalPiercing.toFixed(2)),
          total_work_hour: Number(total_work_hour),
        };
      })
      .sort((a, b) => dayjs(a.date).valueOf() - dayjs(b.date).valueOf());

    return res.json({ data: final });
  } catch (error: any) {
    console.error("Paystub error:", error.message);
    return res.status(500).json({ message: "Failed to generate paystub" });
  }
};

const buildReceptionPaystub = async (
  user: User,
  fromDate: dayjs.Dayjs,
  toDate: dayjs.Dayjs,
  today: dayjs.Dayjs,
  strictSales = false,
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

  // 2. Booking Commission Sync Logic
  const apiDataCache = new Map<string, any[]>();
  let fetchCursor = new Date(fromDate.toDate());
  while (fetchCursor <= toDate.toDate()) {
    const formatted = dayjs(fetchCursor).format("MMDDYYYY");
    try {
      const response = await axios.post(
        "https://hyperinkersform.com/api/fetching",
        { endDate: formatted },
      );
      if (strictSales && !Array.isArray(response.data?.data)) {
        throw new Error("Invalid sales response");
      }
      apiDataCache.set(formatted, response.data?.data || []);
    } catch (err) {
      if (strictSales) {
        console.error(`Reception paystub sales fetch failed for ${formatted}`);
        throw new Error(`Unable to load sales data for ${formatted}`);
      }
      apiDataCache.set(formatted, []);
    }
    fetchCursor.setDate(fetchCursor.getDate() + 1);
  }

  let totalBookingVolume = 0;
  let qualifiedBookingCount = 0;
  const bookingCommRate = user.booking_comission ?? 0.01;
  const bookingCommPercent = bookingCommRate * 100;

  apiDataCache.forEach((items) => {
    const paidBookings = items.filter(
      (i) =>
        bookedIds.includes(i.appointment_id) &&
        (i.status?.toLowerCase() === "paid" ||
          i.status?.toLowerCase() === "done"),
    );
    qualifiedBookingCount += paidBookings.length;
    paidBookings.forEach((i) => {
      const paid = parseFloat(i?.paid_money) || 0;
      const deposit =
        i?.deposit_has_been_used !== false
          ? parseFloat(i?.deposit) || 0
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

export const generateReceptionPaystubPreview = async (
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

    const report = await buildReceptionPaystub(
      employee,
      fromDate,
      toDate,
      dayjs(),
      true,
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

export const sendWeeklyReceptionPaystub = async (
  req: Request,
  res: Response,
) => {
  let activeUser: { id: string; name: string } | null = null;
  try {
    console.log("Starting weekly reception paystub generation...");
    const receptionists = await prisma.user.findMany({
      where: {
        position: "receptionist",
        is_paystub_on: true,
      },
    });

    const results = [];
    console.log(`Eligible receptionists: ${receptionists.length}`);

    const today = dayjs().subtract(4, "day");
    const fromDate = today.startOf("week").subtract(1, "week").add(1, "day");
    const toDate = fromDate.add(6, "day");

    for (const user of receptionists) {
      const { id: userId } = user;
      activeUser = { id: userId, name: user.name };
      console.log(`Paystub started: ${user.name} (${userId})`);
      const report = await buildReceptionPaystub(user, fromDate, toDate, today);
      if (!report) {
        console.warn(`Paystub skipped: ${user.name} (${userId}) - user not found`);
        activeUser = null;
        continue;
      }
      const { week, gross, totalBookingVolume, htmlContent } = report;

      const browser = await puppeteer.launch({
        headless: true,
        args: ["--no-sandbox"],
      });
      const page = await browser.newPage();

      await page.setViewport({
        width: 850,
        deviceScaleFactor: 2,
        height: 1100,
      });
      await page.setContent(htmlContent);

      const image = await page.screenshot({ type: "png", fullPage: true });
      await browser.close();

      const uploadResponse = await imageKit.upload({
        file: Buffer.from(image),
        fileName: `paystub_reception_${userId}_${fromDate.format("YYYYMMDD")}.png`,
        folder: "/paystubs",
      });

      await prisma.paystub.create({
        data: {
          userId: String(userId),
          name: week.user.name,
          cash: 0,
          card: 0,
          total: totalBookingVolume,
          imageUrl: uploadResponse.url,
          startDate: fromDate.toDate(),
          endDate: toDate.toDate(),
          grossAmount: gross,
        },
      });
      console.log(`Paystub generated: ${user.name} (${userId})`);
      let emailSent = false;
      try {
        const mg = new Mailgun(FormData).client({
          username: "api",
          key: process.env.MAILGUN_API_KEY!,
        });
        await mg.messages.create(process.env.MAILGUN_DOMAIN!, {
          from: process.env.MAILGUN_FROM!,
          to: week.user?.email ?? "canhducc@gmail.com",
          subject: `Weekly Paystub (${fromDate.format("MMM DD")} - ${toDate.format("MMM DD")})`,
          html: `<p>Your paystub is ready. <a href="${uploadResponse.url}">Click here to view online.</a></p>`,
          attachment: [{ filename: "paystub.png", data: Buffer.from(image) }],
        });
        emailSent = true;
        console.log(`Paystub email sent: ${user.name} (${userId})`);
      } catch (emailError) {
        const message =
          emailError instanceof Error ? emailError.message : String(emailError);
        console.error(
          `Paystub email failed: ${user.name} (${userId}) - ${message.slice(0, 300)}`,
        );
      }

      results.push({
        name: week.user.name,
        gross,
        url: uploadResponse.url,
        emailSent,
      });
      activeUser = null;
    }

    console.log(`Weekly reception paystubs completed: ${results.length}`);
    return res.json({ success: true, processed: results });
  } catch (error: any) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      activeUser
        ? `Paystub failed: ${activeUser.name} (${activeUser.id}) - ${message.slice(0, 300)}`
        : `Weekly paystub batch failed: ${message.slice(0, 300)}`,
    );
    return res.status(500).json({ message: error.message });
  }
};
const formatDate = (d: Date) => d.toISOString().split("T")[0];
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const sendZoePaystub = async (req: Request, res: Response) => {
  try {
    const artistName = "Zoe";
    const hourlyRate = 12.5;
    const commRate = 0.1; // 10%
    const commPercent = commRate * 100;

    // 1. Date Range Setup (Entire Previous Month)
    const startOfPreviousMonth = dayjs().subtract(1, "month").startOf("month");
    const endOfPreviousMonth = dayjs().subtract(1, "month").endOf("month");

    const fromDate = startOfPreviousMonth.toDate();
    const toDate = endOfPreviousMonth.toDate();
    const paystubMonth = startOfPreviousMonth.month() + 1; // 1 = Jan, 10 = Oct, etc.

    const periodStr = `${startOfPreviousMonth.format("MMM DD, YYYY")} - ${endOfPreviousMonth.format("MMM DD, YYYY")}`;
    const dailyLogs: any[] = [];
    let cursor = new Date(fromDate);

    while (cursor <= toDate) {
      const formatted = dayjs(cursor).format("MMDDYYYY");
      let dayPiercingTotal = 0;
      let dayServiceTotal = 0;
      let dayJewelry = 0;
      let daySaline = 0;
      let dayTips = 0;
      let dayHours = 0;

      try {
        const salesRes = await axios.post(
          "https://hyperinkersform.com/api/fetching",
          { endDate: formatted },
        );
        const items = salesRes.data?.data || [];
        await delay(500);
        const promoRes = await axios.post(
          `https://hyperinkersform.com/api/fetching/promotion`,
          { endDate: formatted },
        );
        const promoData = promoRes.data?.data || {};

        const artistItems = items.filter(
          (i: any) =>
            i.artist?.toLowerCase() === artistName.toLowerCase() &&
            (i.status?.toLowerCase() === "paid" ||
              i.status?.toLowerCase() === "done"),
        );

        if (artistItems.length > 0) {
          const trackingIds = artistItems
            .map((i: any) => i.tracking_payment_id)
            .filter((id: string) => !!id);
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

            if (fullName.includes("*")) {
              dayServiceTotal += price;
            } else {
              dayPiercingTotal += price; // Track regular piercing price for store contribution
            }

            dayJewelry += Number(i?.priceJewelry) || 0;
            daySaline += Number(i?.priceSaline) || 0;
            dayTips += Number(i?.tip) || 0;
          });

          const clockInStr =
            promoData["Zoe"]?.fullTimestamp || promoData["Zoe"];
          const lastPayment = sortedPayments[sortedPayments.length - 1];
          const clockOutTime = lastPayment?.createdAt;

          if (clockInStr && clockOutTime) {
            const diffMinutes = dayjs(clockOutTime).diff(
              dayjs(clockInStr),
              "minute",
            );
            dayHours =
              diffMinutes > 0 ? Number((diffMinutes / 60).toFixed(2)) : 0.5;
          }
        }
      } catch (err) {
        console.error(`Fetch failed for ${formatted}:`, err);
      }

      dailyLogs.push({
        date: dayjs(cursor).format("MMM DD, YYYY"),
        hrs: dayHours,
        jewelry: dayJewelry,
        saline: daySaline,
        piercingPrice: dayPiercingTotal,
        servicePrice: dayServiceTotal,
        tips: dayTips,
      });

      cursor.setDate(cursor.getDate() + 1);
    }

    // 2. Calculations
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

    const jewelryComm = totalJ * commRate;
    const salineComm = totalS * commRate;
    const serviceComm = totalService * commRate;

    const totalCommission = jewelryComm + salineComm + serviceComm;
    const netPay = laborPay + totalCommission + totalTips;
    const totalWorkDays = dailyLogs.filter(
      (d) =>
        d.hrs > 0 || d.tips > 0 || d.servicePrice > 0 || d.piercingPrice > 0,
    ).length;

    // 3. HTML Content
    const htmlContent = `
    <html>
      <head>
        <style>
          @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
          body { font-family: 'Inter', sans-serif; color: #1a1a1a; margin: 0; padding: 40px; background: #fff; }
          .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #f0f0f0; padding-bottom: 20px; }
          .company-info h1 { margin: 0; font-size: 22px; font-weight: 800; color: #000; letter-spacing: -0.5px; }
          .company-info p { margin: 4px 0; font-size: 11px; color: #666; text-transform: uppercase; letter-spacing: 0.5px; }
          .summary-box { text-align: center; }
          .summary-box small { display: block; font-weight: 700; color: #aaa; font-size: 9px; margin-bottom: 4px; text-transform: uppercase; }
          .summary-box span { font-size: 22px; font-weight: 700; color: #000; }
          .grey-bar { background: #333; color: white; padding: 10px 15px; font-size: 9px; font-weight: 700; text-transform: uppercase; display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; margin-top: 30px; border-radius: 4px 4px 0 0; }
          .info-row { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; padding: 15px; border: 1px solid #eee; border-top: none; font-size: 12px; margin-bottom: 30px; border-radius: 0 0 4px 4px; }
          table { width: 100%; border-collapse: collapse; border: 1px solid #eee; }
          th { background: #f8f9fa; font-size: 9px; padding: 12px 8px; text-align: left; border-bottom: 1px solid #eee; color: #888; text-transform: uppercase; }
          td { padding: 10px 8px; font-size: 11px; border-bottom: 1px solid #f4f4f4; color: #444; }
          .bold-total { font-weight: 700; color: #000; text-align: right; }
          .footer-totals { display: flex; justify-content: flex-end; padding: 25px; background: #fcfcfc; border: 1px solid #eee; border-top: none; border-radius: 0 0 4px 4px; }
          .total-item { margin-left: 60px; text-align: center; }
          .total-item small { display: block; font-weight: 700; color: #aaa; font-size: 9px; text-transform: uppercase; margin-bottom: 5px; }
          .total-item span { font-size: 18px; font-weight: 700; color: #000; }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="company-info">
            <h1>HYPER INKER STUDIO</h1>
            <p>8045 Callaghan Rd, San Antonio, TX 78230</p>
            <p><strong>Date:</strong> ${dayjs().format("MMM DD, YYYY")}</p>
          </div>
          <div class="summary-box"><small>Gross Payout</small><span>$${netPay.toFixed(2)}</span></div>
        </div>

        <div class="grey-bar">
          <div>Employee</div><div>Rate</div><div>Status</div><div>Pay Period</div>
        </div>
        <div class="info-row">
          <div><strong>${artistName}</strong></div>
          <div>$${hourlyRate.toFixed(2)}/hr + ${commPercent}% Comm</div>
          <div>Active</div>
          <div>${periodStr}</div>
        </div>

        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Hours</th>
              <th>Jewelry</th>
              <th>Saline</th>
              <th>Piercing</th>
              <th>Service</th>
              <th>Tips</th> 
              <th style="text-align:right">Daily Gross</th>
            </tr>
          </thead>
          <tbody>
            ${dailyLogs
              .map((d) => {
                const dLabor = d.hrs * hourlyRate;
                const dComm =
                  (d.jewelry + d.saline + d.servicePrice) * commRate;
                const dTotal = dLabor + dComm + d.tips;
                return `
              <tr>
                <td>${d.date}</td>
                <td>${d.hrs}h ($${dLabor.toFixed(2)})</td>
                <td>$${d.jewelry.toFixed(2)}</td>                 <td>$${d.saline.toFixed(2)}</td>
                <td>$${d.piercingPrice.toFixed(2)}</td>                 <td>$${d.servicePrice.toFixed(2)}</td>
                <td style="color: #2e7d32;">$${d.tips.toFixed(2)}</td>                  <td class="bold-total">$${dTotal.toFixed(2)}</td>
              </tr>`;
              })
              .join("")}
          </tbody>
          <tfoot>
            <tr>
              <td style="text-align:right;">TOTALS:</td>
              <td>$${laborPay.toFixed(2)}</td>
              <td>$${jewelryComm.toFixed(2)}</td>
              <td>$${salineComm.toFixed(2)}</td>
              <td>$${totalPiercing.toFixed(2)} (0%)</td>
              <td>$${serviceComm.toFixed(2)}</td>
              <td>$${totalTips.toFixed(2)}</td> 
              <td class="bold-total">$${netPay.toFixed(2)}</td>
            </tr>
          </tfoot>
        </table>

        <div class="footer-totals">
          <div class="total-item">
            <small>Total Work Days</small>
            <span>${totalWorkDays} Days</span>
          </div>
          <div class="total-item"><small>Tips (100%)</small><span>$${totalTips.toFixed(2)}</span></div>
          <div class="total-item"><small>Commissions</small><span>$${totalCommission.toFixed(2)}</span></div>
          <div class="total-item"><small>Gross Payout</small><span>$${netPay.toFixed(2)}</span></div>
        </div>
      </body>
    </html>`;

    // 4. Puppeteer Rendering & Upload
    const browser = await puppeteer.launch({ args: ["--no-sandbox"] });
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 1600, deviceScaleFactor: 2 });
    await page.setContent(htmlContent);
    const imageBuffer = await page.screenshot({ type: "png", fullPage: true });
    await browser.close();

    const upload = await imageKit.upload({
      file: Buffer.from(imageBuffer),
      fileName: `zoe_paystub_${dayjs().format("YYYYMMDD")}.png`,
      folder: "/zoe-paystubs",
    });

    // 5. Store in Prisma with full contribution tracking and paystub_month
    await prisma.paystub.create({
      data: {
        userId: String(req.query.userId),
        imageUrl: upload.url,
        name: artistName,
        cash: 0,
        card: 0,
        total: totalJ + totalS + totalService + totalPiercing,
        startDate: fromDate,
        endDate: toDate,
        grossAmount: netPay,
        paystub_month: paystubMonth,

        // Gross contribution breakdown for Zoe (now tracking piercing_piercing)
        piercing_saline: totalS,
        piercing_jewlery: totalJ,
        piercing_piercing: totalPiercing,
        piercing_service: totalService,
      },
    });

    return res.json({
      success: true,
      imageUrl: upload.url,
      netPay: netPay.toFixed(2),
    });
  } catch (error: any) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
};
export const generateZoePaystubData = async (req: Request, res: Response) => {
  try {
    const { start_date, end_date, userId } = req.body;

    // 1. Zoe's Specific Configuration
    const artistName = "Zoe";
    const hourlyRate = 13.5;
    const jewelryCommRate = 0.2; // 20% on Jewelry
    const serviceCommRate = 0.1; // 10% on Service
    const salineCommRate = 0.1; // 10% on Saline

    const fromDate = dayjs(start_date).toDate();
    const toDate = dayjs(end_date).toDate();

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
        dayHours = 0;

      try {
        const [salesRes, promoRes] = await Promise.all([
          axios.post("https://hyperinkersform.com/api/fetching", {
            endDate: formatted,
          }),
          axios.post("https://hyperinkersform.com/api/fetching/promotion", {
            endDate: formatted,
          }),
        ]);

        const items = salesRes.data?.data || [];
        const promoData = promoRes.data?.data || {};

        const artistItems = items.filter(
          (i: any) =>
            i.artist?.toLowerCase() === artistName.toLowerCase() &&
            ["paid", "done"].includes(i.status?.toLowerCase()),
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

            if (fullName.includes("*")) {
              dayServiceTotal += price;
            } else {
              dayPiercingTotal += price;
            }

            dayJewelry += Number(i?.priceJewelry) || 0;
            daySaline += Number(i?.priceSaline) || 0;
            dayTips += Number(i?.tip) || 0;
          });

          const clockInStr =
            promoData["Zoe"]?.fullTimestamp || promoData["Zoe"];
          const lastPayment = sortedPayments[sortedPayments.length - 1];
          const clockOutTime = lastPayment?.createdAt;

          if (clockInStr && clockOutTime) {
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
        console.error(`Fetch failed for ${formatted}:`, err);
      }

      const dLabor = dayHours * hourlyRate;
      const dComm =
        dayJewelry * jewelryCommRate +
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

    const jewelryComm = totalJ * jewelryCommRate;
    const serviceComm = totalService * serviceCommRate;
    const salineComm = totalS * salineCommRate;
    const totalCommission = jewelryComm + serviceComm + salineComm;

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
        createTime: {
          gte: fromDate,
          lte: toDate,
        },
      },
    });

    // 5. KPI Historical Peak Analysis & % KPI Calculations
    const twelveMonthsAgo = dayjs(fromDate).subtract(1, "month").toDate();
    const pastPaystubs = await prisma.paystub.findMany({
      where: {
        name: { equals: artistName, mode: "insensitive" },
        createdAt: { gte: twelveMonthsAgo },
        startDate: { lt: fromDate },
      },
    });

    // --- Piercing + Service Peak Analysis ---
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
        piercingServiceBonus = 200.0;
        piercingServiceRemaining = 0;
      } else {
        piercingServiceRemaining =
          maxPastPiercingService - currentPiercingServiceTotal;
      }
    } else {
      piercingServiceBonus = currentPiercingServiceTotal > 0 ? 200.0 : 0;
    }

    // --- Jewelry Peak Analysis ---
    const maxPastJewelry = pastPaystubs.reduce((max, stub) => {
      return Math.max(max, stub.piercing_jewlery || 0);
    }, 0);

    let jewelryBonus = 0;
    let jewelryKpiPercentage = 100;
    let jewelryRemaining = 0;

    if (maxPastJewelry > 0) {
      jewelryKpiPercentage = (totalJ / maxPastJewelry) * 100;
      if (totalJ > maxPastJewelry) {
        jewelryBonus = 200.0;
        jewelryRemaining = 0;
      } else {
        jewelryRemaining = maxPastJewelry - totalJ;
      }
    } else {
      jewelryBonus = totalJ > 0 ? 200.0 : 0;
    }

    // Review Bonus ($3 per 5-star review)
    const reviewBonus = totalFiveStarReviews * 3.0;

    const netPay =
      laborPay +
      totalCommission +
      totalTips +
      piercingServiceBonus +
      jewelryBonus +
      reviewBonus;
    const totalWorkDays = dailyLogs.filter((d) => d.subtotal > 0).length;

    // 6. Return structured JSON for Expo
    return res.json({
      success: true,
      artist: {
        name: artistName,
        hourlyRate,
        commRates: { jewelry: 20, service: 10, saline: 10 },
      },
      period: {
        formatted: `${dayjs(fromDate).format("MMM DD")} - ${dayjs(toDate).format("MMM DD, YYYY")}`,
      },
      stats: {
        totalHours: totalHours.toFixed(2),
        laborPay,
        totalCommission,
        breakdown: { jewelryComm, serviceComm, salineComm },
        totalTips,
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
      dailyLogs: dailyLogs.filter((d) => d.subtotal > 0),
    });
  } catch (error: any) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
};
export const sendArtistPaystub = async (req: Request, res: Response) => {
  try {
    const artistName = (req.query.artist_name as string) || "Zoe";
    const isHourlyPaid = String(req.query.is_hourly_paid) === "true";
    const hourlyRate = parseFloat(req.query.hourly_rate as string) || 35.0;
    const targetEmail = (req.query.email as string) || "canhducc@gmail.com";
    const commRate = 0.5;
    const commPercent = commRate * 100;

    // 1. Date Range Setup (Entire Previous Month)
    const startOfPreviousMonth = dayjs().subtract(1, "month").startOf("month");
    const endOfPreviousMonth = dayjs().subtract(1, "month").endOf("month");

    const fromDate = startOfPreviousMonth.toDate();
    const toDate = endOfPreviousMonth.toDate();
    const paystubMonth = startOfPreviousMonth.month() + 1; // 1 = Jan, 9 = Sep, etc.

    const periodStr = `${startOfPreviousMonth.format("MMM DD, YYYY")} - ${endOfPreviousMonth.format("MMM DD, YYYY")}`;

    const dailyLogs: any[] = [];
    let cursor = new Date(fromDate);

    while (cursor <= toDate) {
      const formatted = dayjs(cursor).format("MMDDYYYY");
      let dayPiercingTotal = 0;
      let dayServiceTotal = 0;
      let dayJewelry = 0;
      let daySaline = 0;
      let dayTips = 0;
      let dayHours = 0;
      let dayCash = 0;
      let dayCard = 0;
      try {
        const response = await axios.post(
          "https://hyperinkersform.com/api/fetching",
          { endDate: formatted },
        );
        const items = response.data?.data || [];

        const artistItems = items.filter(
          (i: any) =>
            i.artist?.toLowerCase() === artistName.toLowerCase() &&
            (i.status?.toLowerCase() === "paid" ||
              i.status?.toLowerCase() === "done") &&
            (i.color ?? "piercing") === "piercing",
        );

        if (artistItems.length > 0) {
          artistItems.forEach((i: any) => {
            const fullName = `${i?.firstName} ${i?.lastName}`;
            const price = i?.price || 0;
            let recordCash = i?.cash ?? 0;
            const recordCard = i?.card ?? 0;

            if (typeof fullName === "string" && fullName.includes("*")) {
              dayServiceTotal += price;
            } else {
              dayPiercingTotal += price;
            }
            const pJewelry = i?.priceJewelry || 0;
            const pSaline = i?.priceSaline || 0;
            dayJewelry += pJewelry;
            daySaline += pSaline;
            dayTips += i?.tip || 0;
            if (recordCash + recordCard === 0) {
              recordCash += pJewelry + pSaline + price;
            }
            if (i?.paid_by?.includes("card")) {
              dayCard += recordCard;
            }
            if (i?.paid_by?.includes("cash")) {
              dayCash += recordCash;
            }
            if (recordCash + recordCard > price + pJewelry + pSaline) {
              const { signature, parentSignature, ...logData } = i;
              console.warn("Mismatch detected for record:", logData);
            }
          });

          const timestamps = artistItems
            .map((i: any) => dayjs(i.signedDate).valueOf())
            .filter((t: number) => !isNaN(t));
          if (timestamps.length > 1) {
            dayHours = Number(
              (
                dayjs(Math.max(...timestamps)).diff(
                  dayjs(Math.min(...timestamps)),
                  "minute",
                ) / 60
              ).toFixed(2),
            );
          } else if (timestamps.length === 1) {
            dayHours = 0.5;
          }
        }
      } catch (err) {
        console.error(`Fetch failed for ${formatted}: ${err}`);
      }

      dailyLogs.push({
        date: dayjs(cursor).format("MMM DD, YYYY"),
        hrs: dayHours,
        jewelry: dayJewelry,
        saline: daySaline,
        piercingPrice: dayPiercingTotal,
        servicePrice: dayServiceTotal,
        tips: dayTips,
        cash: dayCash,
        card: dayCard,
        totalSales: dayCash + dayCard,
      });
      cursor.setDate(cursor.getDate() + 1);
    }

    // 4. Aggregate Totals
    const totalCash = dailyLogs.reduce((acc, d) => acc + d.cash, 0);
    const totalCard = dailyLogs.reduce((acc, d) => acc + d.card, 0);
    const totalSalesVolume = totalCash + totalCard;
    const totalHours = dailyLogs.reduce((acc, d) => acc + d.hrs, 0);
    const totalJ = dailyLogs.reduce((acc, d) => acc + d.jewelry, 0);
    const totalS = dailyLogs.reduce((acc, d) => acc + d.saline, 0);
    const totalPiercing = dailyLogs.reduce(
      (acc, d) => acc + d.piercingPrice,
      0,
    );
    const totalService = dailyLogs.reduce((acc, d) => acc + d.servicePrice, 0);
    const totalTips = dailyLogs.reduce((acc, d) => acc + d.tips, 0);

    const laborPay = isHourlyPaid ? totalHours * hourlyRate : 0;
    const piercingComm = isHourlyPaid ? 0 : totalPiercing * commRate;
    const serviceComm = totalService * commRate;
    const jewelryComm = totalJ * commRate;
    const salineComm = totalS * commRate;

    const netPay =
      laborPay +
      piercingComm +
      serviceComm +
      jewelryComm +
      salineComm +
      totalTips;
    const totalWorkDays = dailyLogs.filter(
      (d) =>
        d.hrs > 0 ||
        d.piercingPrice > 0 ||
        d.servicePrice > 0 ||
        d.jewelry > 0 ||
        d.saline > 0 ||
        d.tips > 0,
    ).length;

    // 5. Build HTML Content
    const htmlContent = `
    <html>
      <head>
        <style>
          @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
          body { font-family: 'Inter', sans-serif; color: #1a1a1a; margin: 0; padding: 40px; background: #fff; }
          .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #f0f0f0; padding-bottom: 20px; }
          .company-info h1 { margin: 0; font-size: 22px; font-weight: 800; color: #000; letter-spacing: -0.5px; }
          .company-info p { margin: 4px 0; font-size: 11px; color: #666; text-transform: uppercase; letter-spacing: 0.5px; }
          .summary-box { text-align: center; }
          .summary-box small { display: block; font-weight: 700; color: #aaa; font-size: 9px; margin-bottom: 4px; text-transform: uppercase; }
          .summary-box span { font-size: 22px; font-weight: 700; color: #000; }
          .grey-bar { background: #333; color: white; padding: 10px 15px; font-size: 9px; font-weight: 700; text-transform: uppercase; display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; margin-top: 30px; border-radius: 4px 4px 0 0; }
          .info-row { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; padding: 15px; border: 1px solid #eee; border-top: none; font-size: 12px; margin-bottom: 30px; border-radius: 0 0 4px 4px; }
          table { width: 100%; border-collapse: collapse; border: 1px solid #eee; }
          th { background: #f8f9fa; font-size: 9px; padding: 12px 8px; text-align: left; border-bottom: 1px solid #eee; color: #888; text-transform: uppercase; }
          td { padding: 10px 8px; font-size: 11px; border-bottom: 1px solid #f4f4f4; color: #444; }
          .bold-total { font-weight: 700; color: #000; text-align: right; }
          .footer-totals { display: flex; justify-content: flex-end; padding: 25px; background: #fcfcfc; border: 1px solid #eee; border-top: none; border-radius: 0 0 4px 4px; }
          .total-item { margin-left: 60px; text-align: center; }
          .total-item small { display: block; font-weight: 700; color: #aaa; font-size: 9px; text-transform: uppercase; margin-bottom: 5px; }
          .total-item span { font-size: 18px; font-weight: 700; color: #000; }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="company-info">
            <h1>HYPER INKER STUDIO</h1>
            <p>8045 Callaghan Rd, San Antonio, TX 78230</p>
            <p><strong>Date:</strong> ${dayjs().format("MMM DD, YYYY")}</p>
          </div>
          <div class="summary-box"><small>Gross Payout</small><span>$${netPay.toFixed(2)}</span></div>
        </div>

        <div class="grey-bar">
          <div>Employee</div><div>Rate</div><div>Status</div><div>Pay Period</div>
        </div>
        <div class="info-row">
          <div><strong>${artistName}</strong></div>
          <div>${isHourlyPaid ? `$${hourlyRate}/hr` : `${commPercent}% Comm`}</div>
          <div>Active</div>
          <div>${periodStr}</div>
        </div>

        <table>
          <thead>
            <tr>
              <th>Date</th>
              ${isHourlyPaid ? `<th>Hours</th>` : ""}
              <th>Jewelry</th>
              <th>Saline</th>
              <th>Piercing</th>
              <th>Service</th>
              <th>Tips</th> <th style="text-align:right">Daily Gross</th>
            </tr>
          </thead>
          <tbody>
            ${dailyLogs
              .map((d) => {
                const dLabor = isHourlyPaid ? d.hrs * hourlyRate : 0;
                const dTotal =
                  dLabor +
                  (d.jewelry +
                    d.saline +
                    d.servicePrice +
                    (isHourlyPaid ? 0 : d.piercingPrice)) *
                    commRate +
                  d.tips;
                return `
                <tr>
                  <td>${d.date}</td>${isHourlyPaid ? `<td>${d.hrs}h</td>` : ""}
                  <td>$${d.jewelry.toFixed(2)}</td>                   <td>$${d.saline.toFixed(2)}</td>
                  <td>$${d.piercingPrice.toFixed(2)}</td>                   <td>$${d.servicePrice.toFixed(2)}</td>
                  <td style="color: #2e7d32;">$${d.tips.toFixed(2)}</td> <td class="bold-total">$${dTotal.toFixed(2)}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
          <tfoot>
            <tr>
              <td style="text-align:right;">TOTALS:</td>
              ${isHourlyPaid ? `<td>$${laborPay.toFixed(2)}</td>` : ""}
              <td>$${jewelryComm.toFixed(2)}</td>
              <td>$${salineComm.toFixed(2)}</td>
              <td>$${piercingComm.toFixed(2)}</td>
              <td>$${serviceComm.toFixed(2)}</td>
              <td>$${totalTips.toFixed(2)}</td> <td class="bold-total">$${netPay.toFixed(2)}</td>
            </tr>
          </tfoot>
        </table>

        <div class="footer-totals">
          <div class="total-item">
            <small>Total Work Days</small>
            <span>${totalWorkDays} Days</span>
          </div>
          <div class="total-item"><small>Tips (100%)</small><span>$${totalTips.toFixed(2)}</span></div>
          <div class="total-item"><small>Commissions</small><span>$${(piercingComm + serviceComm + jewelryComm + salineComm).toFixed(2)}</span></div>
          <div class="total-item"><small>Gross Payout</small><span>$${netPay.toFixed(2)}</span></div>
        </div>
      </body>
    </html>`;

    // 6. Image Generation & Upload to ImageKit
    const browser = await puppeteer.launch({ args: ["--no-sandbox"] });
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 1600, deviceScaleFactor: 2 });
    await page.setContent(htmlContent);
    const imageBuffer = await page.screenshot({ type: "png", fullPage: true });
    await browser.close();

    const upload = await imageKit.upload({
      file: Buffer.from(imageBuffer),
      fileName: `paystub_${artistName}_${dayjs().format("YYYYMMDD")}.png`,
      folder: "/artist-paystubs",
    });

    // 7. Store in Prisma with contribution totals & paystub_month
    await prisma.paystub.create({
      data: {
        userId: String(req.query.userId),
        imageUrl: upload.url,
        name: artistName,
        cash: totalCash,
        card: totalCard,
        total: totalSalesVolume,
        startDate: fromDate,
        endDate: toDate,
        grossAmount: netPay,
        paystub_month: paystubMonth,

        // Store contribution breakdown
        piercing_saline: totalS,
        piercing_jewlery: totalJ,
        piercing_piercing: totalPiercing,
        piercing_service: totalService,
      },
    });

    return res.json({
      success: true,
      imageUrl: upload.url,
      name: artistName,
      cash: totalCash,
      card: totalCard,
      total: totalSalesVolume,
      startDate: fromDate,
      endDate: toDate,
      grossAmount: netPay,
      paystub_month: paystubMonth,
    });
  } catch (error: any) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
};

export const generateYenPaystubData = async (req: Request, res: Response) => {
  try {
    const { start_date, end_date } = req.body;

    // Yen's Configuration (Defaults based on your logic)
    const artistName = "Yen";
    const isHourlyPaid = false; // Set to true if Yen is hourly
    const hourlyRate = 35.0;
    const commRate = 0.5; // 50% commission

    const fromDate = dayjs(start_date).toDate();
    const toDate = dayjs(end_date).toDate();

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
        const response = await axios.post(
          "https://hyperinkersform.com/api/fetching",
          { endDate: formatted },
        );
        const items = response.data?.data || [];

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
        console.error(`Fetch failed for ${formatted}:`, err);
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
  } catch (error: any) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
};
export const sendAllArtistPaystubs = async (req: Request, res: Response) => {
  try {
    const arrayArtistNeedToHavePaystub = [
      // { name: "Pablo", commission: 0.55 },
      { name: "Navei", commission: 0.55 },
      // { name: "Jackie", commission: 0.55 },
      { name: "Tai", commission: 0.55 },
      { name: "Christian", commission: 0.5 },
      { name: "Eriq R Martinez", commission: 0.55 },
      { name: "Tom", commission: 0.5 },
      { name: "Genesis", commission: 0.5 },
    ];

    // 1. Get IDs of appointments booked by the specific receptionists
    const bookedAppointments = await prisma.appointment.findMany({
      where: {
        assignedById: {
          in: [
            "6a0c3e58-d4e4-4f32-8585-9fbb81b08417",
            "bab24c5b-ec93-4386-bdfb-7b0e1f25eb7f",
          ],
        },
      },
      select: { id: true, customerName: true },
    });
    const bookedIds = bookedAppointments.map((a) => a.id);

    const now = new Date();
    now.setDate(now.getDate() - 2);
    const formatDate = (date: Date) => dayjs(date).format("MMM DD, YYYY");

    // Date Range Logic
    const dayOfWeek = now.getDay();
    const toDate = new Date(now);
    toDate.setDate(now.getDate() - dayOfWeek - 1);
    const fromDate = new Date(toDate);
    fromDate.setDate(toDate.getDate() - 13);
    const periodStr = `${formatDate(fromDate)} - ${formatDate(toDate)}`;

    // --- STEP 1: FETCH DATA ONCE ---
    const apiDataCache = new Map<string, any[]>();
    let fetchCursor = new Date(fromDate);
    while (fetchCursor <= toDate) {
      const formatted = dayjs(fetchCursor).format("MMDDYYYY");
      try {
        const response = await axios.post(
          "https://hyperinkersform.com/api/fetching",
          { endDate: formatted },
        );
        apiDataCache.set(formatted, response.data?.data || []);
      } catch (err) {
        apiDataCache.set(formatted, []);
      }
      fetchCursor.setDate(fetchCursor.getDate() + 1);
    }

    const processedArtists = [];

    // --- STEP 2: LOOP THROUGH ARTISTS ---
    for (const artistObj of arrayArtistNeedToHavePaystub) {
      const artistName = artistObj.name;
      const commRate = artistObj.commission;

      const user = await prisma.user.findFirst({ where: { name: artistName } });
      const dailyLogs: any[] = [];
      const bookingFeeDetails: any[] = []; // Track 0.5% fee items here

      let logCursor = new Date(fromDate);

      while (logCursor <= toDate) {
        const dateKey = dayjs(logCursor).format("MMDDYYYY");
        const items = apiDataCache.get(dateKey) || [];

        const artistItems = items.filter(
          (i) =>
            i.artist?.toLowerCase() === artistName.toLowerCase() &&
            (i.status?.toLowerCase() === "paid" ||
              i.status?.toLowerCase() === "done"),
        );

        let dayPaidMoney = 0;
        let dayDeposit = 0;
        let dayTips = 0;

        artistItems.forEach((i: any) => {
          const volume =
            (parseFloat(i?.paid_money) || 0) +
            (i?.deposit_has_been_used !== false
              ? parseFloat(i?.deposit) || 0
              : 0);

          dayPaidMoney += parseFloat(i?.paid_money) || 0;
          dayDeposit +=
            i?.deposit_has_been_used === false
              ? 0
              : parseFloat(i?.deposit) || 0;
          dayTips += parseFloat(i?.tip) || 0;

          // ✨ NEW: Check if this was a booked appointment
          if (bookedIds.includes(i.appointment_id)) {
            bookingFeeDetails.push({
              date: formatDate(logCursor),
              customer: i?.firstName + " " + i?.lastName,
              volume: volume,
              fee: volume * 0.005, // 0.5%
            });
          }
        });

        const dailyComm = (dayPaidMoney + dayDeposit) * commRate;
        dailyLogs.push({
          date: formatDate(logCursor),
          paidMoney: dayPaidMoney,
          deposit: dayDeposit,
          commission: dailyComm,
          tips: dayTips,
          subtotal: dailyComm + dayTips,
        });
        logCursor.setDate(logCursor.getDate() + 1);
      }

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
      // Your original HTML (Variables mapped to the current artist in the loop)
      const htmlContent = `
<html>
  <head>
    <style>
      @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');
      
      body { 
        font-family: 'Inter', sans-serif; 
        color: #1a1a1a; 
        margin: 0; 
        padding: 40px; 
        background: #f4f4f4; 
      }

      .container { 
        max-width: 900px; 
        margin: auto; 
        background: #fff; 
        padding: 50px; 
        border: 1px solid #ddd;
        box-shadow: 0 4px 10px rgba(0,0,0,0.05);
      }
      
      /* Header Section */
      .header { 
        display: flex; 
        justify-content: space-between; 
        align-items: flex-start; 
        border-bottom: 4px solid #000; 
        padding-bottom: 20px; 
      }
      
      .company-info h1 { 
        margin: 0; 
        font-size: 24px; 
        font-weight: 800; 
        letter-spacing: -1px; 
      }
      
      .company-info p { 
        margin: 3px 0; 
        font-size: 11px; 
        color: #555; 
        text-transform: uppercase; 
        letter-spacing: 0.5px;
      }
      
      /* Meta Information Strip */
      .meta-strip { 
        display: grid; 
        grid-template-columns: repeat(3, 1fr); 
        gap: 20px; 
        margin: 30px 0; 
        padding: 15px; 
        background: #f9f9f9; 
        border: 1px solid #eee;
        border-radius: 4px;
      }
      
      .meta-item small { 
        display: block; 
        font-size: 9px; 
        color: #888; 
        text-transform: uppercase; 
        font-weight: 700; 
        margin-bottom: 4px; 
      }
      
      .meta-item span { 
        font-size: 14px; 
        font-weight: 700; 
        color: #1a1a1a;
      }
      
      .comm-highlight { 
        color: #2e7d32 !important; 
      }

      /* Tables */
      table { 
        width: 100%; 
        border-collapse: collapse; 
        margin-top: 10px;
      }
      
      th { 
        text-align: left; 
        font-size: 10px; 
        color: #888; 
        text-transform: uppercase; 
        padding: 12px 10px; 
        border-bottom: 2px solid #eee; 
        letter-spacing: 0.5px;
      }
      
      td { 
        padding: 12px 10px; 
        font-size: 12px; 
        border-bottom: 1px solid #f2f2f2; 
        color: #333;
      }

      .num { 
        font-variant-numeric: tabular-nums;
        font-weight: 500; 
      }

      /* Booking Fee Specific Table */
      .booking-fee-table { 
        margin-top: 10px; 
        border: 1px solid #fee2e2; 
      }
      
      .booking-fee-table th { 
        background: #fef2f2; 
        color: #991b1b; 
        border-bottom: 1px solid #fee2e2;
      }

      .fee-text { 
        color: #dc2626; 
        font-weight: 600; 
      }
      
      /* Footer Section (Right Aligned) */
      .footer { 
        margin-top: 50px; 
        display: flex; 
        justify-content: flex-end; 
      }

      .footer-table { 
        width: 350px; 
      }

      .footer-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 6px 0;
      }

      .vol-label { font-size: 12px; color: #666; font-weight: 500; }
      .vol-val { font-size: 13px; color: #1a1a1a; font-weight: 600; }

      .fee-row {
        border-top: 1px solid #eee;
        margin-top: 4px;
        padding-top: 4px;
      }

      .fee-label { 
        font-size: 11px; 
        color: #999; 
        font-weight: 500;
        text-transform: uppercase;
      }

      .fee-val { 
        font-size: 13px; 
        color: #999; 
        font-weight: 500; 
      }

      .total-row { 
        margin-top: 15px; 
        padding: 15px 10px; 
        background: #1a1a1a;
        color: #fff;
        border-radius: 4px;
      }
      
      .total-label { font-size: 16px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; }
      .total-val { font-size: 28px; font-weight: 800; }
    </style>
  </head>
  <body>
    <div class="container">
      <div class="header">
        <div class="company-info">
          <h1>HYPER INKER STUDIO</h1>
          <p>8045 Callaghan Rd, San Antonio, TX 78230</p>
          <p><strong>Date:</strong> ${formatDate(now)}</p>
        </div>
      </div>

      <div class="meta-strip">
        <div class="meta-item">
          <small>Artist Name</small>
          <span>${artistName}</span>
        </div>
        <div class="meta-item">
          <small>Period</small>
          <span>${periodStr}</span>
        </div>
        <div class="meta-item">
          <small>Commission Structure</small>
          <span class="comm-highlight">${(commRate * 100).toFixed(0)}%</span>
        </div>
      </div>

      <table>
        <thead>
          <tr>
            <th>Service Date</th>
            <th>Tattoo Sale</th>
            <th>(Deposit)</th>
            <th>Commission</th>
            <th>Tips</th>
            <th style="text-align:right">Daily Net</th>
          </tr>
        </thead>
        <tbody>
          ${dailyLogs
            .map(
              (d) => `
            <tr>
              <td>${d.date}</td>
              <td class="num">$${d.paidMoney.toFixed(2)}</td>
              <td class="num">$${d.deposit.toFixed(2)}</td>
              <td class="num" style="color:#2e7d32; font-weight:600;">$${d.commission.toFixed(2)}</td>
              <td class="num">$${d.tips.toFixed(2)}</td>
              <td class="num" style="text-align:right; font-weight:700;">$${d.subtotal.toFixed(2)}</td>
            </tr>
          `,
            )
            .join("")}
        </tbody>
      </table>

      ${
        bookingFeeDetails.length > 0
          ? `
        <h3 style="margin-top:40px; font-size:14px; color:#991b1b;">BOOKING FEE DEDUCTIONS (0.5%)</h3>
        <table class="booking-fee-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Customer</th>
              <th>Price</th>
              <th style="text-align:right">Fee (0.5%)</th>
            </tr>
          </thead>
          <tbody>
            ${bookingFeeDetails
              .map(
                (f) => `
              <tr>
                <td>${f.date}</td>
                <td>${f.customer}</td>
                <td>$${f.volume.toFixed(2)}</td>
                <td style="text-align:right" class="fee-text">-$${f.fee.toFixed(2)}</td>
              </tr>
            `,
              )
              .join("")}
          </tbody>
        </table>
      `
          : ""
      }

      <div class="footer">
        <div class="footer-table">
          <div class="footer-row">
            <span class="vol-label">Total Tips (100% Artist):</span>
            <span class="vol-val">$${totalTips.toFixed(2)}</span>
          </div>
          
          <div class="footer-row">
            <span class="vol-label">Gross Commission:</span>
            <span class="vol-val">$${totalCommission.toFixed(2)}</span>
          </div>

          <div class="footer-row fee-row">
            <span class="fee-label">Booking Fee (0.5%):</span>
            <span class="fee-val">-$${totalBookingFees.toFixed(2)}</span>
          </div>

          <div class="footer-row total-row">
            <span class="total-label">Total Payout</span>
            <span class="total-val">$${netPay.toFixed(2)}</span>
          </div>
        </div>
      </div>
    </div>
  </body>
</html>`;

      // --- STEP 3: PUPPETEER & UPLOAD ---
      const browser = await puppeteer.launch({ args: ["--no-sandbox"] });
      const page = await browser.newPage();
      await page.setViewport({
        width: 1000,
        height: 1200,
        deviceScaleFactor: 2,
      });
      await page.setContent(htmlContent);
      const imageBuffer = await page.screenshot({
        type: "png",
        fullPage: true,
      });
      await browser.close();

      const upload = await imageKit.upload({
        file: Buffer.from(imageBuffer),
        fileName: `paystub_${artistName.toLowerCase()}_${dayjs().format("YYYYMMDD")}.png`,
        folder: "/artist-paystubs",
      });

      // Send Email
      if (user?.email) {
        const mg = new Mailgun(FormData).client({
          username: "api",
          key: process.env.MAILGUN_API_KEY!,
        });
        await mg.messages.create(process.env.MAILGUN_DOMAIN!, {
          from: process.env.MAILGUN_FROM!,
          to: user.email,
          subject: `Earnings: ${artistName} (${periodStr})`,
          html: `<p>Your statement is ready: <a href="${upload.url}">View Online</a></p>`,
          attachment: [
            {
              filename: `${artistName}_Paystub.png`,
              data: Buffer.from(imageBuffer),
            },
          ],
        });
      }

      // Save to DB
      await prisma.paystub.create({
        data: {
          userId: user?.id ? String(user.id) : "",
          imageUrl: upload.url,
          name: artistName,
          cash: 0,
          card: 0,
          total: totalVolume,
          startDate: fromDate,
          endDate: toDate,
          grossAmount: netPay,
        },
      });

      processedArtists.push({ name: artistName, url: upload.url });
    }

    return res.json({ success: true, processed: processedArtists });
  } catch (error: any) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
};

export const sendPaystubArtistNicole = async (req: Request, res: Response) => {
  try {
    const targetEmail = (req.query.email as string) || "nicole@example.com";
    const studioFee1Amount = 65.0;
    const studioFee2Amount = 50.0;

    // 1. Calculate Start and End dates for the ENTIRE previous month
    const startOfPreviousMonth = dayjs().subtract(1, "month").startOf("month");
    const endOfPreviousMonth = dayjs().subtract(1, "month").endOf("month");

    const fromDate = startOfPreviousMonth.toDate();
    const toDate = endOfPreviousMonth.toDate();

    const periodStr = `${startOfPreviousMonth.format("MMM DD, YYYY")} - ${endOfPreviousMonth.format("MMM DD, YYYY")}`;
    const dailyLogs: any[] = [];

    // Loop through each day of the previous month
    let cursor = new Date(fromDate);

    // Track total raw/gross contribution to the store
    let totalGrossSaline = 0;
    let totalGrossJewelry = 0;
    let totalGrossPiercing = 0;
    let totalGrossService = 0;

    while (cursor <= toDate) {
      const formatted = dayjs(cursor).format("MMDDYYYY");

      let jDirect = 0,
        jYen = 0,
        jZoe = 0;
      let sDirect = 0,
        sYen = 0,
        sZoe = 0;
      let piercing = 0,
        service = 0,
        tips = 0,
        studioFeeOne = 0,
        studioFeeTwo = 0;
      let totalPiercingForFee = 0;
      let cash = 0,
        card = 0;

      try {
        const response = await axios.post(
          "https://hyperinkersform.com/api/fetching",
          { endDate: formatted },
        );
        const items = response.data?.data || [];

        const relevantItems = items.filter(
          (i: any) =>
            ["nicole", "yen", "zoe"].includes(i.artist?.toLowerCase()) &&
            (i.status?.toLowerCase() === "paid" ||
              i.status?.toLowerCase() === "done") &&
            (i.color ?? "piercing") === "piercing",
        );

        relevantItems.forEach((i: any) => {
          const artist = i.artist.toLowerCase();
          const isService = (i.firstName + i.lastName).includes("*");
          const p = parseFloat(i.price) || 0;
          const pJ = parseFloat(i.priceJewelry) || 0;
          const pS = parseFloat(i.priceSaline) || 0;
          const pT = parseFloat(i.tip) || 0;

          if (p > 0) totalPiercingForFee += p;

          // Track raw store contribution totals
          totalGrossJewelry += pJ;
          totalGrossSaline += pS;
          if (isService) {
            totalGrossService += p;
          } else {
            totalGrossPiercing += p;
          }

          // Updated Commission Logic
          if (artist === "nicole") {
            if (isService)
              service += p * 0.6; // 60% Service
            else piercing += p * 0.6; // 60% Piercing
            jDirect += pJ * 0.6; // 60% Jewelry
            sDirect += pS * 1.0; // 100% Saline
            tips += pT;
          } else if (artist === "yen") {
            jYen += pJ * 0; // 10% Jewelry from Yen
            sYen += pS * 0.5; // 50% Saline from Yen
          } else if (artist === "zoe") {
            jZoe += pJ * 0.3; // 30% Jewelry from Zoe (Updated)
            sZoe += pS * 0.9; // 90% Saline from Zoe
          }

          let rCash = parseFloat(i.cash) || 0,
            rCard = parseFloat(i.card) || 0;
          if (rCash + rCard === 0) rCash = p + pJ + pS + pT;

          if (i.paid_by?.toLowerCase().includes("card")) {
            card += rCard;
          } else {
            cash += rCash;
          }
        });

        if (totalPiercingForFee > 0) {
          studioFeeOne = studioFee1Amount;
          studioFeeTwo = studioFee2Amount;
        }
      } catch (err) {
        console.error("Error fetching daily items:", err);
      }

      dailyLogs.push({
        date: dayjs(cursor).format("MMM DD"),
        jDirect,
        jYen,
        jZoe,
        sDirect,
        sYen,
        sZoe,
        piercing,
        service,
        tips,
        studioFeeOne,
        studioFeeTwo,
        cash,
        card,
        dailyNet:
          jDirect +
          jYen +
          jZoe +
          sDirect +
          sYen +
          sZoe +
          piercing +
          service +
          tips -
          studioFeeOne -
          studioFeeTwo,
      });
      cursor.setDate(cursor.getDate() + 1);
    }

    const netPay = dailyLogs.reduce((acc, d) => acc + d.dailyNet, 0);
    const totalWorkDays = dailyLogs.filter(
      (d) => d.jDirect + d.sDirect + d.piercing + d.service > 0,
    ).length;

    const totalOpenDays = dailyLogs.filter(
      (d) => d.sDirect + d.sYen + d.sZoe + d.piercing + d.service > 0,
    ).length;

    // HTML Rendering Logic ...
    const htmlContent = `
    <html>
      <head>
        <style>
          @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap');
          body { font-family: 'Inter', sans-serif; color: #1a1a1a; padding: 20px; background: #fff; width: 1200px; }
          .header { display: flex; justify-content: space-between; border-bottom: 2px solid #f0f0f0; padding-bottom: 10px; margin-bottom: 20px; }
          .summary-box span { font-size: 28px; font-weight: 700; color: #000; }
          table { width: 100%; border-collapse: collapse; table-layout: fixed; }
          th { background: #f8f9fa; font-size: 9px; padding: 10px 2px; text-align: center; color: #555; text-transform: uppercase; border: 1px solid #ddd; }
          td { padding: 8px 2px; font-size: 10px; border: 1px solid #eee; text-align: center; }
          .direct-cell { background: #ffffff; font-weight: 600; }
          .passive-cell { background: #fcfcfc; color: #666; font-style: italic; }
          .bold-total { font-weight: 700; background: #f4f4f4; }
          .net { color: #009e3d; }
          .fee { color: #c7c7c7; }
          .footer-totals { display: flex; justify-content: flex-end; margin-top: 20px; padding: 20px; background: #fcfcfc; border: 1px solid #eee; border-radius: 8px; }
          .total-item { margin-left: 30px; text-align: center; }
          .total-item small { display: block; font-size: 9px; font-weight: 700; color: #aaa; text-transform: uppercase; }
          .total-item span { font-size: 16px; font-weight: 700; }
        </style>
      </head>
      <body>
        <div class="header">
          <div><h1 style="margin:0;">HYPER INKER STUDIO</h1><p>Artist: <strong>Nicole</strong> | Period: ${periodStr}</p></div>
          <div class="summary-box"><small>NET PAYOUT</small><br><span>$${netPay.toFixed(2)}</span></div>
        </div>

        <table>
          <thead>
            <tr>
              <th rowspan="2" style="width: 70px;">Date</th>
              <th colspan="3" style="background: #e3f2fd;">Jewelry Commission</th>
              <th colspan="3" style="background: #e8f5e9;">Saline Commission</th>
              <th rowspan="2">Piercing</th>
              <th rowspan="2">Service</th>
              <th rowspan="2">Studio Fee One</th>
              <th rowspan="2">Studio Fee Two</th>
              <th rowspan="2">Tips</th>
              <th rowspan="2" class="bold-total">Daily Net</th>
            </tr>
            <tr>
              <th style="background: #e3f2fd;">Direct (60%)</th>
              <th style="background: #e3f2fd;">Yen (0%)</th>
              <th style="background: #e3f2fd;">Zoe (30%)</th>
              <th style="background: #e8f5e9;">Direct (100%)</th>
              <th style="background: #e8f5e9;">Yen (50%)</th>
              <th style="background: #e8f5e9;">Zoe (90%)</th>
            </tr>
          </thead>
          <tbody>
            ${dailyLogs
              .map(
                (d) => `
              <tr>
                <td style="font-weight:700;">${d.date}</td>
                <td class="direct-cell">$${d.jDirect.toFixed(2)}</td>
                <td class="passive-cell">$${d.jYen.toFixed(2)}</td>
                <td class="passive-cell">$${d.jZoe.toFixed(2)}</td>
                <td class="direct-cell">$${d.sDirect.toFixed(2)}</td>
                <td class="passive-cell">$${d.sYen.toFixed(2)}</td>
                <td class="passive-cell">$${d.sZoe.toFixed(2)}</td>
                <td>$${d.piercing.toFixed(2)}</td>
                <td>$${d.service.toFixed(2)}</td>
                <td class="fee">-$${d.studioFeeOne.toFixed(2)}</td>
                <td class="fee">-$${d.studioFeeTwo.toFixed(2)}</td>
                <td style="color:green;">$${d.tips.toFixed(2)}</td>
                <td class="bold-total">$${d.dailyNet.toFixed(2)}</td>
              </tr>
            `,
              )
              .join("")}
          </tbody>
        </table>

        <div class="footer-totals">
          <div class="total-item">
            <small>Total Open</small>
            <span class="count-badge">${totalOpenDays} Days</span>
          </div>
          <div class="total-item">
            <small>Total Work Days</small>
            <span class="count-badge">${totalWorkDays} Days</span>
          </div>
          <div class="total-item"><small>Direct Earnings</small><span>$${dailyLogs.reduce((acc, d) => acc + d.jDirect + d.sDirect + d.piercing + d.service, 0).toFixed(2)}</span></div>
          <div class="total-item"><small>Passive (Yen/Zoe)</small><span>$${dailyLogs.reduce((acc, d) => acc + d.jYen + d.jZoe + d.sYen + d.sZoe, 0).toFixed(2)}</span></div>
          <div class="total-item"><small>Tips</small><span>$${dailyLogs.reduce((acc, d) => acc + d.tips, 0).toFixed(2)}</span></div>
          <div class="total-item"><small>Studio Fees 1</small><span class="fee">-$${dailyLogs.reduce((acc, d) => acc + d.studioFeeOne, 0).toFixed(2)}</span></div>
          <div class="total-item"><small>Studio Fees 2</small><span class="fee">-$${dailyLogs.reduce((acc, d) => acc + d.studioFeeTwo, 0).toFixed(2)}</span></div>
          <div class="total-item"><small>Total Net</small><span class="net">$${netPay.toFixed(2)}</span></div>
        </div>
      </body>
    </html>`;

    const browser = await puppeteer.launch({ args: ["--no-sandbox"] });
    const page = await browser.newPage();
    await page.setContent(htmlContent);
    const imageBuffer = await page.screenshot({ type: "png", fullPage: true });
    await browser.close();

    const upload = await imageKit.upload({
      file: Buffer.from(imageBuffer),
      fileName: `Nicole_Paystub_${dayjs().format("YYYYMMDD")}.png`,
      folder: "/nicole-paystubs",
    });

    // Save record to database including store contribution metrics
    await prisma.paystub.create({
      data: {
        userId: "1faf65bc-ab45-4b02-9548-5d367532ffea",
        name: "Nicole",
        // imageUrl: upload.url,
        // cash: dailyLogs.reduce((acc, d) => acc + d.cash, 0),
        // card: dailyLogs.reduce((acc, d) => acc + d.card, 0),
        // total: dailyLogs.reduce((acc, d) => acc + d.cash + d.card, 0),
        // grossAmount: netPay,
        imageUrl: "",
        cash: 0,
        card: 0,
        total: 0,
        grossAmount: 0,
        startDate: fromDate,
        endDate: toDate,

        // Save raw totals for store contribution breakdown
        piercing_saline: totalGrossSaline,
        piercing_jewlery: totalGrossJewelry,
        piercing_piercing: totalGrossPiercing,
        piercing_service: totalGrossService,
      },
    });

    return res.json({ success: true, url: upload.url });
  } catch (error: any) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
};
export const generateNicolePaystubData = async (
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
        const response = await axios.post(
          "https://hyperinkersform.com/api/fetching",
          {
            endDate: formatted,
          },
        );
        const items = response.data?.data || [];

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
        console.error(`Fetch failed for ${formatted}`);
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
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
};
export const fixMissingTattooSpending = async (req: Request, res: Response) => {
  try {
    // 1. Find all Tattoo customers with 0 or null spending_amount
    const targetCustomers = await prisma.signInCustomer.findMany({
      where: {
        service: "tattoo",
        OR: [{ spending_amount: 0 }, { spending_amount: null }],
      },
      select: {
        id: true,
        document_id: true,
        name: true,
      },
    });

    if (targetCustomers.length === 0) {
      return res.json({
        message: "No customers found with missing spending data.",
      });
    }

    const results = [];

    // 2. Iterate through each customer to find their payments
    for (const customer of targetCustomers) {
      const payments = await prisma.trackingPayment.findMany({
        where: {
          document_id: customer.document_id,
          voided: false, // Ensure we don't count voided transactions
          OR: [
            { message: null },
            {
              message: {
                contains: "approved",
                mode: "insensitive", // case-insensitive
              },
            },
          ],
        },
      });

      // 3. Sum up the amounts (using 'amount' or 'totalAmount' depending on your business logic)
      const totalPaid = payments.reduce((sum, p) => sum + (p.amount || 0), 0);

      if (totalPaid > 0) {
        // 4. Update the SignInCustomer record
        await prisma.signInCustomer.update({
          where: { id: customer.id },
          data: { spending_amount: totalPaid },
        });

        results.push({
          name: customer.name,
          document_id: customer.document_id,
          recoveredAmount: totalPaid,
          transactionCount: payments.length,
        });
      }
    }

    return res.json({
      success: true,
      processed: targetCustomers.length,
      fixed: results.length,
      details: results,
    });
  } catch (error: any) {
    console.error("Fix spending error:", error);
    return res.status(500).json({ error: error.message });
  }
};

export const scriptInsertData = async (req: Request, res: Response) => {
  try {
    // Range: Dec 19th to Dec 31st, 2024
    let current = dayjs("2026-03-01");
    const endDate = dayjs("2026-04-01");

    let totalFetched = 0;
    let totalWithAppointment = 0;
    let totalSkippedNoAppointment = 0;
    let totalUpserted = 0;
    let totalFailed = 0;

    while (current.isBefore(endDate) || current.isSame(endDate, "day")) {
      const apiDateFormat = current.format("MMDDYYYY");
      console.log(`\n📡 Fetching date: ${apiDateFormat}`);

      const response = await axios.post(
        "https://hyperinkersform.com/api/fetching",
        { endDate: apiDateFormat },
      );

      const items = response.data?.data;

      if (Array.isArray(items)) {
        console.log(`📦 Fetched ${items.length} records for ${apiDateFormat}`);
        totalFetched += items.length;

        for (const item of items) {
          try {
            // Extract appointment_id
            const appointmentId =
              item.appointment_id || item.appointmentId || null;

            // Skip item completely if appointment_id does not exist
            if (!appointmentId) {
              totalSkippedNoAppointment++;
              continue;
            }

            totalWithAppointment++;

            // --- ⚠️ CONSOLE WARNINGS FOR MISSING DATA ---
            if (!item.city?.name && !item.city)
              console.warn(`⚠️ Missing City for ID: ${item.id}`);
            if (!item.state?.name && !item.state)
              console.warn(`⚠️ Missing State for ID: ${item.id}`);
            if (!item.firstName && !item.lastName)
              console.warn(`⚠️ Missing Name for ID: ${item.id}`);

            // --- DATABASE INSERTION (UPSERT) ---
            await prisma.signInCustomer.upsert({
              where: { document_id: item.id },
              update: {
                appointment_id: appointmentId,
              },
              create: {
                name:
                  `${item.firstName || ""} ${item.lastName || ""}`.trim() ||
                  "Unknown Customer",
                email: item.email || "no-email@provided.com",
                dob: item.dob || item.dateOfBirth || "N/A",
                phone: item.phoneNumber || "N/A",
                address: item.addressOne || "N/A",

                // Handling the Object structure for City/State
                city: item?.city?.name || item?.city || "N/A",
                state:
                  item?.state?.isoCode ||
                  item?.state?.name ||
                  item?.state ||
                  "N/A",

                zip_code: item?.postalCode || "N/A",
                document_id: item.id,
                appointment_id: appointmentId,
                service: item.service || "Unknown",
                spending_artist: item.artist || "Unknown",
                spending_services: item.tattooStyle || "N/A",

                // Safely convert price string/number
                spending_amount: Number(item.price) || 0,

                // Use the loop's current date
                createdAt: current.toDate(),
              },
            });

            totalUpserted++;
          } catch (err) {
            totalFailed++;
            console.error(`❌ DB Error for ID ${item.id}:`, err);
          }
        }
      } else {
        console.warn(`⚠️ No array data returned for ${apiDateFormat}`);
      }

      current = current.add(1, "day");
    }

    // --- FINAL MIGRATION SUMMARY LOGS ---
    console.log("\n==========================================");
    console.log("🏁 MIGRATION COMPLETED SUMMARY");
    console.log("==========================================");
    console.log(`📥 Total Items Fetched: ${totalFetched}`);
    console.log(`📅 Items WITH Appointment ID: ${totalWithAppointment}`);
    console.log(
      `⏭️  Items SKIPPED (No Appointment ID): ${totalSkippedNoAppointment}`,
    );
    console.log(`✅ Successfully Upserted: ${totalUpserted}`);
    console.log(`❌ Failed DB Upserts: ${totalFailed}`);
    console.log("==========================================\n");

    return res.status(200).json({
      success: true,
      stats: {
        totalFetched,
        totalWithAppointment,
        totalSkippedNoAppointment,
        totalUpserted,
        totalFailed,
      },
    });
  } catch (error: any) {
    console.error("❌ Global Error:", error.message);
    return res.status(500).json({ success: false, error: error.message });
  }
};

export const scriptInsertPiercingData = async (req: Request, res: Response) => {
  try {
    // Range: October 10th to October 11th, 2026
    let current = dayjs("2026-10-12");
    const endDate = dayjs("2026-10-13");

    let totalFetched = 0;
    let totalWithAppointment = 0;
    let totalSkippedNoAppointment = 0;
    let totalUpdated = 0;
    let totalFailed = 0;

    while (current.isBefore(endDate) || current.isSame(endDate, "day")) {
      const apiDateFormat = current.format("MMDDYYYY");
      console.log(`\n📡 Fetching date: ${apiDateFormat}`);

      const response = await axios.post(
        "https://hyperinkersform.com/api/fetching",
        { endDate: apiDateFormat },
      );

      const items = response.data?.data;

      if (Array.isArray(items)) {
        console.log(`📦 Fetched ${items.length} records for ${apiDateFormat}`);
        totalFetched += items.length;

        for (const item of items) {
          try {
            totalWithAppointment++;

            // --- BREAKDOWN CALCULATIONS ---
            const itemName = `${item.firstName || ""} ${item.lastName || ""}`;
            const isReplaceBuy = itemName.includes("*");

            const servicePrice = Number(item.price || 0);
            const jewelleryPrice = Number(item.priceJewelry || 0);
            const salinePrice = Number(item.priceSaline || 0);

            const totalSpending = Math.round(
              servicePrice + jewelleryPrice + salinePrice,
            );
            const piercingVal = isReplaceBuy ? 0 : servicePrice;
            const serviceVal = isReplaceBuy ? servicePrice : 0;
            const jewelleryVal = jewelleryPrice;
            const salineVal = salinePrice;

            // --- DATABASE UPDATE ONLY ---
            const updateResult = await prisma.signInCustomer.updateMany({
              where: { document_id: item.id },
              data: {
                piercing_piercing: piercingVal,
                piercing_jewlery: jewelleryVal,
                piercing_saline: salineVal,
                piercing_service: serviceVal,
              },
            });

            if (updateResult.count > 0) {
              totalUpdated++;
            }
          } catch (err) {
            totalFailed++;
            console.error(`❌ DB Error for ID ${item.id}:`, err);
          }
        }
      } else {
        console.warn(`⚠️ No array data returned for ${apiDateFormat}`);
      }

      current = current.add(1, "day");
    }

    // --- FINAL MIGRATION SUMMARY LOGS ---
    console.log("\n==========================================");
    console.log("🏁 PIERCING UPDATE COMPLETED SUMMARY");
    console.log("==========================================");
    console.log(`📥 Total Items Fetched: ${totalFetched}`);
    console.log(`✅ Successfully Updated: ${totalUpdated}`);
    console.log(`❌ Failed DB Updates: ${totalFailed}`);
    console.log("==========================================\n");

    return res.status(200).json({
      success: true,
      stats: {
        totalFetched,
        totalWithAppointment,
        totalSkippedNoAppointment,
        totalUpdated,
        totalFailed,
      },
    });
  } catch (error: any) {
    console.error("❌ Global Error:", error.message);
    return res.status(500).json({ success: false, error: error.message });
  }
};

export const getServiceDemographics = async (req: Request, res: Response) => {
  try {
    const customers = await prisma.signInCustomer.findMany({
      select: {
        zip_code: true,
        service: true,
        spending_amount: true,
      },
    });

    // Initialize the two main groups
    const piercingGroups: Record<string, number> = {};
    const tattooHighSpending: Record<string, number> = {}; // > 499
    const tattooLowSpending: Record<string, number> = {}; // <= 499

    customers.forEach((customer) => {
      const zip = customer.zip_code || "Unknown";
      const service = customer.service?.toLowerCase() || "";
      const amount = customer.spending_amount || 0;

      if (service.includes("piercing")) {
        piercingGroups[zip] = (piercingGroups[zip] || 0) + 1;
      } else if (service.includes("tattoo")) {
        if (amount > 499) {
          tattooHighSpending[zip] = (tattooHighSpending[zip] || 0) + 1;
        } else {
          tattooLowSpending[zip] = (tattooLowSpending[zip] || 0) + 1;
        }
      }
    });

    // Helper to convert objects to sorted lists for the response
    const formatGroup = (groupObj: Record<string, number>) =>
      Object.entries(groupObj)
        .map(([zip, count]) => ({ zip_code: zip, count }))
        .sort((a, b) => b.count - a.count);

    return res.json({
      success: true,
      groups: {
        piercing: formatGroup(piercingGroups),
        tattoo: {
          high_spending_over_499: formatGroup(tattooHighSpending),
          low_spending_under_500: formatGroup(tattooLowSpending),
        },
      },
    });
  } catch (error: any) {
    return res.status(500).json({ message: error.message });
  }
};

export const createBookingRequest = async (req: Request, res: Response) => {
  // LOG 1: See exactly what WordPress sent
  console.log("--- New Incoming Booking Request ---");
  console.log("Payload:", JSON.stringify(req.body, null, 2));

  try {
    let { name, phone, email, dob, artist, service, description } = req.body;

    // Basic Validation
    if (!name || !email || !phone || !dob) {
      console.log("Validation Failed: Missing required fields");
      return res.status(400).json({
        message: "Required fields are missing: name, phone, email, or dob.",
      });
    }

    const getFirstValue = (val: any) => {
      if (Array.isArray(val)) {
        return val.length > 0 ? String(val[0]) : "";
      }
      return val ? String(val) : "";
    };

    const finalArtist = getFirstValue(artist);
    const finalService = getFirstValue(service);

    // 1. Create the record in the database
    const newRequest = await prisma.formBookingRequest.create({
      data: {
        name,
        phone,
        email,
        dob,
        artist: finalArtist,
        service: finalService,
        description: description || "",
      },
    });

    console.log("Database Success: Record created with ID:", newRequest.id);

    return res.status(201).json({
      message: "Booking request submitted successfully.",
      data: newRequest,
    });
  } catch (error: any) {
    // LOG 2: See the exact Prisma or Database error
    console.error("DATABASE ERROR:", error);
    return res.status(500).json({
      message: "Internal server error.",
      error: error.message,
    });
  }
};

export const adminLoginWithoutDevice = async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body as {
      email: string;
      password: string;
    };

    // 1. Verify existence
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    // 2. Validate role restrictions (ensure only authorized staff can log in here)
    if (user.role !== "admin" && user.role !== "employee") {
      return res
        .status(403)
        .json({ message: "Access Denied: Unauthorized role" });
    }

    // 3. Match credential hashes
    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    // 4. Issue complete JSON web token (Omit deviceId checks)
    const token = jwt.sign(
      {
        userId: user.id,
        role: user.role,
        isAdmin: user.isAdmin,
        name: user.name,
        isOwner: user.isOwner,
        is_reception: user.is_reception,
        deviceId: null, // Bypasses device enforcement layers
        slug: user.slug,
      },
      config.jwtSecret,
      { expiresIn: "1y" },
    );

    const safeUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      slug: user.slug,
    };

    return res.json({ token, ...safeUser });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
};

export const getCustomerAgeDemographics = async (
  req: Request,
  res: Response,
) => {
  console.log("\n==================================================");
  console.log("🚀 [DEMO] Starting getCustomerAgeDemographics Controller");
  console.log("==================================================");

  try {
    const userId = req.query.userId as string | undefined;

    console.log("📥 [1/3] Incoming Request Parameters:");
    console.log(`     - Received userId: "${userId || "MISSING"}"`);

    if (!userId) {
      console.log(
        "⚠️ [Auth Failed] Request rejected: userId query param is required.",
      );
      return res
        .status(400)
        .json({ error: "userId query parameter is required" });
    }

    // 1. Verify User Ownership Permissions
    console.log("🔍 [2/3] Checking user permissions in database...");
    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { isOwner: true },
    });

    if (!currentUser?.isOwner) {
      console.log(
        "⛔ [Access Denied] Non-owner user. Returning zeroed metrics.",
      );
      return res.json({
        success: true,
        totalUniqueCustomers: 0,
        data: {
          under18: { count: 0, percentage: 0 },
          moreThan18: { count: 0, percentage: 0 },
          moreThan40: { count: 0, percentage: 0 },
          unknown: { count: 0, percentage: 0 },
        },
      });
    }

    // 2. Query DB for minimal required customer fields
    console.log(
      "🗄️ [3/3] Fetching customer visits & DOB data from database...",
    );
    const visits = await prisma.signInCustomer.findMany({
      select: {
        id: true,
        email: true,
        phone: true,
        dob: true,
      },
    });

    console.log(`     - Total raw visits fetched: ${visits.length}`);

    // 3. Deduplicate customers to avoid double counting same person
    const uniqueCustomers = new Map<string, string>(); // Key: Customer Identifier -> Value: DOB

    for (const visit of visits) {
      const email = visit.email?.toLowerCase().trim() || "";
      const phone = normalizePhone(visit.phone);
      const key = email || phone || visit.id;

      if (key && !uniqueCustomers.has(key)) {
        uniqueCustomers.set(key, visit.dob);
      }
    }

    console.log(
      `⚙️ Deduplicated into ${uniqueCustomers.size} unique customer profiles.`,
    );

    // 4. Calculate Raw Age Counts
    const rawCounts = {
      under18: 0, // Age < 18
      moreThan18: 0, // Age >= 18 and <= 40
      moreThan40: 0, // Age > 40
      unknown: 0, // Invalid/Missing DOB
    };

    const today = dayjs();
    let index = 1;

    uniqueCustomers.forEach((dobString, key) => {
      if (!dobString) {
        rawCounts.unknown++;
        console.log(
          `     [Customer #${index}] Key: "${key}" | DOB: N/A -> Category: UNKNOWN`,
        );
        index++;
        return;
      }

      const birthDate = dayjs(dobString, "YYYY-MM-DD", true);

      if (!birthDate.isValid()) {
        rawCounts.unknown++;
        console.log(
          `     [Customer #${index}] Key: "${key}" | DOB: "${dobString}" -> Invalid Date`,
        );
        index++;
        return;
      }

      const age = today.diff(birthDate, "year");
      let category = "";

      if (age < 18) {
        rawCounts.under18++;
        category = "Under 18";
      } else if (age <= 40) {
        rawCounts.moreThan18++;
        category = "More than 18 (18-40)";
      } else {
        rawCounts.moreThan40++;
        category = "More than 40 (>40)";
      }

      console.log(
        `     [Customer #${index}] Key: "${key}" | DOB: ${dobString} | Age: ${age} -> Category: [${category}]`,
      );
      index++;
    });

    // 5. Calculate Percentages
    const totalUnique = uniqueCustomers.size;
    const calcPercentage = (count: number) =>
      totalUnique > 0 ? Number(((count / totalUnique) * 100).toFixed(2)) : 0;

    const data = {
      under18: {
        count: rawCounts.under18,
        percentage: calcPercentage(rawCounts.under18),
      },
      moreThan18: {
        count: rawCounts.moreThan18,
        percentage: calcPercentage(rawCounts.moreThan18),
      },
      moreThan40: {
        count: rawCounts.moreThan40,
        percentage: calcPercentage(rawCounts.moreThan40),
      },
      unknown: {
        count: rawCounts.unknown,
        percentage: calcPercentage(rawCounts.unknown),
      },
    };

    console.log("--------------------------------------------------");
    console.log("📊 [DEMO RESULT] Age Demographic Breakdown with Percentages:");
    console.log(
      `     - Under 18:      ${data.under18.count} (${data.under18.percentage}%)`,
    );
    console.log(
      `     - More than 18:  ${data.moreThan18.count} (${data.moreThan18.percentage}%)`,
    );
    console.log(
      `     - More than 40:  ${data.moreThan40.count} (${data.moreThan40.percentage}%)`,
    );
    console.log(
      `     - Unknown DOB:   ${data.unknown.count} (${data.unknown.percentage}%)`,
    );
    console.log("==================================================\n");

    return res.json({
      success: true,
      totalUniqueCustomers: totalUnique,
      data,
    });
  } catch (error: any) {
    console.error("❌ [ERROR] getCustomerAgeDemographics failed:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
};

export const analyseTargetOfPiercingArtist = async (
  req: Request,
  res: Response,
) => {
  try {
    const { artist_name, selected_date } = req.body;

    if (!artist_name) {
      return res.status(400).json({
        success: false,
        message: "artist_name is required",
      });
    }

    // Parse the selected date or default to current time
    const targetDate = selected_date ? dayjs(selected_date) : dayjs();
    const currentDayOfMonth = targetDate.date();

    // Define date boundaries for the current month from SignInCustomer
    const startOfMonth = targetDate.startOf("month").toDate();
    const endOfMonth = targetDate.endOf("month").toDate();

    // Define start and end of today
    const startOfToday = targetDate.startOf("day").toDate();
    const endOfToday = targetDate.endOf("day").toDate();

    // ==========================================
    // 1️⃣ CALCULATE CURRENT MONTH TOTALS FROM SIGNIN CUSTOMER
    // ==========================================
    const currentMonthCustomers = await prisma.signInCustomer.findMany({
      where: {
        spending_artist: {
          equals: artist_name,
          mode: "insensitive",
        },
        createdAt: {
          gte: startOfMonth,
          lte: endOfMonth,
        },
      },
    });

    let currentPiercing = 0;
    let currentJewelry = 0;
    let currentSaline = 0;
    let currentService = 0;

    for (const customer of currentMonthCustomers) {
      currentPiercing += customer.piercing_piercing || 0;
      currentJewelry += customer.piercing_jewlery || 0;
      currentSaline += customer.piercing_saline || 0;
      currentService += customer.piercing_service || 0;
    }

    const currentTotalRevenue =
      currentPiercing + currentJewelry + currentSaline + currentService;

    // ==========================================
    // 2️⃣ FIND HIGHEST PEAK IN RECENT 12 MONTHS FROM PAYSTUBS
    // ==========================================
    const twelveMonthsAgoDate = targetDate
      .subtract(12, "month")
      .startOf("month")
      .toDate();

    const paystubs = await prisma.paystub.findMany({
      where: {
        name: {
          equals: artist_name,
          mode: "insensitive",
        },
        startDate: {
          gte: twelveMonthsAgoDate,
        },
      },
    });

    const monthlyMap: {
      [key: string]: {
        year: number;
        month: number;
        piercing: number;
        jewelry: number;
        saline: number;
        service: number;
      };
    } = {};

    for (const stub of paystubs) {
      if (!stub.paystub_month || !stub.startDate) continue;

      const stubYear = dayjs(stub.startDate).year();
      const stubMonth = stub.paystub_month;
      const monthKey = `${stubYear}-${stubMonth}`;

      if (!monthlyMap[monthKey]) {
        monthlyMap[monthKey] = {
          year: stubYear,
          month: stubMonth,
          piercing: 0,
          jewelry: 0,
          saline: 0,
          service: 0,
        };
      }

      monthlyMap[monthKey].piercing += Number(stub.piercing_piercing || 0);
      monthlyMap[monthKey].jewelry += Number(stub.piercing_jewlery || 0);
      monthlyMap[monthKey].saline += Number(stub.piercing_saline || 0);
      monthlyMap[monthKey].service += Number(stub.piercing_service || 0);
    }

    let peakMonthly = {
      piercing: { total: 0, daysInMonth: 30 },
      jewelry: { total: 0, daysInMonth: 30 },
      saline: { total: 0, daysInMonth: 30 },
      service: { total: 0, daysInMonth: 30 },
      overall: { total: 0, daysInMonth: 30 },
    };

    Object.values(monthlyMap).forEach((m) => {
      const daysInThatMonth = dayjs(
        `${m.year}-${m.month}-01`,
        "YYYY-M-DD",
      ).daysInMonth();
      const totalMonthSum = m.piercing + m.jewelry + m.saline + m.service;

      if (m.piercing > peakMonthly.piercing.total) {
        peakMonthly.piercing = {
          total: m.piercing,
          daysInMonth: daysInThatMonth,
        };
      }
      if (m.jewelry > peakMonthly.jewelry.total) {
        peakMonthly.jewelry = {
          total: m.jewelry,
          daysInMonth: daysInThatMonth,
        };
      }
      if (m.saline > peakMonthly.saline.total) {
        peakMonthly.saline = { total: m.saline, daysInMonth: daysInThatMonth };
      }
      if (m.service > peakMonthly.service.total) {
        peakMonthly.service = {
          total: m.service,
          daysInMonth: daysInThatMonth,
        };
      }
      if (totalMonthSum > peakMonthly.overall.total) {
        peakMonthly.overall = {
          total: totalMonthSum,
          daysInMonth: daysInThatMonth,
        };
      }
    });

    // ==========================================
    // 3️⃣ FETCH GOOGLE REVIEWS (INDEPENDENT COUNTS)
    // ==========================================
    const baseReviewFilter = {
      comment: {
        contains: artist_name,
        mode: "insensitive" as const,
      },
    };

    // Total reviews this month (entire month range)
    const reviewsThisMonthCount = await prisma.review.count({
      where: {
        ...baseReviewFilter,
        createTime: {
          gte: startOfMonth,
          lte: endOfMonth,
        },
      },
    });

    // Reviews received strictly today
    const reviewsTodayCount = await prisma.review.count({
      where: {
        ...baseReviewFilter,
        createTime: {
          gte: startOfToday,
          lte: endOfToday,
        },
      },
    });

    // Ensure today's count can never exceed the total month count
    const finalReviewsToday = Math.min(
      reviewsTodayCount,
      reviewsThisMonthCount,
    );

    // Fetch the 2 latest reviews mentioning the artist this month
    const latestReviewsThisMonth = await prisma.review.findMany({
      where: {
        ...baseReviewFilter,
        createTime: {
          gte: startOfMonth,
          lte: endOfMonth,
        },
      },
      orderBy: {
        createTime: "desc",
      },
      take: 2,
      select: {
        id: true,
        reviewerName: true,
        starRating: true,
        comment: true,
        createTime: true,
      },
    });

    // ==========================================
    // 4️⃣ CALCULATE PERCENTAGES & DAILY AVERAGES
    // ==========================================
    const calcPercentage = (current: number, peak: number) => {
      if (peak <= 0) return 0;
      return Number(((current / peak) * 100).toFixed(2));
    };

    const getDailyPeak = (peakTotal: number, days: number) => {
      if (days <= 0) return 0;
      return Number((peakTotal / days).toFixed(2));
    };

    const currentDaysElapsed = currentDayOfMonth;
    const getCurrentDailyAvg = (currentVal: number) => {
      if (currentDaysElapsed <= 0) return 0;
      return Number((currentVal / currentDaysElapsed).toFixed(2));
    };

    const analysisResult = {
      artist: artist_name,
      period: targetDate.format("MMMM YYYY"),
      targetDate: targetDate.format("YYYY-MM-DD"),
      daysElapsed: currentDaysElapsed,
      reviews: {
        thisMonth: reviewsThisMonthCount,
        today: finalReviewsToday,
        latestThisMonth: latestReviewsThisMonth,
      },
      categories: {
        piercing: {
          percentageOfMonthlyPeak: calcPercentage(
            currentPiercing,
            peakMonthly.piercing.total,
          ),
          dailyPeakBenchmark: getDailyPeak(
            peakMonthly.piercing.total,
            peakMonthly.piercing.daysInMonth,
          ),
          currentDailyAverage: getCurrentDailyAvg(currentPiercing),
        },
        jewelry: {
          percentageOfMonthlyPeak: calcPercentage(
            currentJewelry,
            peakMonthly.jewelry.total,
          ),
          dailyPeakBenchmark: getDailyPeak(
            peakMonthly.jewelry.total,
            peakMonthly.jewelry.daysInMonth,
          ),
          currentDailyAverage: getCurrentDailyAvg(currentJewelry),
        },
        saline: {
          percentageOfMonthlyPeak: calcPercentage(
            currentSaline,
            peakMonthly.saline.total,
          ),
          dailyPeakBenchmark: getDailyPeak(
            peakMonthly.saline.total,
            peakMonthly.saline.daysInMonth,
          ),
          currentDailyAverage: getCurrentDailyAvg(currentSaline),
        },
        service: {
          percentageOfMonthlyPeak: calcPercentage(
            currentService,
            peakMonthly.service.total,
          ),
          dailyPeakBenchmark: getDailyPeak(
            peakMonthly.service.total,
            peakMonthly.service.daysInMonth,
          ),
          currentDailyAverage: getCurrentDailyAvg(currentService),
        },
      },
      overall: {
        percentageOfMonthlyPeak: calcPercentage(
          currentTotalRevenue,
          peakMonthly.overall.total,
        ),
        dailyPeakBenchmark: getDailyPeak(
          peakMonthly.overall.total,
          peakMonthly.overall.daysInMonth,
        ),
        currentDailyAverage: getCurrentDailyAvg(currentTotalRevenue),
      },
    };

    return res.status(200).json({
      success: true,
      data: analysisResult,
    });
  } catch (error: any) {
    console.error("❌ Error analyzing artist piercing targets:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to analyze piercing artist targets",
      error: error.message,
    });
  }
};
