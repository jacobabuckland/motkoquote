import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { PRICE_TABLE_DATE } from "@/lib/ai-usage/prices";
import { estimateCostUsd, type AiTokenUsage } from "@/lib/ai-usage/estimate";

export type AiFeature =
  | "quote_draft"
  | "sow_narrative"
  | "talk_first_extract"
  | "chase_copy"
  | "receipt_extract"
  | "assistant_chat"
  | "transcription"
  | "embedding"
  | "voice_realtime";

export type AiUsageEvent = {
  /** Null where the call has no signed-in trade behind it. */
  contractorId: string | null;
  jobId?: string | null;
  feature: AiFeature;
  provider: "anthropic" | "openai";
  model: string;
  usage: AiTokenUsage;
  /** 'client_estimate' where the browser reported it (the Realtime session). */
  source?: "server" | "client_estimate";
};

/**
 * The row to store. Pure, so it is tested without a database.
 *
 * Holds counts, a model name, a feature name, ids and a cost. NEVER a prompt, a
 * transcript, a response or any customer detail — there is no field for one.
 */
export const usageRow = (event: AiUsageEvent) => ({
  contractor_id: event.contractorId,
  job_id: event.jobId ?? null,
  feature: event.feature,
  provider: event.provider,
  model: event.model,
  input_text_tokens: event.usage.inputText ?? 0,
  input_audio_tokens: event.usage.inputAudio ?? 0,
  cached_text_tokens: event.usage.cachedInputText ?? 0,
  cached_audio_tokens: event.usage.cachedInputAudio ?? 0,
  cache_write_tokens: event.usage.cacheWriteText ?? 0,
  output_text_tokens: event.usage.outputText ?? 0,
  output_audio_tokens: event.usage.outputAudio ?? 0,
  estimated_cost_usd: estimateCostUsd(event.model, event.usage),
  price_table_date: PRICE_TABLE_DATE,
  source: event.source ?? "server",
});

const write = async (event: AiUsageEvent): Promise<void> => {
  try {
    const admin = createAdminClient();
    const row = usageRow(event);
    // A caller that knows the job but not the trade (the chase cron reads the
    // job, not its owner) leaves the trade empty; it is resolved here so the
    // cost still lands against them.
    if (!row.contractor_id && row.job_id) {
      const { data: job } = await admin
        .from("jobs")
        .select("contractor_id")
        .eq("id", row.job_id)
        .maybeSingle();
      row.contractor_id = (job?.contractor_id as string | undefined) ?? null;
    }
    const { error } = await admin.from("ai_usage_events").insert(row);
    if (error) console.error("[ai_usage] write failed", { feature: event.feature, code: error.code });
  } catch (err) {
    console.error("[ai_usage] write failed", {
      feature: event.feature,
      message: err instanceof Error ? err.message : "unknown",
    });
  }
};

/**
 * Records one AI call. NEVER throws and is never awaited by the caller, so a
 * failed or slow write cannot break or delay the feature that made the call.
 *
 * Scheduled with `after()` where a request is in flight, so the platform keeps
 * the work alive past the response; outside a request (a script, a test) `after`
 * refuses and the write simply runs in the background.
 */
export const recordAiUsage = (event: AiUsageEvent): void => {
  try {
    after(() => write(event));
  } catch {
    void write(event);
  }
};
