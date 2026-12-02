import { Twilio } from "twilio";

const accountSid = process.env.TWILIO_ACCOUNT_SID!;
const authToken = process.env.TWILIO_AUTH_TOKEN!;
const twilioPhone = process.env.TWILIO_PHONE_NUMBER!;
const giftCardTwilioPhone = process.env.TWILIO_PHONE_NUMBER_GIFT_CARD;

const client = new Twilio(accountSid, authToken);

const sendFromNumber = async (
  to: string,
  body: string,
  from: string,
  mediaUrl?: string,
): Promise<boolean> => {
  try {
    await client.messages.create({
      body,
      from,
      to,
      ...(mediaUrl ? { mediaUrl: [mediaUrl] } : {}),
    });
    console.log(`SMS sent to ${to}`);
    return true;
  } catch (error) {
    console.error("Failed to send SMS:", error);
    return false;
  }
};

export const sendSMS = (to: string, body: string, mediaUrl?: string) =>
  sendFromNumber(to, body, twilioPhone, mediaUrl);

export const sendGiftCardSMS = (
  to: string,
  body: string,
  mediaUrl?: string,
): Promise<boolean> => {
  if (!giftCardTwilioPhone) {
    console.error(
      "Gift card SMS was not sent: TWILIO_PHONE_NUMBER_GIFT_CARD is not configured.",
    );
    return Promise.resolve(false);
  }
  return sendFromNumber(to, body, giftCardTwilioPhone, mediaUrl);
};
