// What each model costs, in USD per million tokens, as the providers publish it.
//
// ONE dated table. `PRICE_TABLE_DATE` says when these were read off the
// providers' own pricing pages, so a stored estimate can always be traced to the
// prices that produced it (`ai_usage_events.price_table_date`).
//
// A MODEL WITH NO ENTRY HERE HAS NO PRICE, and its calls are stored with their
// token usage and an EMPTY cost. Nothing in this repository guesses a price: an
// invented number in a margin report is worse than a gap, because it reads as a
// fact. Add the model and its published prices, with the date, to price it —
// existing rows can then be re-priced from their stored tokens.
//
// Read 2026-12-27 from:
//   Anthropic: https://platform.claude.com/docs/en/about-claude/pricing
//   OpenAI:    https://platform.openai.com/docs/pricing
// Neither page showed a "last updated" date, so the read date is the only one.
//
// These are LIST prices. They ignore volume agreements, batch discounts and
// currency conversion; the margin report converts USD to GBP with a rate the
// caller supplies, never one stored here.

import { DRAFTING_MODEL, TRANSCRIPTION_MODEL, VOICE_MODEL } from "@/lib/models";

export const PRICE_TABLE_DATE = "2026-12-27";

/** USD per million tokens. A missing field means the provider publishes none for it. */
export type ModelPrice = {
  inputText?: number;
  cachedInputText?: number;
  cacheWriteText?: number;
  inputAudio?: number;
  cachedInputAudio?: number;
  outputText?: number;
  outputAudio?: number;
};

export const MODEL_PRICES: Record<string, ModelPrice> = {
  // Drafting, the assistant, chase copy, receipt reading, talk-first extraction.
  // Cache write is the 5-minute rate ($3.75); the 1-hour rate ($6) is not used.
  // Keyed by the constants in models.ts, so a repin there cannot leave a price
  // behind under the old name.
  [DRAFTING_MODEL]: {
    inputText: 3,
    cachedInputText: 0.3,
    cacheWriteText: 3.75,
    outputText: 15,
  },

  // Chase copy. Read 2026-12-27 from the same page.
  "claude-haiku-4-5": {
    inputText: 1,
    cachedInputText: 0.1,
    cacheWriteText: 1.25,
    outputText: 5,
  },

  // NOT PRICED, on purpose: "claude-3-5-sonnet-20241022" (receipt reading). The
  // pricing page does not list it, so calls to it store their tokens and an empty
  // cost. It may also be retired, which would make receipt reading fail; that is
  // a separate question for the model pin in src/lib/receipt-extraction.ts.

  // The live voice session. The app pins the 2025-12-15 snapshot of
  // gpt-realtime-mini; OpenAI publishes one price for the model, applied here.
  [VOICE_MODEL]: {
    inputText: 0.6,
    cachedInputText: 0.06,
    outputText: 2.4,
    inputAudio: 10,
    cachedInputAudio: 0.3,
    outputAudio: 20,
  },

  // Dictation and talk-first transcription.
  [TRANSCRIPTION_MODEL]: {
    inputText: 1.25,
    inputAudio: 3,
    outputText: 5,
  },

  // Knowledge-base embeddings.
  "text-embedding-3-small": {
    inputText: 0.02,
  },
};
