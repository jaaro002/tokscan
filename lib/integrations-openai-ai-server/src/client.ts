import OpenAI from "openai";

// Works in three places:
// - With GEMINI_API_KEY: Google Gemini, through its OpenAI-compatible address.
// - With OPENAI_API_KEY: your own key against api.openai.com.
// - On Replit: the built-in AI integration (AI_INTEGRATIONS_OPENAI_*).
export const AI_PROVIDER: "gemini" | "openai" = process.env.GEMINI_API_KEY ? "gemini" : "openai";

const apiKey =
  process.env.GEMINI_API_KEY ??
  process.env.OPENAI_API_KEY ??
  process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
const baseURL =
  AI_PROVIDER === "gemini"
    ? (process.env.GEMINI_BASE_URL ?? "https://generativelanguage.googleapis.com/v1beta/openai/")
    : process.env.OPENAI_API_KEY
      ? process.env.OPENAI_BASE_URL
      : process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;

if (!apiKey) {
  throw new Error("Set GEMINI_API_KEY or OPENAI_API_KEY (or provision the Replit OpenAI integration).");
}

/** Model for summaries and for reading images. */
export const AI_MODEL =
  AI_PROVIDER === "gemini"
    ? (process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite")
    : (process.env.OPENAI_MODEL ?? "gpt-5.2");

/** Copying words needs little reasoning, and thinking adds many seconds on Gemini. */
export const AI_SPEED: { reasoning_effort?: "low" } = AI_PROVIDER === "gemini" ? { reasoning_effort: "low" } : {};

export const openai = new OpenAI({ apiKey, ...(baseURL ? { baseURL } : {}) });
