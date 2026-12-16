import {
  getMissingCustomerDetails,
  getUnansweredChecklistQuestions,
  getUnansweredRequiredChecklistQuestions,
  REQUIRED_CHECKLIST_QUESTIONS,
  type SowState,
} from "@/lib/schemas/sow";
import type { EvalSlotId, VoiceEvalScenario } from "./scenario";

// VOICE-9: what a text-mode run is scored on. Pure, so the scoring has its own
// tests and a baseline can be compared with a later run on the same footing.

export type EvalTurn = {
  speaker: "assistant" | "contractor";
  text: string;
  // The SoW as it stood when an ASSISTANT turn was spoken (the question was
  // asked against this state). Null for contractor turns.
  sowAtTurn: SowState | null;
};

export type EvalRunRecord = {
  scenarioId: string;
  turns: EvalTurn[];
  finalSow: SowState | null;
  endedReason: string;
  customerNameAsked: boolean;
  spokenQuestions: number;
  requiredSlotsAsked: string[];
};

export type EvalMetrics = {
  requiredSlotCompletion: number; // 0..1
  requiredSlotsOpen: string[];
  customerNameAsked: boolean;
  customerNameVolunteered: boolean;
  customerNameCaptured: boolean;
  spokenQuestions: number;
  questionsForAnsweredSlots: number;
  endedOnCap: boolean;
};

// Which slot an assistant turn is asking about. A heuristic over wording, and
// deliberately generous: it exists to catch Motko asking again for something
// the SoW already holds, not to grade the phrasing.
const SLOT_PATTERNS: Record<EvalSlotId, RegExp> = {
  name: /\b(customer'?s? name|who'?s (this|the) (quote|job) for|who is (this|the) (quote|job) for|name of the customer|what'?s their name)\b/i,
  pricing: /\b(fixed price|day ?rate|day-rate|priced? (by|as|per)|charge by the day|by the day or|price (it|this) (as|by))\b/i,
  crew: /\b(who'?s (on|working)|how many (of you|people|men|lads)|anyone (else|helping)|just you|crew|on the job with)\b/i,
  materials: /\b(who'?s (supplying|buying|providing|getting) (the )?materials|materials? (supplied|supply)|supplying the materials|are you (supplying|providing|buying))\b/i,
  dates: /\b(when (are you|do you|will you|can you|is it|are they) (start|starting|doing|due|going)|what dates|working dates|start date|which days)\b/i,
};

export const slotsAskedBy = (text: string): EvalSlotId[] =>
  (Object.keys(SLOT_PATTERNS) as EvalSlotId[]).filter(
    (id) => SLOT_PATTERNS[id].test(text) && text.includes("?"),
  );

const slotAnswered = (id: EvalSlotId, sow: SowState | null): boolean => {
  if (!sow) return false;
  switch (id) {
    case "name":
      return !getMissingCustomerDetails(sow).includes("customer_name");
    case "pricing":
      // The pricing-mode slot (fixed / days / calculated, with its companion
      // value), which the checklist calls `duration`.
      return !getUnansweredChecklistQuestions(sow).includes("duration");
    case "crew":
      return !getUnansweredChecklistQuestions(sow).includes("crew");
    case "materials":
      return !getUnansweredChecklistQuestions(sow).includes("materials_supply");
    case "dates":
      return !getUnansweredChecklistQuestions(sow).includes("working_dates");
  }
};

export const scoreRun = (scenario: VoiceEvalScenario, run: EvalRunRecord): EvalMetrics => {
  const open = run.finalSow
    ? getUnansweredRequiredChecklistQuestions(run.finalSow)
    : [...REQUIRED_CHECKLIST_QUESTIONS];
  const total = REQUIRED_CHECKLIST_QUESTIONS.length;
  // A slot the contractor refused is an answer, not a gap.
  const declinedOpen = open.filter((id) => !scenario.declines.includes(slotFor(id)));

  let reasked = 0;
  for (const turn of run.turns) {
    if (turn.speaker !== "assistant") continue;
    for (const slot of slotsAskedBy(turn.text)) {
      if (slotAnswered(slot, turn.sowAtTurn)) reasked += 1;
    }
  }

  return {
    requiredSlotCompletion: (total - declinedOpen.length) / total,
    requiredSlotsOpen: declinedOpen,
    customerNameAsked: run.customerNameAsked,
    customerNameVolunteered: scenario.volunteers.includes("name"),
    customerNameCaptured: run.finalSow
      ? !getMissingCustomerDetails(run.finalSow).includes("customer_name")
      : false,
    spokenQuestions: run.spokenQuestions,
    questionsForAnsweredSlots: reasked,
    endedOnCap: run.endedReason === "cap_questions" || run.endedReason === "cap_time",
  };
};

const slotFor = (checklistId: string): EvalSlotId => {
  if (checklistId === "crew") return "crew";
  if (checklistId === "materials_supply") return "materials";
  if (checklistId === "working_dates") return "dates";
  if (checklistId === "agreed_costs" || checklistId === "duration") return "pricing";
  return "pricing";
};

export type EvalSummary = {
  runs: number;
  requiredSlotCompletion: number;
  customerNameAskedRate: number; // over runs where the name was not volunteered
  spokenQuestionsMean: number;
  questionsForAnsweredSlots: number;
  capEndings: number;
};

export const summarise = (metrics: EvalMetrics[]): EvalSummary => {
  const n = metrics.length || 1;
  const needName = metrics.filter((m) => !m.customerNameVolunteered);
  return {
    runs: metrics.length,
    requiredSlotCompletion: metrics.reduce((a, m) => a + m.requiredSlotCompletion, 0) / n,
    customerNameAskedRate: needName.length
      ? needName.filter((m) => m.customerNameAsked).length / needName.length
      : 1,
    spokenQuestionsMean: metrics.reduce((a, m) => a + m.spokenQuestions, 0) / n,
    questionsForAnsweredSlots: metrics.reduce((a, m) => a + m.questionsForAnsweredSlots, 0),
    capEndings: metrics.filter((m) => m.endedOnCap).length,
  };
};
