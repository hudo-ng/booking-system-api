import { Twilio } from "twilio";

const accountSid = process.env.TWILIO_ACCOUNT_SID!;
const authToken = process.env.TWILIO_AUTH_TOKEN!;
const twilioPhone = process.env.TWILIO_PHONE_NUMBER!;

const client = new Twilio(accountSid, authToken);

// ✅ send SMS
export const sendSMS = async (
  to: string,
  body: string,
  mediaUrl?: string,
): Promise<boolean> => {
  try {
    await client.messages.create({
      body,
      from: twilioPhone,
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
