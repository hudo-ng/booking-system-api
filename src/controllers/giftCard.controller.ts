import { Request, Response } from "express";
import { PrismaClient } from "@prisma/client";
import { customAlphabet } from "nanoid";
import Mailgun from "mailgun.js";
import FormData from "form-data";
import { SquareClient, SquareEnvironment } from "square";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import puppeteer from "puppeteer";
import { imageKit } from "../utils/imagekit";
import { sendGiftCardSMS } from "../utils/sms";

const prisma = new PrismaClient();

const squareClient = new SquareClient({
  token: process.env.SQUARE_ACCESS_TOKEN!,
  environment: SquareEnvironment.Production,
});

type SquarePayment = NonNullable<
  Awaited<ReturnType<typeof squareClient.payments.create>>["payment"]
>;

const generateCode = customAlphabet("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", 10);

const mg = new Mailgun(FormData).client({
  username: "api",
  key: process.env.MAILGUN_API_KEY!,
});

const MIN_AMOUNT = 1;
const MAX_AMOUNT = 10000;
const CARD_FEE_RATE = 0.035;
const DISCOUNT_RATE = 0.1;
const PAYMENT_METHODS = ["Debit/Credit", "Apple Pay", "Cash App Pay"];
const CASH_IN_STORE_METHOD = "Cash in Store";
const isLocalGiftCardTestMode =
  process.env.NODE_ENV === "development" &&
  process.env.GIFT_CARD_LOCAL_TEST_MODE === "true";

const GIFT_CARD_DESIGNS = {
  CREAM_ASANOHA: {
    fileName: "cream-asanoha.jpg",
    label: "Cream Geometry - Asanoha",
  },
  BLACK_SEIGAIHA: {
    fileName: "black-seigaiha.jpg",
    label: "Black Waves - Seigaiha",
  },
} as const;

type GiftCardDesign = keyof typeof GIFT_CARD_DESIGNS;

function isGiftCardDesign(value: unknown): value is GiftCardDesign {
  return typeof value === "string" && value in GIFT_CARD_DESIGNS;
}

function normalizeSmsPhone(value: string): string | null {
  const phone = value.trim();
  const digits = phone.replace(/\D/g, "");
  const normalized =
    phone.startsWith("+")
      ? `+${digits}`
      : digits.length === 10
        ? `+1${digits}`
        : digits.length === 11 && digits.startsWith("1")
          ? `+${digits}`
          : "";

  return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
}

async function createGiftCardImage(
  giftCard: {
    id: string;
    code: string;
    initialAmount: number;
    buyerName: string;
    recipientName: string;
  },
  design: GiftCardDesign,
): Promise<string> {
  const asset = GIFT_CARD_DESIGNS[design];
  const imagePath = path.resolve(
    __dirname,
    "../../public/gift-cards",
    asset.fileName,
  );
  const imageData = fs.readFileSync(imagePath).toString("base64");
  const dark = design === "BLACK_SEIGAIHA";
  const background = dark ? "#191817" : "#FFF9EC";
  const textColor = dark ? "#FFF6E7" : "#201D19";
  const codeBackground = dark ? "#2B2420" : "#EEE0CD";
  const accent = dark ? "#FF894B" : "#872E1E";
  const border = dark ? "#534131" : "#AB654F";
  const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 675, deviceScaleFactor: 1 });
    await page.setContent(
      `<html><head><style>
        * { box-sizing: border-box; }
        html, body { width: 1200px; height: 675px; margin: 0; }
        body {
          display: grid;
          place-items: center;
          background: #F1ECE2;
          color: ${textColor};
          font-family: Arial, Helvetica, sans-serif;
        }
        .card {
          width: 1160px;
          height: 635px;
          padding: 18px;
          border: 2px solid ${border};
          border-radius: 32px;
          background: ${background} url("data:image/jpeg;base64,${imageData}") center / cover no-repeat;
        }
        .frame {
          height: 100%;
          padding: 42px;
          border: 2px solid ${border};
          border-radius: 20px;
        }
        .panel {
          width: 680px;
          padding: 28px 34px;
          border-radius: 16px;
          background: ${background}E8;
        }
        .brand {
          margin: 0 0 12px;
          font-size: 19px;
          font-weight: 700;
          letter-spacing: 1px;
        }
        h1 { margin: 0; font-size: 43px; line-height: 1.1; }
        .amount {
          margin: 8px 0 10px;
          font-size: 64px;
          font-weight: 900;
          line-height: 1.1;
        }
        .recipient { margin: 0 0 18px; font-size: 20px; overflow-wrap: anywhere; }
        .code {
          padding: 14px 18px;
          border-radius: 10px;
          background: ${codeBackground};
        }
        .label {
          margin: 0 0 5px;
          color: ${accent};
          font-size: 15px;
          font-weight: 700;
          letter-spacing: 1px;
        }
        .value {
          margin: 0;
          color: ${textColor};
          font-family: "Courier New", monospace;
          font-size: 34px;
          font-weight: 700;
          letter-spacing: 3px;
        }
        .footer { margin: 13px 0 0; font-size: 16px; }
      </style></head>
      <body><main class="card"><section class="frame"><div class="panel">
        <p class="brand">HYPER INKERS / SAN ANTONIO</p>
        <h1>E-GIFT CARD</h1>
        <p class="amount">$${giftCard.initialAmount.toFixed(2)}</p>
        <p class="recipient">For ${escapeHtml(giftCard.recipientName)} from ${escapeHtml(giftCard.buyerName)}</p>
        <div class="code">
          <p class="label">REDEMPTION CODE</p>
          <p class="value">${escapeHtml(giftCard.code)}</p>
        </div>
        <p class="footer">Show this code at checkout. Gift cards do not expire.</p>
      </div></section></main></body></html>`,
      { waitUntil: "load" },
    );

    const image = await page.screenshot({ type: "jpeg", quality: 90 });
    const result = await imageKit.upload({
      file: Buffer.from(image),
      fileName: `gift-card-${giftCard.id}.jpg`,
      folder: "/gift-cards/sent",
      useUniqueFileName: false,
      overwriteFile: false,
    });
    return result.url;
  } finally {
    await browser.close();
  }
}

function renderGiftCardEmail(
  giftCard: {
    code: string;
    initialAmount: number;
    buyerName: string;
    recipientName: string;
    giftMessage: string | null;
  },
  design: GiftCardDesign,
  imageUrl: string,
  redemptionTerms = "",
) {
  const artUrl = escapeHtml(imageUrl);
  const amount = `$${giftCard.initialAmount.toFixed(2)}`;
  const recipientName = escapeHtml(giftCard.recipientName);
  const buyerName = escapeHtml(giftCard.buyerName);
  const giftMessage = giftCard.giftMessage
    ? `<p style="margin:12px 0;color:#201D19;">"${escapeHtml(giftCard.giftMessage)}"</p>`
    : "";

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F1ECE2" style="background-color:#F1ECE2;">
    <tr><td align="center" style="padding:26px 12px;font-family:Arial,Helvetica,sans-serif;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;">
        <tr><td style="padding:0 0 18px;">
          <img src="${artUrl}" alt="Hyper Inkers ${escapeHtml(GIFT_CARD_DESIGNS[design].label)} e-gift card for ${amount}. Redemption code: ${escapeHtml(giftCard.code)}" width="620" style="display:block;width:100%;height:auto;border-radius:16px;" />
        </td></tr>
        <tr><td style="padding:0 8px;color:#201D19;">
          <p>Hi ${recipientName},</p>
          <p>${buyerName} sent you a ${amount} gift card.</p>
          ${giftMessage}
          <p>Your redemption code: <strong style="font-family:'Courier New',monospace;font-size:20px;">${escapeHtml(giftCard.code)}</strong></p>
          ${redemptionTerms ? `<p>${escapeHtml(redemptionTerms)}</p>` : ""}
          <p>Show this code at checkout. Gift cards do not expire.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>`;
}

function removeBigInts(obj: any) {
  return JSON.parse(
    JSON.stringify(obj, (_, value) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  );
}

function escapeHtml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function generateUniqueCode() {
  for (let i = 0; i < 5; i++) {
    const code = generateCode();
    const existing = await prisma.giftCard.findUnique({ where: { code } });
    if (!existing) return code;
  }
  throw new Error("Could not generate a unique gift card code");
}

async function sendGiftCardNotifications(
  giftCard: {
    id: string;
    code: string;
    initialAmount: number;
    discountAmount: number;
    paymentMethod: string;
    buyerName: string;
    buyerEmail: string;
    buyerPhone: string | null;
    buyerTransactionalSmsConsent: boolean;
    recipientName: string;
    recipientEmail: string;
    recipientPhone: string | null;
    recipientSmsPermissionConfirmed: boolean;
    cardDesign: string;
    giftMessage: string | null;
  },
  options: { adminIssued?: boolean } = {},
) {
  const amount = `$${giftCard.initialAmount.toFixed(2)}`;
  const discount = `$${giftCard.discountAmount.toFixed(2)}`;
  const discountedSubtotal =
    Math.round((giftCard.initialAmount - giftCard.discountAmount) * 100) / 100;
  const convenienceFee =
    Math.round(discountedSubtotal * CARD_FEE_RATE * 100) / 100;
  const totalCharged = discountedSubtotal + convenienceFee;
  const isCashInStore = giftCard.paymentMethod === CASH_IN_STORE_METHOD;
  const isToyDonation =
    giftCard.paymentMethod.trim().toLowerCase() === "toy donation";
  const redemptionTerms = isToyDonation
    ? "Redeem toward a tattoo valued at $200 or more instore."
    : "";
  const buyerName = escapeHtml(giftCard.buyerName);
  const recipientName = escapeHtml(giftCard.recipientName);
  const paymentMethod = escapeHtml(giftCard.paymentMethod);

  const notifications: { name: string; task: Promise<unknown> }[] = [];
  if (!options.adminIssued) {
    notifications.push({
      name: "buyer email",
      task: mg.messages.create(process.env.MAILGUN_DOMAIN!, {
        from: process.env.MAILGUN_FROM!,
        to: giftCard.buyerEmail,
        subject: isCashInStore
          ? "Your Hyper Inkers gift card order"
          : "You just made someone's day 🎁",
        html: `<p>Hi ${buyerName},</p>
               <p>${isCashInStore ? "Your gift card test order is ready." : `Thanks for the gift card — ${recipientName} is going to love it! Here's your receipt for the records:`}</p>
               <ul>
                 <li>Gift card value: <strong>${amount}</strong></li>
                 <li>10% discount: <strong>-${discount}</strong></li>
                 <li>Convenience fee: <strong>$${convenienceFee.toFixed(2)}</strong></li>
                 <li>${isCashInStore ? "Amount due in store" : "Total charged"}: <strong>$${totalCharged.toFixed(2)}</strong></li>
                 <li>Recipient: ${recipientName}</li>
                 <li>Payment method: ${paymentMethod}</li>
               </ul>
               ${redemptionTerms ? `<p>${redemptionTerms}</p>` : ""}
               ${isCashInStore ? "<p>No online payment was taken. Payment is due in store.</p>" : ""}
               <p>${recipientName} will receive the selected gift card design by email${giftCard.recipientSmsPermissionConfirmed || options.adminIssued ? " and text" : ""}.</p>
               <p>Thanks for choosing us,<br/>Hyper Inkers</p>`,
        text: `Hi ${giftCard.buyerName},\n\nGift card value: ${amount}\n10% discount: -${discount}\nConvenience fee: $${convenienceFee.toFixed(2)}\n${isCashInStore ? "Amount due in store" : "Total charged"}: $${totalCharged.toFixed(2)}\nRecipient: ${giftCard.recipientName}\nPayment method: ${giftCard.paymentMethod}${redemptionTerms ? `\n${redemptionTerms}` : ""}${isCashInStore ? "\nNo online payment was taken. Payment is due in store." : ""}\n\nThanks for choosing us,\nHyper Inkers`,
      }),
    });
  }
  const imageUrl = createGiftCardImage(
    giftCard,
    giftCard.cardDesign as GiftCardDesign,
  );
  notifications.push({
    name: "recipient email",
    task: imageUrl.then((url) =>
      mg.messages.create(process.env.MAILGUN_DOMAIN!, {
        from: process.env.MAILGUN_FROM!,
        to: giftCard.recipientEmail,
        subject: `🎁 ${giftCard.buyerName} just sent you a gift!`,
        html: renderGiftCardEmail(
          giftCard,
          giftCard.cardDesign as GiftCardDesign,
          url,
          redemptionTerms,
        ),
        text: `Hey ${giftCard.recipientName},\n\n${giftCard.buyerName} sent you a ${amount} Hyper Inkers gift card.${giftCard.giftMessage ? `\n\n"${giftCard.giftMessage}"` : ""}${redemptionTerms ? `\n\n${redemptionTerms}` : ""}\n\nYour code: ${giftCard.code}\nShow this code at checkout. Gift cards do not expire.`,
      }),
    ),
  });

  if (
    (giftCard.recipientSmsPermissionConfirmed || options.adminIssued) &&
    giftCard.recipientPhone
  ) {
    notifications.push({
      name: "recipient MMS",
      task: imageUrl.then((url) =>
        sendGiftCardSMS(
          giftCard.recipientPhone!,
          `🎁 ${giftCard.buyerName} sent you a ${amount} Hyper Inkers gift card. Code: ${giftCard.code}.${redemptionTerms ? ` ${redemptionTerms}` : ""} Show it at checkout. Gift cards do not expire. Reply STOP to opt out or HELP for help.`,
          url,
        ),
      ),
    });
  }

  if (giftCard.buyerTransactionalSmsConsent && giftCard.buyerPhone) {
    notifications.push({
      name: "buyer text",
      task: sendGiftCardSMS(
        giftCard.buyerPhone,
        isCashInStore
          ? `Hyper Inkers: your gift card test order for ${giftCard.recipientName} is ready. $${totalCharged.toFixed(2)} is due in store; no online payment was taken.${redemptionTerms ? ` ${redemptionTerms}` : ""} Reply STOP to opt out or HELP for help.`
          : `Hyper Inkers: your ${amount} gift card purchase for ${giftCard.recipientName} is confirmed.${redemptionTerms ? ` ${redemptionTerms}` : ""} Reply STOP to opt out or HELP for help.`,
      ),
    });
  }

  // Payment and issuance have completed; notification failures are logged separately.
  const results = await Promise.allSettled(
    notifications.map(({ task }) => task),
  );
  const delivery: {
    recipientEmailSent: boolean;
    recipientSmsSent: boolean;
    buyerEmailSent: boolean;
  } = {
    recipientEmailSent: false,
    recipientSmsSent: false,
    buyerEmailSent: false,
  };

  results.forEach((r, index) => {
    if (r.status === "rejected") {
      console.error(
        `Gift card ${giftCard.code} ${notifications[index].name} failed:`,
        r.reason,
      );
      return;
    }
    const sent = r.value !== false;
    if (notifications[index].name === "buyer email") delivery.buyerEmailSent = sent;
    if (notifications[index].name === "recipient email")
      delivery.recipientEmailSent = sent;
    if (notifications[index].name === "recipient MMS")
      delivery.recipientSmsSent = sent;
  });

  return delivery;
}

// Charges the customer through Square and issues the gift card in one request,
// so a gift card can only exist for a completed payment of the same amount.
export const purchaseGiftCard = async (req: Request, res: Response) => {
  const {
    amount,
    sourceId,
    paymentMethod,
    buyerName,
    buyerEmail,
    buyerPhone,
    buyerMarketingSmsConsent,
    buyerTransactionalSmsConsent,
    recipientName,
    recipientEmail,
    recipientPhone,
    recipientSmsPermissionConfirmed,
    giftMessage,
    cardDesign,
    termsAccepted,
  } = req.body;
  const hasMarketingSmsConsent = buyerMarketingSmsConsent === true;
  const hasTransactionalSmsConsent = buyerTransactionalSmsConsent === true;
  const hasRecipientSmsPermission = recipientSmsPermissionConfirmed === true;

  const rawValue = Number(amount);
  const value = Math.round(rawValue * 100) / 100;
  if (
    !Number.isFinite(rawValue) ||
    Math.abs(rawValue - value) > 0.00000001 ||
    value < MIN_AMOUNT ||
    value > MAX_AMOUNT
  ) {
    return res.status(400).json({
      success: false,
      message: `Amount must be between $${MIN_AMOUNT} and $${MAX_AMOUNT}`,
    });
  }
  const discountedSubtotal =
    Math.round(value * (1 - DISCOUNT_RATE) * 100) / 100;
  const discountAmount = Math.round((value - discountedSubtotal) * 100) / 100;
  const convenienceFee =
    Math.round(discountedSubtotal * CARD_FEE_RATE * 100) / 100;
  const chargeCents =
    Math.round(discountedSubtotal * 100) + Math.round(convenienceFee * 100);

  const isCashInStore = paymentMethod === CASH_IN_STORE_METHOD;
  if (isCashInStore && !isLocalGiftCardTestMode) {
    return res.status(403).json({
      success: false,
      message: "Cash in Store is only available in local gift card test mode.",
    });
  }
  if (!isCashInStore && (!sourceId || typeof sourceId !== "string")) {
    return res.status(400).json({ success: false, message: "Missing payment token" });
  }
  if (!isCashInStore && !PAYMENT_METHODS.includes(paymentMethod)) {
    return res.status(400).json({ success: false, message: "Invalid payment method" });
  }
  if (!buyerName || !buyerEmail || !recipientName || !recipientEmail) {
    return res.status(400).json({ success: false, message: "Missing required fields" });
  }
  if (termsAccepted !== true) {
    return res.status(400).json({
      success: false,
      message: "You must accept the Terms of Service and Privacy Policy.",
    });
  }
  if (!isGiftCardDesign(cardDesign)) {
    return res.status(400).json({ success: false, message: "Invalid gift card design" });
  }
  const normalizedBuyerPhone =
    typeof buyerPhone === "string" && buyerPhone.trim()
      ? normalizeSmsPhone(buyerPhone)
      : null;
  if (buyerPhone && !normalizedBuyerPhone) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid phone number in international format or a 10-digit US number.",
    });
  }
  if (
    (hasMarketingSmsConsent || hasTransactionalSmsConsent) &&
    !normalizedBuyerPhone
  ) {
    return res.status(400).json({
      success: false,
      message: "Enter your phone number to opt in to text messages.",
    });
  }
  const normalizedRecipientPhone =
    hasRecipientSmsPermission && typeof recipientPhone === "string"
      ? normalizeSmsPhone(recipientPhone)
      : null;
  if (hasRecipientSmsPermission && !normalizedRecipientPhone) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid recipient phone number to send the gift card by text.",
    });
  }

  if (
    normalizedBuyerPhone &&
    (hasMarketingSmsConsent || hasTransactionalSmsConsent)
  ) {
    const consentedAt = new Date();
    try {
      await prisma.smsSubscription.upsert({
        where: { phone: normalizedBuyerPhone },
        create: {
          phone: normalizedBuyerPhone,
          marketingOptInAt: hasMarketingSmsConsent ? consentedAt : null,
          transactionalOptInAt: hasTransactionalSmsConsent ? consentedAt : null,
        },
        update: {
          ...(hasMarketingSmsConsent ? { marketingOptInAt: consentedAt } : {}),
          ...(hasTransactionalSmsConsent
            ? { transactionalOptInAt: consentedAt }
            : {}),
        },
      });
    } catch (error) {
      console.error("Gift card SMS consent could not be saved:", error);
      return res.status(500).json({
        success: false,
        message: "Could not save your text-message preferences. Please try again.",
      });
    }
  }

  let payment: SquarePayment | undefined;
  if (!isCashInStore) {
    const idempotencyKey = crypto
      .createHash("sha256")
      .update(`giftcard:${sourceId}`)
      .digest("hex")
      .slice(0, 45);

    try {
      const paymentResp = await squareClient.payments.create({
        idempotencyKey,
        amountMoney: {
          amount: BigInt(chargeCents),
          currency: "USD",
        },
        sourceId,
        locationId: process.env.SQUARE_LOCATION_ID!,
        note: `E-gift card for ${String(recipientName).slice(0, 100)}`,
      });
      payment = paymentResp.payment;
    } catch (error) {
      console.error("Gift card Square error:", error);
      return res.status(402).json({
        success: false,
        message: "Payment was declined. You have not been charged.",
      });
    }
  }

  if (!isCashInStore && (!payment?.id || payment.status !== "COMPLETED")) {
    return res.status(402).json({ success: false, message: "Payment not completed" });
  }

  try {
    // A retry with the same token returns the same payment; hand back the card already issued for it.
    const existing = payment?.id
      ? await prisma.giftCard.findUnique({
          where: { providerPaymentId: payment.id },
        })
      : null;
    if (existing) {
      const existingSubtotal =
        Math.round((existing.initialAmount - existing.discountAmount) * 100) / 100;
      const existingFee =
        Math.round(existingSubtotal * CARD_FEE_RATE * 100) / 100;
      return res.json({
        success: true,
        giftCard: existing,
        purchase: {
          discountAmount: existing.discountAmount,
          convenienceFee: existingFee,
          totalCharged: existingSubtotal + existingFee,
        },
      });
    }

    const code = await generateUniqueCode();
    const giftCard = await prisma.$transaction(async (tx) => {
      if (payment?.id) {
        await tx.webPaymentTracking.create({
          data: {
            provider: "SQUARE",
            providerPaymentId: payment.id,
            method: paymentMethod,
            amount: chargeCents / 100,
            currency: "USD",
            status: payment.status!,
            avsStatus: payment.cardDetails?.avsStatus ?? null,
            cvvStatus: payment.cardDetails?.cvvStatus ?? null,
            rawResponse: removeBigInts(payment),
          },
        });
      }

      return tx.giftCard.create({
        data: {
          code,
          initialAmount: value,
          balance: value,
          discountAmount,
          cardDesign,
          paymentMethod,
          providerPaymentId: payment?.id ?? null,
          buyerName,
          buyerEmail,
          buyerPhone: normalizedBuyerPhone,
          buyerMarketingSmsConsent: hasMarketingSmsConsent,
          buyerTransactionalSmsConsent: hasTransactionalSmsConsent,
          termsAcceptedAt: new Date(),
          recipientName,
          recipientEmail,
          recipientPhone: normalizedRecipientPhone,
          recipientSmsPermissionConfirmed:
            hasRecipientSmsPermission && !!normalizedRecipientPhone,
          giftMessage: giftMessage ? String(giftMessage).slice(0, 300) : null,
        },
      });
    });

    const delivery = await sendGiftCardNotifications(giftCard);

    return res.json({
      success: true,
      giftCard,
      delivery,
      purchase: {
        discountAmount,
        convenienceFee,
        totalCharged: isCashInStore ? 0 : chargeCents / 100,
        amountDueAtStore: isCashInStore ? chargeCents / 100 : 0,
      },
    });
  } catch (error) {
    if (payment?.id) {
      console.error(
        `Gift card issue failed AFTER Square payment ${payment.id} was charged:`,
        error,
      );
    } else {
      console.error("Local cash-in-store test gift card issue failed:", error);
    }
    return res.status(500).json({
      success: false,
      ...(payment?.id ? { paymentId: payment.id } : {}),
      message: payment?.id
        ? "Your payment went through but the gift card could not be issued. Please contact us with your payment reference."
        : "The test gift card could not be issued. No online payment was taken.",
    });
  }
};

export const createGiftCardForCustomer = async (
  req: Request,
  res: Response,
) => {
  const {
    amount,
    recipientName,
    recipientEmail,
    recipientPhone,
    paymentMethod,
    cardDesign,
    giftMessage,
  } = req.body as {
    amount?: number;
    recipientName?: string;
    recipientEmail?: string;
    recipientPhone?: string;
    paymentMethod?: string;
    cardDesign?: string;
    giftMessage?: string;
  };

  const value = Math.round(Number(amount) * 100) / 100;
  if (!Number.isFinite(value) || value < MIN_AMOUNT || value > MAX_AMOUNT) {
    return res.status(400).json({
      success: false,
      message: `Amount must be between $${MIN_AMOUNT} and $${MAX_AMOUNT}`,
    });
  }
  if (!recipientName?.trim() || !recipientEmail?.trim() || !recipientPhone) {
    return res.status(400).json({
      success: false,
      message: "Recipient name, email, and phone number are required.",
    });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail.trim())) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid recipient email address.",
    });
  }
  const normalizedPhone = normalizeSmsPhone(recipientPhone);
  if (!normalizedPhone) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid recipient phone number.",
    });
  }
  if (!paymentMethod?.trim() || paymentMethod.trim().length > 80) {
    return res.status(400).json({
      success: false,
      message: "Select a payment method or enter a valid custom payment method.",
    });
  }
  if (!isGiftCardDesign(cardDesign)) {
    return res.status(400).json({
      success: false,
      message: "Select a valid gift card design.",
    });
  }

  try {
    const userId = (req as any).user?.userId as string | undefined;
    if (!userId) return res.sendStatus(401);
    const owner = await prisma.user.findUnique({
      where: { id: userId },
      select: { isOwner: true, name: true, email: true },
    });
    if (!owner?.isOwner) return res.sendStatus(403);

    const giftCard = await prisma.giftCard.create({
      data: {
        code: await generateUniqueCode(),
        initialAmount: value,
        balance: value,
        discountAmount: 0,
        cardDesign,
        paymentMethod: paymentMethod.trim(),
        buyerName: owner.name,
        buyerEmail: owner.email,
        buyerPhone: null,
        buyerMarketingSmsConsent: false,
        buyerTransactionalSmsConsent: false,
        termsAcceptedAt: null,
        recipientName: recipientName.trim(),
        recipientEmail: recipientEmail.trim(),
        recipientPhone: normalizedPhone,
        recipientSmsPermissionConfirmed: false,
        giftMessage: giftMessage?.trim()
          ? giftMessage.trim().slice(0, 300)
          : null,
      },
    });

    const delivery = await sendGiftCardNotifications(giftCard, {
      adminIssued: true,
    });
    return res.status(201).json({
      success: true,
      giftCard,
      delivery: {
        recipientEmailSent: delivery.recipientEmailSent,
        recipientSmsSent: delivery.recipientSmsSent,
      },
    });
  } catch (error) {
    console.error("Owner gift card issue failed:", error);
    return res.status(500).json({
      success: false,
      message:
        "Gift card could not be issued. Verify notification service configuration and try again.",
    });
  }
};

export const listGiftCardsForOwner = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.userId as string | undefined;
    if (!userId) return res.sendStatus(401);
    const owner = await prisma.user.findUnique({
      where: { id: userId },
      select: { isOwner: true },
    });
    if (!owner?.isOwner) return res.sendStatus(403);

    const giftCards = await prisma.giftCard.findMany({
      orderBy: { createdAt: "desc" },
      take: 2000,
      select: {
        id: true,
        code: true,
        initialAmount: true,
        balance: true,
        status: true,
        paymentMethod: true,
        recipientName: true,
        recipientEmail: true,
        recipientPhone: true,
        createdAt: true,
        redemptions: {
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            amount: true,
            balanceAfter: true,
            note: true,
            createdAt: true,
            redeemedBy: { select: { name: true } },
          },
        },
      },
    });
    return res.json({ success: true, giftCards });
  } catch (error) {
    console.error("Owner gift card listing failed:", error);
    return res.status(500).json({
      success: false,
      message: "Could not load gift cards.",
    });
  }
};

export const deductGiftCardForOwner = async (req: Request, res: Response) => {
  const { code, amount, note } = req.body as {
    code?: string;
    amount?: number;
    note?: string;
  };
  const rawValue = Number(amount);
  const value = Math.round(rawValue * 100) / 100;
  if (
    !code?.trim() ||
    !Number.isFinite(rawValue) ||
    Math.abs(rawValue - value) > 0.00000001 ||
    value <= 0
  ) {
    return res.status(400).json({
      success: false,
      message: "Enter a gift card code and a positive amount.",
    });
  }
  if (note && note.trim().length > 300) {
    return res.status(400).json({
      success: false,
      message: "Deduction note must be 300 characters or fewer.",
    });
  }

  try {
    const userId = (req as any).user?.userId as string | undefined;
    if (!userId) return res.sendStatus(401);
    const owner = await prisma.user.findUnique({
      where: { id: userId },
      select: { isOwner: true },
    });
    if (!owner?.isOwner) return res.sendStatus(403);

    const result = await prisma.$transaction(async (tx) => {
      const card = await tx.giftCard.findUnique({
        where: { code: code.trim().toUpperCase() },
        select: { id: true, status: true, balance: true },
      });
      if (!card) throw new Error("GIFT_CARD_NOT_FOUND");
      if (card.status !== "ACTIVE") throw new Error("GIFT_CARD_NOT_ACTIVE");

      const updatedCount = await tx.giftCard.updateMany({
        where: {
          id: card.id,
          status: "ACTIVE",
          balance: { gte: value },
        },
        data: { balance: { decrement: value } },
      });
      if (updatedCount.count !== 1) throw new Error("INSUFFICIENT_BALANCE");

      const updated = await tx.giftCard.findUniqueOrThrow({
        where: { id: card.id },
      });
      const balanceAfter = Math.max(0, Math.round(updated.balance * 100) / 100);
      const status = balanceAfter === 0 ? "REDEEMED" : "ACTIVE";
      if (status !== updated.status || balanceAfter !== updated.balance) {
        await tx.giftCard.update({
          where: { id: card.id },
          data: { status, balance: balanceAfter },
        });
      }

      const redemption = await tx.giftCardRedemption.create({
        data: {
          giftCardId: card.id,
          amount: value,
          balanceAfter,
          redeemedById: userId,
          note: note?.trim() || "Owner deduction",
        },
      });
      return {
        giftCard: { ...updated, balance: balanceAfter, status },
        redemption,
      };
    });
    return res.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "GIFT_CARD_NOT_FOUND") {
        return res.status(404).json({
          success: false,
          message: "Gift card not found.",
        });
      }
      if (error.message === "GIFT_CARD_NOT_ACTIVE") {
        return res.status(400).json({
          success: false,
          message: "Gift card is not active.",
        });
      }
      if (error.message === "INSUFFICIENT_BALANCE") {
        return res.status(400).json({
          success: false,
          message: "Insufficient gift card balance.",
        });
      }
    }
    console.error("Owner gift card deduction failed:", error);
    return res.status(500).json({
      success: false,
      message: "Could not deduct from gift card.",
    });
  }
};

export const getGiftCardByCode = async (req: Request, res: Response) => {
  try {
    const code = req.params.code.toUpperCase();
    const giftCard = await prisma.giftCard.findUnique({
      where: { code },
      include: { redemptions: { orderBy: { createdAt: "desc" } } },
    });
    if (!giftCard) {
      return res.status(404).json({ success: false, message: "Gift card not found" });
    }

    return res.json({
      success: true,
      giftCard: {
        code: giftCard.code,
        initialAmount: giftCard.initialAmount,
        balance: giftCard.balance,
        status: giftCard.status,
        recipientName: giftCard.recipientName,
        createdAt: giftCard.createdAt,
        redemptions: giftCard.redemptions.map((r) => ({
          id: r.id,
          amount: r.amount,
          balanceAfter: r.balanceAfter,
          appointmentId: r.appointmentId,
          createdAt: r.createdAt,
        })),
      },
    });
  } catch (error) {
    console.error("Gift card lookup error:", error);
    return res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : "An unknown error occurred",
    });
  }
};

export const validateGiftCardForPayment = async (
  req: Request,
  res: Response,
) => {
  try {
    const code =
      typeof req.body.code === "string" ? req.body.code.trim().toUpperCase() : "";
    if (!/^[A-Z0-9]{10}$/.test(code)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid gift card code.",
      });
    }

    const giftCard = await prisma.giftCard.findUnique({
      where: { code },
      select: {
        code: true,
        balance: true,
        status: true,
        paymentMethod: true,
      },
    });
    if (!giftCard) {
      return res.status(404).json({
        success: false,
        message: "Gift card not found.",
      });
    }
    if (giftCard.status !== "ACTIVE" || giftCard.balance <= 0) {
      return res.status(400).json({
        success: false,
        message: "This gift card has no available balance.",
      });
    }

    const isToyDonation =
      giftCard.paymentMethod.trim().toLowerCase() === "toy donation";
    const itemService =
      typeof req.body.itemService === "string"
        ? req.body.itemService.toLowerCase()
        : "";
    const servicePrice = Number(req.body.servicePrice);
    const eligible =
      !isToyDonation || (itemService === "tattoo" && servicePrice >= 200);

    return res.json({
      success: true,
      giftCard: {
        code: giftCard.code,
        balance: giftCard.balance,
        paymentMethod: giftCard.paymentMethod,
        eligible,
        eligibilityMessage: eligible
          ? null
          : "Toy Donation gift cards can only be redeemed toward a tattoo valued at $200 or more instore.",
      },
    });
  } catch (error) {
    console.error("Gift card payment validation error:", error);
    return res.status(500).json({
      success: false,
      message: "Could not validate this gift card.",
    });
  }
};

export const redeemGiftCard = async (req: Request, res: Response) => {
  try {
    const { code, amount, appointmentId } = req.body;

    if (!code || !amount || Number(amount) <= 0) {
      return res.status(400).json({ success: false, message: "Invalid code or amount" });
    }

    const giftCard = await prisma.giftCard.findUnique({
      where: { code: String(code).toUpperCase() },
    });
    if (!giftCard) {
      return res.status(404).json({ success: false, message: "Gift card not found" });
    }
    if (giftCard.status !== "ACTIVE") {
      return res.status(400).json({
        success: false,
        message: `Gift card is ${giftCard.status.toLowerCase()}`,
      });
    }
    if (giftCard.balance < Number(amount)) {
      return res.status(400).json({ success: false, message: "Insufficient gift card balance" });
    }

    const newBalance = giftCard.balance - Number(amount);
    const redeemedById = (req as any).user?.userId ?? null;

    const [updated] = await prisma.$transaction([
      prisma.giftCard.update({
        where: { id: giftCard.id },
        data: {
          balance: newBalance,
          status: newBalance === 0 ? "REDEEMED" : "ACTIVE",
        },
      }),
      prisma.giftCardRedemption.create({
        data: {
          giftCardId: giftCard.id,
          amount: Number(amount),
          balanceAfter: newBalance,
          appointmentId,
          redeemedById,
        },
      }),
    ]);

    return res.json({ success: true, giftCard: updated });
  } catch (error) {
    console.error("Gift card redemption error:", error);
    return res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : "An unknown error occurred",
    });
  }
};
