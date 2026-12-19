import {
  getMissingCustomerDetails,
  getUnansweredChecklistQuestions,
  getUnansweredRequiredChecklistQuestions,
  REQUIRED_CHECKLIST_QUESTIONS,
  type ChecklistQuestionId,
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

// One update_sow call as the eval saw it: which top-level fields the schema
// refused. A refused field is a slot the contractor answered that never landed.
export type EvalToolCall = {
  name: string;
  rejectedKeys: string[];
  // Top-level fields the call set, and how many turns had been spoken, so a
  // miss can be read against the conversation that produced it.
  keys?: string[];
  afterTurn?: number;
  // Why the schema refused it, for reading a rejected call.
  issues?: string[];
};

export type EvalRunRecord = {
  scenarioId: string;
  turns: EvalTurn[];
  finalSow: SowState | null;
  endedReason: string;
  customerNameAsked: boolean;
  spokenQuestions: number;
  requiredSlotsAsked: string[];
  toolCalls?: EvalToolCall[];
};

// Why a required slot ended the call open (Stage 1 item 3). Fixed in this order
// of frequency, so the first cause that applies is the one reported.
export type MissCause =
  | "persona_never_gave" // the job sheet never held it: not Motko's miss
  | "never_asked" // Motko never put the question
  | "extracted_but_rejected" // the answer arrived in a field the schema refused
  | "asked_not_extracted"; // asked, answered (or not), and nothing was recorded

export type SlotMiss = { slot: ChecklistQuestionId; cause: MissCause };

export type EvalMetrics = {
  requiredSlotCompletion: number; // 0..1, over slots the contractor could have answered
  requiredSlotsOpen: string[];
  misses: SlotMiss[];
  customerNameAsked: boolean;
  customerNameVolunteered: boolean;
  customerNameCaptured: boolean;
  spokenQuestions: number;
  questionsForAnsweredSlots: number;
  endedOnCap: boolean;
  sendable: boolean; // every answerable required slot filled, name captured, not cap-ended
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

// Eval slot -> checklist slots it covers.
const CHECKLIST_FOR_SLOT: Record<EvalSlotId, ChecklistQuestionId[]> = {
  name: [],
  pricing: ["duration", "agreed_costs"],
  crew: ["crew"],
  materials: ["materials_supply", "material_prices"],
  dates: ["working_dates"],
};

// Checklist slot -> eval slot, for the scripted scenarios' `declines`.
const slotFor = (checklistId: string): EvalSlotId => {
  if (checklistId === "crew") return "crew";
  if (checklistId === "materials_supply" || checklistId === "material_prices") return "materials";
  if (checklistId === "working_dates") return "dates";
  return "pricing";
};

// Fields of an update_sow delta each checklist slot is written through, so a
// refused field can be tied back to the slot it cost.
const FIELDS_FOR_CHECKLIST: Record<ChecklistQuestionId, string[]> = {
  crew: ["labour_plan"],
  duration: ["pricing", "labour_plan"],
  materials_supply: ["materials_supply"],
  material_prices: ["stated_prices", "materials_mentioned"],
  working_dates: ["labour_plan"],
  deadline: ["deadline"],
  agreed_costs: ["agreed_costs"],
};

const askedChecklistSlots = (run: EvalRunRecord): Set<string> => {
  const asked = new Set<string>(run.requiredSlotsAsked);
  for (const turn of run.turns) {
    if (turn.speaker !== "assistant") continue;
    for (const slot of slotsAskedBy(turn.text)) {
      for (const id of CHECKLIST_FOR_SLOT[slot]) asked.add(id);
    }
  }
  return asked;
};

export const classifyMisses = (
  scenario: VoiceEvalScenario,
  run: EvalRunRecord,
  open: ChecklistQuestionId[],
): SlotMiss[] => {
  const lacks = new Set<string>(scenario.sheet?.lacks ?? []);
  const asked = askedChecklistSlots(run);
  const rejected = new Set<string>((run.toolCalls ?? []).flatMap((c) => c.rejectedKeys));
  return open.map((slot) => {
    if (lacks.has(slot)) return { slot, cause: "persona_never_gave" as const };
    if (!asked.has(slot)) return { slot, cause: "never_asked" as const };
    const fields = [...FIELDS_FOR_CHECKLIST[slot], "declined_slots"];
    if (fields.some((f) => rejected.has(f))) return { slot, cause: "extracted_but_rejected" as const };
    return { slot, cause: "asked_not_extracted" as const };
  });
};

// True when the contractor said the customer's name before Motko ever asked it.
// From the transcript, so a persona that volunteers it when it feels like it is
// judged by what happened, not by what the scenario promised.
const nameVolunteeredIn = (scenario: VoiceEvalScenario, run: EvalRunRecord): boolean => {
  const name = scenario.sheet?.customerName;
  if (!name) return scenario.volunteers.includes("name");
  for (const turn of run.turns) {
    if (turn.speaker === "assistant" && slotsAskedBy(turn.text).includes("name")) return false;
    if (turn.speaker === "contractor" && turn.text.toLowerCase().includes(name.toLowerCase())) return true;
  }
  return false;
};

export const scoreRun = (scenario: VoiceEvalScenario, run: EvalRunRecord): EvalMetrics => {
  const open = run.finalSow
    ? getUnansweredRequiredChecklistQuestions(run.finalSow)
    : [...REQUIRED_CHECKLIST_QUESTIONS];
  const lacks = new Set<string>(scenario.sheet?.lacks ?? []);
  // A slot the contractor refused is an answer, not a gap; a slot the job sheet
  // never held could not have been answered, so it is not Motko's miss either.
  const refused = (id: ChecklistQuestionId) =>
    scenario.declines.includes(slotFor(id)) && !scenario.sheet;
  const answerable = REQUIRED_CHECKLIST_QUESTIONS.filter((id) => !lacks.has(id) && !refused(id));
  const countedOpen = open.filter((id) => !lacks.has(id) && !refused(id));
  const misses = classifyMisses(
    scenario,
    run,
    open.filter((id) => !refused(id)),
  );

  let reasked = 0;
  for (const turn of run.turns) {
    if (turn.speaker !== "assistant") continue;
    for (const slot of slotsAskedBy(turn.text)) {
      if (slotAnswered(slot, turn.sowAtTurn)) reasked += 1;
    }
  }

  const captured = run.finalSow
    ? !getMissingCustomerDetails(run.finalSow).includes("customer_name")
    : false;
  const endedOnCap = run.endedReason === "cap_questions" || run.endedReason === "cap_time";
  const completion = answerable.length
    ? (answerable.length - countedOpen.length) / answerable.length
    : 1;

  return {
    requiredSlotCompletion: completion,
    requiredSlotsOpen: countedOpen,
    misses,
    customerNameAsked: run.customerNameAsked,
    customerNameVolunteered: nameVolunteeredIn(scenario, run),
    customerNameCaptured: captured,
    spokenQuestions: run.spokenQuestions,
    questionsForAnsweredSlots: reasked,
    endedOnCap,
    sendable: countedOpen.length === 0 && captured && !endedOnCap,
  };
};

export type EvalSummary = {
  runs: number;
  requiredSlotCompletion: number;
  sendableRate: number;
  customerNameAskedRate: number; // over runs where the name was not volunteered
  spokenQuestionsMean: number;
  questionsForAnsweredSlots: number;
  capEndings: number;
  missCauses: Record<MissCause, number>;
};

export const summarise = (metrics: EvalMetrics[]): EvalSummary => {
  const n = metrics.length || 1;
  const needName = metrics.filter((m) => !m.customerNameVolunteered);
  const missCauses: Record<MissCause, number> = {
    persona_never_gave: 0,
    never_asked: 0,
    extracted_but_rejected: 0,
    asked_not_extracted: 0,
  };
  for (const m of metrics) for (const miss of m.misses ?? []) missCauses[miss.cause] += 1;
  return {
    runs: metrics.length,
    requiredSlotCompletion: metrics.reduce((a, m) => a + m.requiredSlotCompletion, 0) / n,
    sendableRate: metrics.filter((m) => m.sendable).length / n,
    customerNameAskedRate: needName.length
      ? needName.filter((m) => m.customerNameAsked).length / needName.length
      : 1,
    spokenQuestionsMean: metrics.reduce((a, m) => a + m.spokenQuestions, 0) / n,
    questionsForAnsweredSlots: metrics.reduce((a, m) => a + m.questionsForAnsweredSlots, 0),
    capEndings: metrics.filter((m) => m.endedOnCap).length,
    missCauses,
  };
};
