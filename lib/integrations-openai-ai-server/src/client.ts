import OpenAI from "openai";

// Works in two places:
// - On Replit: uses the built-in AI integration (AI_INTEGRATIONS_OPENAI_*).
// - Anywhere else (e.g. Render): uses your own OPENAI_API_KEY against api.openai.com.
const apiKey =
  process.env.OPENAI_API_KEY ?? process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
const baseURL = process.env.OPENAI_API_KEY
  ? process.env.OPENAI_BASE_URL
  : process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;

if (!apiKey) {
  throw new Error(
    "OPENAI_API_KEY must be set (or the Replit OpenAI integration must be provisioned).",
  );
}

export const openai = new OpenAI({ apiKey, ...(baseURL ? { baseURL } : {}) });
