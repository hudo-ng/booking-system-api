import dotenv from "dotenv"

dotenv.config()

export const config = {
    port: process.env.PORT || 3000,
    jwtSecret: process.env.JWT_SECRET || "secret",
    openAiApiKey: process.env.OPENAI_API_KEY,
    openAiModel: process.env.OPENAI_MODEL || "gpt-4.1-mini",
}