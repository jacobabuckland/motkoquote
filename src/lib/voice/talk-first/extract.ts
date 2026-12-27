import Anthropic from "@anthropic-ai/sdk";
import { DRAFTING_MODEL } from "@/lib/models";
import {
  EMPTY_SOW_STATE,
  mergeSowToolDelta,
  SOW_DELTA_TOOL_PARAMETERS,
  type SowState,
} from "@/lib/schemas/sow";
import type { AiUsageContext } from "@/lib/ai-usage/context";
import { recordAiUsage } from "@/lib/ai-usage/record";
import { usageFromAnthropic } from "@/lib/ai-usage/estimate";

// VOICE-10 (spike): the single extraction pass for talk-first capture. One
// transcript in, one SowState out, through the SAME update_sow schema and the
// SAME deterministic merge the live voice call uses -- so what comes out is
// exactly what the existing drafting input already accepts.
//
// This prompt lives here and not in job-intake-prompt.ts on purpose: that file
// is the live conversation's, and the brief bars new rules going into it.

export const TALK_FIRST_EXTRACTION_SYSTEM =
  "You read the transcript of a UK tradesperson describing a job to quote, and file what THEY SAID " +
  "by calling record_job once. You never ask anything and never speak to them.\n" +
  "Rules:\n" +
  "- Record only facts the contractor stated. Never infer a slot they did not address: if they did not " +
  "say who supplies the materials, leave materials_supply out. If they did not say how it is priced, " +
  "leave pricing out. If they did not say who is on the job, leave labour_plan.crew_description out. " +
  "Leaving a slot out is correct; the screen will ask them.\n" +
  "- Never invent a price, a rate or a quantity. A price goes in only if the contractor said that figure.\n" +
  "- 'It's a fixed price of six hundred' is pricing.mode 'fixed' with fixed_amount 600. A day count with no " +
  "price is pricing.mode 'days' with labour_plan.duration_days.\n" +
  "- A filler word ('yeah', 'ok') is not an answer to anything.\n" +
  "- If they correct themselves, record the corrected fact only.\n" +
  "- The customer's name only if they said it.";

const RECORD_JOB_TOOL = {
  name: "record_job",
  description:
    "Record everything the contractor stated about the job in one call. Only include what was said.",
  input_schema: SOW_DELTA_TOOL_PARAMETERS as unknown as Anthropic.Tool["input_schema"],
};

/**
 * Folds the model's tool input into a SowState. Pure, so it is testable without
 * a model: a missing or malformed input yields the empty state, never a throw,
 * because the contractor can still answer every card by hand.
 */
export const sowFromExtraction = (toolInput: unknown): SowState => {
  if (toolInput == null || typeof toolInput !== "object") return EMPTY_SOW_STATE;
  try {
    return mergeSowToolDelta(null, toolInput);
  } catch {
    return EMPTY_SOW_STATE;
  }
};

export const extractSowFromTranscript = async (
  transcript: string,
  usage?: AiUsageContext,
): Promise<SowState> => {
  const text = transcript.trim();
  if (!text) return EMPTY_SOW_STATE;

  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const message = await client.messages.create({
    model: DRAFTING_MODEL,
    // Extraction wants determinism; not the drafting knob.
    temperature: 0,
    max_tokens: 2048,
    system: TALK_FIRST_EXTRACTION_SYSTEM,
    tools: [RECORD_JOB_TOOL],
    tool_choice: { type: "tool", name: "record_job" },
    messages: [{ role: "user", content: `Transcript:\n"""\n${text}\n"""` }],
  });

  recordAiUsage({
    contractorId: usage?.contractorId ?? null,
    jobId: usage?.jobId,
    feature: "talk_first_extract",
    provider: "anthropic",
    model: DRAFTING_MODEL,
    usage: usageFromAnthropic(message.usage),
  });

  const block = message.content.find((part) => part.type === "tool_use");
  return sowFromExtraction(block && block.type === "tool_use" ? block.input : null);
};
