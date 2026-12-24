// Every AI request goes through here. Gemini's free tier runs out and slows
// down at busy times, so a request that fails there moves to a second model.

import { openai, AI_MODEL, AI_PROVIDER, AI_SPEED } from "@workspace/integrations-openai-ai-server";
import type OpenAI from "openai";
import { logger } from "./logger";

type ChatRequest = Omit<OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming, "model">;
type Send = (model: string, timeoutMs: number, retries: number) => Promise<OpenAI.Chat.Completions.ChatCompletion>;

const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL ?? "gemini-3.8-flash";
const PRIMARY_TIMEOUT = 30_000;
const LAST_TIMEOUT = 60_000;
/** After a failure, go straight to the second model for this long. */
const COOLDOWN = 2 * 60_000;
let primaryDownUntil = 0;

/** Out of quota, overloaded, or too slow: another model may still answer. */
function worthRetrying(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  return status === undefined || status === 429 || status >= 500;
}

export async function withFallback(models: string[], send: Send, now = Date.now()) {
  const [primary, second] = models;
  if (second && now >= primaryDownUntil) {
    try {
      return await send(primary!, PRIMARY_TIMEOUT, 0);
    } catch (err) {
      if (!worthRetrying(err)) throw err;
      primaryDownUntil = now + COOLDOWN;
      logger.warn({ model: primary, next: second, status: (err as { status?: number })?.status }, "AI model unavailable, using the next one");
    }
  }
  return send(second ?? primary!, LAST_TIMEOUT, 3);
}

export function chat(request: ChatRequest) {
  const models = AI_PROVIDER === "gemini" && FALLBACK_MODEL !== AI_MODEL ? [AI_MODEL, FALLBACK_MODEL] : [AI_MODEL];
  return withFallback(models, (model, timeout, maxRetries) =>
    openai.chat.completions.create({ ...AI_SPEED, ...request, model }, { timeout, maxRetries }));
}
