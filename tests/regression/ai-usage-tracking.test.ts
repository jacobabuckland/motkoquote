/**
 * AI cost per trade: what is recorded, what it is priced at, and that recording
 * can never break or slow the feature that made the call.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { estimateCostUsd, usageFromAnthropic, usageFromOpenAi } from "@/lib/ai-usage/estimate";
import { MODEL_PRICES, PRICE_TABLE_DATE } from "@/lib/ai-usage/prices";
import { usageRow } from "@/lib/ai-usage/record";

describe("estimated cost comes from the dated price table", () => {
  it("prices a Claude Sonnet drafting call: $3 in, $15 out, per million", () => {
    // 10,000 in = $0.03, 2,000 out = $0.03
    expect(estimateCostUsd("claude-sonnet-4-6", { inputText: 10_000, outputText: 2_000 })).toBe(0.06);
  });

  it("prices cache reads and writes at their own rates", () => {
    expect(
      estimateCostUsd("claude-sonnet-4-6", {
        cachedInputText: 1_000_000,
        cacheWriteText: 1_000_000,
      }),
    ).toBe(0.3 + 3.75);
  });

  it("prices Realtime text and audio separately", () => {
    expect(
      estimateCostUsd("gpt-realtime-mini-2025-12-15", {
        inputText: 1_000_000,
        inputAudio: 1_000_000,
        outputAudio: 1_000_000,
        cachedInputAudio: 1_000_000,
      }),
    ).toBeCloseTo(0.6 + 10 + 20 + 0.3, 6);
  });

  it("prices transcription audio and embeddings", () => {
    expect(estimateCostUsd("gpt-4o-mini-transcribe", { inputAudio: 1_000_000 })).toBe(3);
    expect(estimateCostUsd("text-embedding-3-small", { inputText: 1_000_000 })).toBe(0.02);
  });

  it("returns null, never zero and never a guess, for a model with no price", () => {
    expect(estimateCostUsd("claude-3-5-sonnet-20241022", { inputText: 5_000 })).toBeNull();
    expect(estimateCostUsd("some-future-model", { inputText: 1 })).toBeNull();
    expect(MODEL_PRICES["claude-3-5-sonnet-20241022"]).toBeUndefined();
  });

  it("returns null when a used token class has no published price for that model", () => {
    // Embeddings publish no audio or output price.
    expect(estimateCostUsd("text-embedding-3-small", { inputText: 100, outputText: 5 })).toBeNull();
  });

  it("is dated", () => {
    expect(PRICE_TABLE_DATE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("provider usage is normalised so no token is counted twice", () => {
  it("Anthropic: input_tokens already excludes cache reads", () => {
    expect(
      usageFromAnthropic({
        input_tokens: 100,
        output_tokens: 50,
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 200,
      }),
    ).toEqual({ inputText: 100, outputText: 50, cachedInputText: 900, cacheWriteText: 200 });
  });

  it("OpenAI: the cached tokens are subtracted from the plain input", () => {
    const u = usageFromOpenAi({
      input_token_details: {
        text_tokens: 1_000,
        audio_tokens: 5_000,
        cached_tokens: 3_000,
        cached_tokens_details: { text_tokens: 800, audio_tokens: 2_200 },
      },
      output_token_details: { text_tokens: 40, audio_tokens: 700 },
    });
    expect(u.inputText).toBe(200);
    expect(u.inputAudio).toBe(2_800);
    expect(u.cachedInputText).toBe(800);
    expect(u.cachedInputAudio).toBe(2_200);
    expect(u.outputText).toBe(40);
    expect(u.outputAudio).toBe(700);
  });

  it("a response with only totals (embeddings) is all text", () => {
    expect(usageFromOpenAi({ input_tokens: 42 }).inputText).toBe(42);
  });

  it("ignores junk rather than storing it", () => {
    expect(usageFromAnthropic({ input_tokens: -5, output_tokens: Number.NaN }).inputText).toBeUndefined();
    expect(usageFromOpenAi(null)).toEqual({
      inputText: undefined,
      inputAudio: undefined,
      cachedInputText: undefined,
      cachedInputAudio: undefined,
      outputText: undefined,
      outputAudio: undefined,
    });
  });
});

describe("what is stored", () => {
  it("is counts, a model, a feature, ids and a cost, and nothing that could hold content", () => {
    const row = usageRow({
      contractorId: "c1",
      jobId: "j1",
      feature: "quote_draft",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: { inputText: 10, outputText: 5 },
    });
    expect(Object.keys(row).sort()).toEqual(
      [
        "cache_write_tokens",
        "cached_audio_tokens",
        "cached_text_tokens",
        "contractor_id",
        "estimated_cost_usd",
        "feature",
        "input_audio_tokens",
        "input_text_tokens",
        "job_id",
        "model",
        "output_audio_tokens",
        "output_text_tokens",
        "price_table_date",
        "provider",
        "source",
      ].sort(),
    );
    expect(row.price_table_date).toBe(PRICE_TABLE_DATE);
    expect(row.source).toBe("server");
  });

  it("stores an empty cost for an unpriced model, with the usage intact", () => {
    const row = usageRow({
      contractorId: null,
      feature: "receipt_extract",
      provider: "anthropic",
      model: "claude-3-5-sonnet-20241022",
      usage: { inputText: 1_234 },
    });
    expect(row.estimated_cost_usd).toBeNull();
    expect(row.input_text_tokens).toBe(1_234);
  });
});

describe("recording never breaks or slows the feature", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  const load = async (admin: unknown) => {
    vi.doMock("@/lib/supabase/admin", () => ({ createAdminClient: () => admin }));
    return import("@/lib/ai-usage/record");
  };

  const event = {
    contractorId: "c1",
    feature: "chase_copy" as const,
    provider: "anthropic" as const,
    model: "claude-haiku-4-5",
    usage: { inputText: 10, outputText: 5 },
  };

  it("returns at once, without waiting for the write", () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const insert = vi.fn(async (_row?: unknown) => {
      await gate;
      return { error: null };
    });
    return load({ from: () => ({ insert }) }).then(({ recordAiUsage }) => {
      const out = recordAiUsage(event);
      expect(out).toBeUndefined(); // nothing to await
      release();
    });
  });

  it("swallows a write that returns an error", async () => {
    const insert = vi.fn(async (_row?: unknown) => ({ error: { code: "42501" } }));
    const { recordAiUsage } = await load({ from: () => ({ insert }) });
    expect(() => recordAiUsage(event)).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("swallows a client that throws", async () => {
    const { recordAiUsage } = await load({
      from: () => {
        throw new Error("down");
      },
    });
    expect(() => recordAiUsage(event)).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
  });

  it("resolves the trade from the job when only the job is known", async () => {
    const rows: Record<string, unknown>[] = [];
    const admin = {
      from: (table: string) =>
        table === "jobs"
          ? {
              select: () => ({
                eq: () => ({ maybeSingle: async () => ({ data: { contractor_id: "owner-1" } }) }),
              }),
            }
          : {
              insert: async (row: Record<string, unknown>) => {
                rows.push(row);
                return { error: null };
              },
            },
    };
    const { recordAiUsage } = await load(admin);
    recordAiUsage({ ...event, contractorId: null, jobId: "job-9" });
    await new Promise((r) => setTimeout(r, 10));
    expect(rows[0]).toMatchObject({ contractor_id: "owner-1", job_id: "job-9" });
  });
});

describe("the call sites record their own usage", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("the embeddings call records its tokens against the trade", async () => {
    const record = vi.fn();
    vi.doMock("@/lib/ai-usage/record", () => ({ recordAiUsage: record }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ data: [{ embedding: [0.1] }], usage: { prompt_tokens: 321 } }),
      })),
    );
    const { embedText } = await import("@/lib/embeddings");
    await embedText("a quote", { contractorId: "c1" });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        contractorId: "c1",
        feature: "embedding",
        provider: "openai",
        model: "text-embedding-3-small",
        usage: { inputText: 321 },
      }),
    );
    vi.unstubAllGlobals();
  });

  it("transcription records the audio tokens and never the text", async () => {
    const record = vi.fn();
    vi.doMock("@/lib/ai-usage/record", () => ({ recordAiUsage: record }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          text: "secret words about 12 Acacia Avenue",
          usage: {
            input_token_details: { text_tokens: 10, audio_tokens: 400 },
            output_tokens: 30,
          },
        }),
      })),
    );
    const { transcribeAudioForm } = await import("@/lib/voice/transcribe");
    const form = new FormData();
    form.set("audio", new Blob(["x"], { type: "audio/webm" }));
    await transcribeAudioForm(form, "a.webm", { contractorId: "c1" });
    const arg = record.mock.calls[0]![0];
    expect(arg).toMatchObject({ contractorId: "c1", feature: "transcription" });
    expect(arg.usage.inputAudio).toBe(400);
    expect(JSON.stringify(arg)).not.toContain("Acacia");
    vi.unstubAllGlobals();
  });
});

describe("the margin query", () => {
  const sql = readFileSync(join(process.cwd(), "docs/queries/monthly-trade-margin.sql"), "utf8")
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");

  it("only reads", () => {
    expect(sql).not.toMatch(/\b(insert|update|delete|drop|alter|truncate|create|grant)\b/i);
    expect(sql.trim().toLowerCase().startsWith("with")).toBe(true);
  });

  it("covers every figure the brief asks for", () => {
    for (const col of [
      "ai_cost_gbp_pennies",
      "pay_by_bank_pennies",
      "motko_fees_pennies",
      "est_stripe_cost_pennies",
      "margin_pennies",
    ]) {
      expect(sql).toContain(col);
    }
  });
});
