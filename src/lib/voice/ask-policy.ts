import {
  CHECKLIST_QUESTIONS,
  CUSTOMER_NAME_QUESTION,
  getMissingCustomerDetails,
  getUnansweredChecklistQuestions,
  type SowState,
} from "@/lib/schemas/sow";

// VOICE-5: what Motko asks next, as a pure function of what the call has
// captured and what has already been put to the contractor. The v2 controller
// owns the conversation with this (see intake-machine.ts); the model no longer
// decides what to ask or when to wrap, it extracts and phrases.
//
// CLAUDE.md invariant: the required pricing slots -- crew, pricing mode,
// who supplies materials, material prices, working dates -- are ASKED OUT LOUD,
// never inferred. A slot is skipped only when the SoW already holds an answer or
// the contractor declined it; it is dropped after MAX_ATTEMPTS asks, not before.
//
// DECISION (areas/motko.md, 15 Dec): the site address is an optional "now or
// later" ask. It rides the last, combined, single-attempt ask beside the deadline
// and the agreed-cost/deposit question, is always declinable, and never holds the
// wrap.

export type AskGroup =
  | "description"
  | "customer_name"
  | "pricing"
  | "crew"
  | "materials"
  | "dates"
  | "extras";

export type Ask = {
  group: AskGroup;
  text: string;
  /** Optional asks are put once and never chased. */
  optional: boolean;
  /** Which attempt this is, from 1. */
  attempt: number;
};

export type AskHistory = {
  attempts: Partial<Record<AskGroup, number>>;
};

export const emptyAskHistory = (): AskHistory => ({ attempts: {} });

export const MAX_ASK_ATTEMPTS = 2;
const MAX_EXTRAS_ATTEMPTS = 1;

export const DESCRIPTION_ASK = "Talk me through the job, the rooms and the work involved.";

const GROUP_ORDER: AskGroup[] = [
  "description",
  "customer_name",
  "pricing",
  "crew",
  "materials",
  "dates",
  "extras",
];

const hasSiteAddress = (sow: SowState): boolean => Boolean(sow.site_address?.trim());

// The open parts of the final combined ask, in the order they are put.
const extrasOpen = (sow: SowState): { cost: boolean; deadline: boolean; address: boolean } => {
  const open = getUnansweredChecklistQuestions(sow);
  return {
    cost: open.includes("agreed_costs"),
    deadline: open.includes("deadline"),
    address: !hasSiteAddress(sow),
  };
};

const answered = (group: AskGroup, sow: SowState): boolean => {
  const open = getUnansweredChecklistQuestions(sow);
  switch (group) {
    case "description":
      return sow.rooms.length > 0;
    case "customer_name":
      return !getMissingCustomerDetails(sow).includes("customer_name");
    case "pricing":
      return !open.includes("duration");
    case "crew":
      return !open.includes("crew");
    case "materials":
      return !open.includes("materials_supply") && !open.includes("material_prices");
    case "dates":
      return !open.includes("working_dates");
    case "extras": {
      const e = extrasOpen(sow);
      return !e.cost && !e.deadline && !e.address;
    }
  }
};

const textFor = (group: AskGroup, sow: SowState): string => {
  switch (group) {
    case "description":
      return DESCRIPTION_ASK;
    case "customer_name":
      return CUSTOMER_NAME_QUESTION;
    case "pricing":
      return CHECKLIST_QUESTIONS.duration;
    case "crew":
      return CHECKLIST_QUESTIONS.crew;
    case "materials": {
      const open = getUnansweredChecklistQuestions(sow);
      // Who supplies first; what they charge for what they supply second.
      return open.includes("materials_supply")
        ? CHECKLIST_QUESTIONS.materials_supply
        : CHECKLIST_QUESTIONS.material_prices;
    }
    case "dates":
      return CHECKLIST_QUESTIONS.working_dates;
    case "extras": {
      const e = extrasOpen(sow);
      const parts: string[] = [];
      if (e.cost) parts.push("has anything been agreed on cost with the customer, like a deposit or a day rate");
      if (e.deadline) parts.push("is there a deadline the job has to be done by");
      if (e.address) parts.push("do you have the site address now, or shall we add it later");
      return `Last bits, and skip any you don't have yet: ${parts.join("; ")}?`;
    }
  }
};

const maxAttempts = (group: AskGroup): number =>
  group === "extras" ? MAX_EXTRAS_ATTEMPTS : MAX_ASK_ATTEMPTS;

/**
 * The next thing to put to the contractor, or null when nothing is left to ask.
 * An ask whose slot is answered or declined is skipped; one asked its maximum
 * number of times is not asked again.
 */
export const nextAsk = (sow: SowState | null, history: AskHistory): Ask | null => {
  if (!sow) {
    const used = history.attempts.description ?? 0;
    return used < MAX_ASK_ATTEMPTS
      ? { group: "description", text: DESCRIPTION_ASK, optional: false, attempt: used + 1 }
      : null;
  }
  for (const group of GROUP_ORDER) {
    if (answered(group, sow)) continue;
    const used = history.attempts[group] ?? 0;
    if (used >= maxAttempts(group)) continue;
    return {
      group,
      text: textFor(group, sow),
      optional: group === "extras",
      attempt: used + 1,
    };
  }
  return null;
};

// VOICE-8: the live checklist's rows. One source of truth with nextAsk: a row is
// "filled" by the same predicate that stops nextAsk asking for it.
export type RowId =
  | "customer"
  | "job"
  | "price"
  | "crew"
  | "materials"
  | "dates"
  | "deadline_deposit"
  | "site_address";

export type RowState = "empty" | "asking" | "filled" | "declined";

export type ChecklistRow = { id: RowId; label: string; optional: boolean; state: RowState };

export const checklistRows = (sow: SowState | null, ask: Ask | null): ChecklistRow[] => {
  const s = sow ?? null;
  const open = s ? getUnansweredChecklistQuestions(s) : [];
  const declined = s?.declined_slots ?? [];
  const isDeclined = (...ids: string[]) => ids.every((id) => declined.includes(id as never));
  const row = (
    id: RowId,
    label: string,
    optional: boolean,
    group: AskGroup,
    filled: boolean,
    wasDeclined: boolean,
  ): ChecklistRow => ({
    id,
    label,
    optional,
    // A declined slot is also "not open", so decline is checked first.
    state: wasDeclined
      ? "declined"
      : filled
        ? "filled"
        : ask?.group === group
          ? "asking"
          : "empty",
  });
  return [
    row("customer", "Customer", false, "customer_name", s ? answered("customer_name", s) : false, false),
    row("job", "Job", false, "description", s ? s.rooms.length > 0 : false, false),
    row("price", "Price", false, "pricing", s ? !open.includes("duration") : false, isDeclined("duration")),
    row("crew", "Crew", false, "crew", s ? !open.includes("crew") : false, isDeclined("crew")),
    row(
      "materials",
      "Materials",
      false,
      "materials",
      s ? answered("materials", s) : false,
      isDeclined("materials_supply"),
    ),
    row("dates", "Dates", false, "dates", s ? !open.includes("working_dates") : false, isDeclined("working_dates")),
    row(
      "deadline_deposit",
      "Deadline and deposit",
      true,
      "extras",
      s ? !open.includes("deadline") && !open.includes("agreed_costs") : false,
      isDeclined("deadline") || isDeclined("agreed_costs"),
    ),
    row("site_address", "Site address", true, "extras", s ? hasSiteAddress(s) : false, false),
  ];
};
