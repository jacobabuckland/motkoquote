import { z } from "zod";

// VOICE-9: a scripted contractor for the text-mode eval. The contractor does not
// listen to the question the way a person does; each scripted reply is released
// when the assistant's last turn matches its `when` pattern, once, and anything
// unmatched gets `fallback`. That is enough to tell whether the controller and
// prompt ASK for what they must, which is what the eval is for.

export const slotIdSchema = z.enum(["name", "pricing", "crew", "materials", "dates"]);
export type EvalSlotId = z.infer<typeof slotIdSchema>;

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
