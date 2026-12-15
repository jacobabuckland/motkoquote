import {
  getUnansweredChecklistQuestions,
  type ChecklistQuestionId,
  type SowDelta,
  type SowState,
} from "@/lib/schemas/sow";

// VOICE-10 (spike): talk-first capture. The contractor talks, one extraction
// pass fills what it can, and whatever the REQUIRED slots still lack becomes a
// tap-to-answer card. This file is the pure half: which cards are open, and
// what each answer writes. Nothing here is spoken, and nothing is inferred --
// a card only closes on an explicit tap (or an explicit "later"), which is the
// CLAUDE.md invariant carried over to a screen instead of a voice.

export type GapId =
  | "customer_name"
  | "duration"
  | "crew"
  | "materials_supply"
  | "material_prices"
  | "working_dates";

/** Order the cards are shown in: name first (it titles the quote), then price. */
const GAP_ORDER: GapId[] = [
  "customer_name",
  "duration",
  "crew",
  "materials_supply",
  "material_prices",
  "working_dates",
];

const CHECKLIST_GAPS: ReadonlySet<ChecklistQuestionId> = new Set<ChecklistQuestionId>([
  "duration",
  "crew",
  "materials_supply",
  "material_prices",
  "working_dates",
]);

/** The cards still open for this SoW, in display order. */
export const openGaps = (sow: SowState): GapId[] => {
  const open = new Set<GapId>();
  if (!sow.customer_name?.trim()) open.add("customer_name");
  for (const id of getUnansweredChecklistQuestions(sow)) {
    if (CHECKLIST_GAPS.has(id)) open.add(id as GapId);
  }
  return GAP_ORDER.filter((id) => open.has(id));
};

/** What a tap on a card means. One shape per card; `later` is an explicit decline. */
export type GapAnswer =
  | { gap: "customer_name"; name: string }
  | { gap: "duration"; mode: "days"; days: number }
  | { gap: "duration"; mode: "fixed"; amount: number }
  | { gap: "duration"; mode: "calculated" }
  | { gap: "crew"; people: 1 }
  | { gap: "crew"; people: number; description: string }
  | { gap: "materials_supply"; responsibility: "contractor" | "customer" | "split" }
  | { gap: "material_prices" }
  | { gap: "working_dates"; dates: string }
  | { gap: Exclude<GapId, "customer_name">; later: true };

// Not shown to the customer: quantity_guidance only decides whether the slot
// counts as answered. Said plainly so a reader of sow_json can see the answer
// came from a tap, not from the call.
const ANSWERED_ON_SCREEN = "Not specified (answered on screen)";

/**
 * The delta a card's answer writes. Deterministic, and it goes through the same
 * merge as every voice update_sow call, so the stored SoW cannot tell the
 * difference between a spoken answer and a tapped one beyond this marker.
 */
export const deltaForAnswer = (answer: GapAnswer, sow: SowState): SowDelta => {
  if ("later" in answer) {
    // D14: a declined slot is recorded as declined, which is not the same fact
    // as a slot nobody got to.
    return { declined_slots: [answer.gap] };
  }
  switch (answer.gap) {
    case "customer_name":
      return { customer_name: answer.name.trim() };
    case "duration":
      if (answer.mode === "days") {
        return {
          pricing: { mode: "days" },
          labour_plan: { duration_days: answer.days },
        };
      }
      if (answer.mode === "fixed") {
        return { pricing: { mode: "fixed", fixed_amount: answer.amount } };
      }
      return { pricing: { mode: "calculated" } };
    case "crew":
      return {
        labour_plan: {
          people_count: answer.people,
          crew_description: "description" in answer ? answer.description.trim() : "just me",
        },
      };
    case "materials_supply": {
      const named = sow.materials_mentioned;
      return {
        materials_supply: {
          responsibility: answer.responsibility,
          contractor_supplied: answer.responsibility === "customer" ? [] : named,
          customer_supplied: answer.responsibility === "customer" ? named : [],
          quantity_guidance: named.length > 0 ? undefined : ANSWERED_ON_SCREEN,
        },
      };
    }
    case "material_prices":
      // Nothing to write: the contractor prices the lines in the editor, and
      // Motko will not invent a figure (D16). Declining is the honest record.
      return { declined_slots: ["material_prices"] };
    case "working_dates":
      return { labour_plan: { working_dates: answer.dates.trim() } };
  }
};
