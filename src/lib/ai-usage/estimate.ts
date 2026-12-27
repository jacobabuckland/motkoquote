import { MODEL_PRICES, type ModelPrice } from "@/lib/ai-usage/prices";

// The usage of one AI call, in the provider-neutral classes the price table is
// keyed by. Every field is a token COUNT and none overlaps another: `inputText`
// excludes what was cached, `cachedInputText` is what was.
export type AiTokenUsage = {
  inputText?: number;
  inputAudio?: number;
  cachedInputText?: number;
  cachedInputAudio?: number;
  cacheWriteText?: number;
  outputText?: number;
  outputAudio?: number;
};

const n = (v: unknown): number | undefined => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return undefined;
  return Math.round(v);
};

/** Anthropic: `input_tokens` already EXCLUDES cache reads and writes. */
export const usageFromAnthropic = (u: {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
} | null | undefined): AiTokenUsage => ({
  inputText: n(u?.input_tokens),
  outputText: n(u?.output_tokens),
  cachedInputText: n(u?.cache_read_input_tokens),
  cacheWriteText: n(u?.cache_creation_input_tokens),
});

type OpenAiTokenDetails = {
  text_tokens?: number;
  audio_tokens?: number;
  cached_tokens?: number;
  cached_tokens_details?: { text_tokens?: number; audio_tokens?: number };
};

/**
 * OpenAI (Realtime `response.done`, transcription): `input_tokens` INCLUDES the
 * cached ones, which are broken out in `cached_tokens_details`. The uncached
 * part is what is priced at the full rate, so it is subtracted here.
 */
export const usageFromOpenAi = (u: {
  input_token_details?: OpenAiTokenDetails;
  output_token_details?: { text_tokens?: number; audio_tokens?: number };
  input_tokens?: number;
  output_tokens?: number;
} | null | undefined): AiTokenUsage => {
  const input = u?.input_token_details;
  const cachedText = n(input?.cached_tokens_details?.text_tokens) ?? 0;
  const cachedAudio = n(input?.cached_tokens_details?.audio_tokens) ?? 0;
  const text = n(input?.text_tokens);
  const audio = n(input?.audio_tokens);
  const out = u?.output_token_details;
  return {
    // With no breakdown at all (an embeddings-style response), the total is text.
    inputText:
      text !== undefined
        ? Math.max(0, text - cachedText)
        : audio === undefined
          ? n(u?.input_tokens)
          : undefined,
    inputAudio: audio !== undefined ? Math.max(0, audio - cachedAudio) : undefined,
    cachedInputText: cachedText || undefined,
    cachedInputAudio: cachedAudio || undefined,
    outputText: n(out?.text_tokens) ?? (out === undefined ? n(u?.output_tokens) : undefined),
    outputAudio: n(out?.audio_tokens),
  };
};

const PER: Record<keyof AiTokenUsage, keyof ModelPrice> = {
  inputText: "inputText",
  inputAudio: "inputAudio",
  cachedInputText: "cachedInputText",
  cachedInputAudio: "cachedInputAudio",
  cacheWriteText: "cacheWriteText",
  outputText: "outputText",
  outputAudio: "outputAudio",
};

/**
 * The estimated cost of a call in USD, or null when it cannot be priced.
 *
 * NULL, never zero, and never a guess: an unknown model, or any token class that
 * was used but has no published price for that model, makes the whole estimate
 * null. A partial sum would look like a real figure and under-report.
 */
export const estimateCostUsd = (model: string, usage: AiTokenUsage): number | null => {
  const price = MODEL_PRICES[model];
  if (!price) return null;

  let usd = 0;
  for (const key of Object.keys(PER) as (keyof AiTokenUsage)[]) {
    const tokens = usage[key] ?? 0;
    if (tokens === 0) continue;
    const perMillion = price[PER[key]];
    if (perMillion === undefined) return null;
    usd += (tokens / 1_000_000) * perMillion;
  }
  // Six decimal places: a single embedding is a fraction of a hundredth of a penny.
  return Math.round(usd * 1_000_000) / 1_000_000;
};
