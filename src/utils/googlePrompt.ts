import { GoogleGenAI } from "@google/genai";
import { config } from "../config";

const hasGemini = Boolean(process.env.GEMINI_API_KEY);
const hasOpenAI = Boolean(config.openAiApiKey);

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const askOpenAI = async (prompt: string, json = false): Promise<string> => {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.openAiApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.openAiModel,
      messages: [{ role: "user", content: prompt }],
      max_tokens: 300,
      temperature: 0.7,
      ...(json && { response_format: { type: "json_object" } }),
    }),
  });

  if (!response.ok) {
    throw new Error(`OpenAI ${response.status}: ${await response.text()}`);
  }

  const result = (await response.json()) as {
    choices?: { message?: { content?: string | null } }[];
  };
  return result.choices?.[0]?.message?.content?.trim() ?? "";
};

const askGemini = async (prompt: string): Promise<string> => {
  const contents = [{ role: "user", parts: [{ text: prompt }] }];
  try {
    const result = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents,
    });
    return result.text?.trim() ?? "";
  } catch (error: any) {
    if (error.status !== 404) throw error;
    console.log("Attempting fallback to Gemini 3 Flash...");
    const fallback = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents,
    });
    return fallback.text?.trim() ?? "";
  }
};

// Try Gemini first; if it fails for any reason (402 credits depleted, 404 model
// retired, outage, unusable output), retry the same request with OpenAI.
const askAI = async <T>(
  prompt: string,
  parse: (text: string) => T,
  json = false,
): Promise<T> => {
  if (hasGemini) {
    try {
      return parse(await askGemini(prompt));
    } catch (error: any) {
      console.error("Gemini AI Error:", error.message);
      if (!hasOpenAI) throw error;
      console.log("Falling back to OpenAI...");
    }
  }
  if (!hasOpenAI) throw new Error("No AI provider configured");
  return parse(await askOpenAI(prompt, json));
};

const nonEmpty = (text: string) => {
  if (!text) throw new Error("Empty AI response");
  return text;
};

export const generateAIReply = async (
  reviewerName: string,
  starRating: number,
  comment: string,
) => {
  const prompt = `
    You are the manager of a professional tattoo and piercing studio.
    Write a short, human-sounding response to a Google review.
    Never apologize or offer a refund. Keep the response concise (1-2 sentences) and professional.
    Never tell clients to call the studio.

    Customer: ${reviewerName}
    Rating: ${starRating}/5
    Review: "${comment}"

    TONE GUIDELINES:
    - 5 Stars: Enthusiastic and friendly.
    - 4 Stars: Warm and appreciative.

    RULES: Max 2 sentences. No emojis. Mention specific details if provided.
  `;

  try {
    return await askAI(prompt, nonEmpty);
  } catch (error: any) {
    console.error("AI reply failed:", error.message);
    return null;
  }
};

export const generateBadReviewOptions = async (
  reviewerName: string,
  starRating: number,
  comment: string,
) => {
  const prompt = `
    You are the manager of Hyper Inkers Tatoo and Piercing Studio (Hyper Inkers). Generate TWO response options for a ${starRating}-star review from ${reviewerName}: "${comment}". The responses should be concise (2-3 sentences)
    Return ONLY a JSON object: {"option1": "...", "option2": "..."}
  `;

  const parseOptions = (text: string) => {
    const parsed = JSON.parse(text.replace(/```json|```/g, "").trim());
    return {
      option1: parsed.option1 ?? null,
      option2: parsed.option2 ?? null,
    };
  };

  try {
    return await askAI(prompt, parseOptions, true);
  } catch (error: any) {
    console.error("AI draft options failed:", error.message);
    return null;
  }
};
