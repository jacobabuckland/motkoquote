import { z } from "zod";
import { CHECKLIST_QUESTION_IDS } from "@/lib/schemas/sow";

// VOICE-9: a contractor for the text-mode eval. Two ways to play one:
//
//   * persona (default, Stage 1): a separate model call is handed a hidden JOB
//     SHEET (the facts) and a STYLE (how this person talks). It answers what it
//     is asked and what its style makes it volunteer, and may need asking twice.
//     It never sees the expected slot list.
//   * scripted: the original `opening` / `replies` / `fallback`, kept so the
//     12 baseline runs stay comparable (`--contractor scripted`).

export const slotIdSchema = z.enum(["name", "pricing", "crew", "materials", "dates"]);
export type EvalSlotId = z.infer<typeof slotIdSchema>;

export const contractorStyleSchema = z.enum([
  "terse",
  "rambling",
  "volunteers",
  "forgetful",
  "self-correcting",
  "answers-early",
  "yeah-only",
]);
export type ContractorStyle = z.infer<typeof contractorStyleSchema>;

export const jobSheetSchema = z.object({
  // Plain-language facts, as the contractor would know them. Stated once, here;
  // the persona is told nothing else about the job.
  facts: z.array(z.string().min(1)).min(1),
  // Required checklist slots the sheet never contained. The persona does not
  // know these and says so, so a run is not marked down for failing to capture
  // something nobody could have said.
  lacks: z.array(z.enum(CHECKLIST_QUESTION_IDS)).default([]),
  // Said when asked who the quote is for, or volunteered by a volunteering style.
  customerName: z.string().default("Test Customer"),
});
export type JobSheet = z.infer<typeof jobSheetSchema>;

export const scenarioSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  // Where the scenario came from, in a line. No real names, addresses or numbers.
  basis: z.string().min(1),
  personalisation: z
    .object({
      firstName: z.string().nullable().optional(),
      trade: z.string().nullable().optional(),
      isFirstJob: z.boolean().optional(),
      hasDayRate: z.boolean().optional(),
      teamMembers: z
        .array(
          z.object({
            name: z.string(),
            role: z.string().nullable().optional(),
            day_rate: z.number().nullable().optional(),
          }),
        )
        .optional(),
    })
    .default({}),
  sheet: jobSheetSchema.optional(),
  style: contractorStyleSchema.default("terse"),
  // --- scripted contractor -------------------------------------------------
  // What the contractor says when the call opens and they have the floor.
  opening: z.string().min(1),
  replies: z.array(z.object({ when: z.string().min(1), say: z.string().min(1) })).default([]),
  fallback: z.string().default("Yeah, that's it."),
  // Slots the contractor volunteers unprompted, so asking for them is waste
  // (and the customer name being volunteered excuses the name question).
  volunteers: z.array(slotIdSchema).default([]),
  // Slots the contractor refuses when asked; a decline is an answer.
  declines: z.array(slotIdSchema).default([]),
});

export type VoiceEvalScenario = z.infer<typeof scenarioSchema>;

export const parseScenario = (input: unknown): VoiceEvalScenario => scenarioSchema.parse(input);
