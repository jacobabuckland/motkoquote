import { z } from "zod";
import { nullishString, materialsSupplySchema, type JobExtraction } from "@/lib/schemas/job";
import { statedPriceSchema } from "@/lib/schemas/stated-price";

// The single list. It was hand-duplicated as a zod enum in four places —
// sowStateSchema, sowDeltaSchema and twice in completeSowSchema — and adding
// "working_dates" to the type broke every one of them, which is the drift this
// removes. Anything that needs the enum builds it from here.
export const CHECKLIST_QUESTION_IDS = [
  "crew",
  "duration",
  "materials_supply",
  // What the materials COST, which `materials_supply` never asked. That slot
  // asks who supplies them, roughly how many, and what specifically -- three
  // questions, none of them a price -- so it could be answered in full with no
  // figure anywhere in the call. Motko does not invent a material price (D16),
  // so nobody asking means nobody charging: reported 21 Sep, a contractor who
  // listed plaster and scrim tape, was told "that's noted", and got a quote
  // whose every material line read "Not priced".
  "material_prices",
  "working_dates",
  "deadline",
  "agreed_costs",
] as const;

export type ChecklistQuestionId = (typeof CHECKLIST_QUESTION_IDS)[number];

// What `unasked_required` may name, which is deliberately WIDER than the
// checklist. VOICE-3 reports a call that ended without the customer's name,
// contact or site address through the same list as the scope slots, because to
// the job page they are the same fact: something required was never captured.
//
// `declined_slots` stays on CHECKLIST_QUESTION_IDS alone, and that asymmetry is
// the point. A contractor declines to name a day rate or a deadline; nobody
// declines to have a name. Widening it would invite a "customer refused to give
// their name" state that stops the app ever asking again — the opposite of what
// VOICE-3 is for.
export const UNASKED_REQUIRED_IDS = [
  ...CHECKLIST_QUESTION_IDS,
  "customer_name",
  "customer_contact",
  "site_address",
] as const;

export const sowRoomSchema = z.object({
  name: z.string(),
  dimensions: nullishString,
  work_items: z.array(z.string()).default([]),
});

export type SowRoom = z.infer<typeof sowRoomSchema>;

// Delta-only shape for a room: same as SowRoom, plus an optional list of
// previously-reported work items to drop from this room. This is the
// mechanism that makes corrections ("fourteen sockets... actually it's
// ten") actually work — work_items is otherwise append-only (see
// mergeSowDelta), so without an explicit removal signal a corrected-away
// fact would linger alongside its replacement forever.
export const sowRoomDeltaSchema = sowRoomSchema.extend({
  removed_work_items: z.array(z.string()).default([]),
});

export type SowRoomDelta = z.infer<typeof sowRoomDeltaSchema>;

/**
 * One named person and the days they are on site.
 *
 * This is what a contractor with a crew actually says — "me four days, Daniel
 * five, Liam three" — and before it existed there was nowhere for it to go.
 * `people_count` and `duration_days` answer HOW MANY and HOW LONG; the split
 * across the crew is a third fact, and it is the one that prices the job,
 * because the people are on different rates.
 *
 * Voice runs 16-20 show what its absence costs. Run 16's 2/3/1 was recorded as
 * `people_count: 3, duration_days: 2` and billed two days each — the right
 * total person-days at the wrong rates, £1,240 against £1,310. Run 18 put the
 * SUM of the person-days into `duration_days` and left `people_count` null; run
 * 20 put the owner's own days there and left it null too. Both of those made
 * #768's crew-day ceiling inert, since it needs both fields — so the guard was
 * absent in exactly the two runs that overbilled.
 */
const crewMemberDaysSchema = z.object({
  // As the contractor said it: "me", "Daniel", "the labourer".
  name: z.string(),
  days: z.number().positive(),
});

export type CrewMemberDays = z.infer<typeof crewMemberDaysSchema>;

// The model writes 0 for "not said". Zero people or zero days is never a real
// answer, and a strict positive() rejected the whole labour_plan with it, losing
// the crew the contractor had just described. Read a non-positive number as
// unknown instead.
const unknownIfNotPositive = (v: unknown): unknown =>
  typeof v === "number" && !(v > 0) ? null : v;

// The model sometimes sends the address as an object ({ line1, postcode }). Join
// what it gave, in its order, rather than rejecting the field.
const addressToString = (v: unknown): unknown => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return v;
  const parts = Object.values(v as Record<string, unknown>).filter(
    (x): x is string => typeof x === "string" && x.trim() !== "",
  );
  return parts.length > 0 ? parts.join(", ") : null;
};

const labourPlanSchema = z.object({
  people_count: z.preprocess(unknownIfNotPositive, z.number().int().positive().nullable().default(null)),
  duration_days: z.preprocess(unknownIfNotPositive, z.number().positive().nullable().default(null)),
  // Nullish rather than defaulted, so ABSENT is a state the type allows and
  // absent means "nobody said" — the safe branch. #762 made `labour_plan`
  // itself required and broke seventeen literals across two frozen acceptance
  // files; the lesson is in CompileContext.labour_plan and applies here.
  // A person listed with 0 days is "not said", not a crew member; drop the entry
  // rather than rejecting the whole plan with it.
  crew_days: z
    .preprocess(
      (v) =>
        Array.isArray(v)
          ? v.filter((m) => !(typeof m === "object" && m !== null && !((m as { days?: unknown }).days as number > 0)))
          : v,
      z.array(crewMemberDaysSchema),
    )
    .nullish(),
  // Who, in plain words — "just me", "me and a labourer", "with a
  // subcontractor for the wiring". Distinct from people_count (a number):
  // this answers checklist question 1 (who's on site), people_count/
  // duration_days answer question 2 (how many days).
  crew_description: nullishString,
  // WHEN the work is scheduled, in the contractor's own words — "Tuesday and
  // Wednesday the fifteenth and sixteenth of September".
  //
  // Distinct from duration_days (how LONG) and from deadline.job_by (the date
  // it must be finished BY). All three were being collapsed: a job dictated as
  // "two days, the fifteenth and sixteenth, needed by the twenty-second"
  // reached the customer as "Approx. 2 working days" and a deadline, with the
  // actual working dates dropped entirely. The customer could not tell when
  // anyone was turning up.
  //
  // Free text rather than a parsed date range: the contractor says these in a
  // dozen shapes, and a parser that guesses a year or a start date would
  // invent a commitment nobody made.
  working_dates: nullishString,
});

export type LabourPlan = z.infer<typeof labourPlanSchema>;

const deadlineSchema = z.object({
  // "Quote needed by Friday" — pressure on when the QUOTE is due.
  quote_by: nullishString,
  // "Job done before Christmas" — pressure on when the WORK is due.
  job_by: nullishString,
});

export type Deadline = z.infer<typeof deadlineSchema>;

// Checklist question 3: what materials are being supplied and by whom.
// materialsSupplySchema itself lives in job.ts (imported above) — see
// comment there. Nullable at the SowState level (null = not yet
// addressed); once set, even with both arrays empty, it means the
// contractor was asked and confirmed there's nothing notable — same
// convention as labour_plan/deadline below.

// Checklist question 5: costs already agreed with the customer before the
// quote is drafted. These, once set, override anything the pricing engine
// would otherwise calculate (see applyAgreedDayRate/applyAgreedFixedPrice).
const agreedCostsSchema = z.object({
  day_rate: z.number().positive().nullable().default(null),
  fixed_price: z.number().positive().nullable().default(null),
  deposit_amount: z.number().positive().nullable().default(null),
  // THE DEPOSIT AS A PERCENTAGE, which is how a trade says it and how the rest
  // of the app already stores it -- `contracts.deposit_pct`, and the quote
  // editor's field, which takes "25%" and converts against the total.
  //
  // A SEPARATE FIELD FROM deposit_amount, and that is the whole point of it.
  // "Twenty five" said of a deposit means 25% far more often than it means
  // twenty five pounds, and the two are not close: on a GBP 2,000 quote they
  // are GBP 500 and GBP 25. One field taking both would have to guess, and the
  // guess is the customer's money.
  deposit_pct: z.number().min(0).max(100).nullable().default(null),
  notes: nullishString,
  // "I asked, and nothing had been agreed" — a real answer, recorded as one.
  //
  // Until 12 Sep the OBJECT'S PRESENCE meant that, so `{}` answered the slot
  // forever and the tool description told the model to send exactly that. It
  // never actually fired — 25 SoWs in production, 2 with agreed_costs, both
  // carrying a figure, zero empty objects — but it was one obedient model away
  // from answering this slot on every call without a word being exchanged,
  // and the deposit work (#709) cannot stand on a slot that silence satisfies.
  //
  // Optional, so every SoW written before this parses unchanged. An old row
  // with a figure stays answered on the figure; an old row with a bare `{}`
  // becomes unanswered, which is correct and affects nothing in production.
  nothing_agreed: z.boolean().optional(),
});

export type AgreedCosts = z.infer<typeof agreedCostsSchema>;

// How the contractor wants THIS job priced — asked once scope is clear.
//  - "days":       state duration (+ crew) → labour computed from rates.
//                  Overlaps the labour_plan/duration slot: one answer
//                  ("four days, me and Liam") settles both.
//  - "fixed":      state a total ("call it two grand") → the quote renders
//                  as a single priced works line at that net amount, plus
//                  any provisional sums, VAT applied on top per registration.
//                  A user-STATED price is not an LLM-computed price, so this
//                  respects the pricing contract — the model never invents
//                  the number, it only records the one the contractor said.
//  - "calculated": code computes every line from rates, contractor reviews.
//                  The default when the contractor deflects ("you do it").
export const pricingModeSchema = z.enum(["days", "fixed", "calculated"]);

export type PricingMode = z.infer<typeof pricingModeSchema>;

// `mode` carries NO default, deliberately.
//
// It used to default to "calculated", and that made a mode-less delta silent in
// both directions: a contractor's stated price landed in fixed_amount, the mode
// read as "calculated" so applyPricingMode never used it, AND
// isDurationSlotAnswered treats "calculated" as answered so the wrap detour
// never re-asked. The quote presented as complete at a price nobody chose.
//
// An absent mode is now absent, and resolvePricingModeFromDelta below decides
// what it means from the evidence rather than guessing a value.
const pricingSchema = z.object({
  mode: pricingModeSchema.optional(),
  // The contractor-stated total in GBP for "fixed" mode; null otherwise.
  // Treated by quote-math as the user-supplied NET amount (VAT on top).
  //
  // A NON-POSITIVE number means "no fixed amount", and is coerced to null
  // rather than rejected. The voice model says "none" by sending 0, and
  // `.positive()` threw on it — a ZodError out of a server action, HTTP 500
  // from POST /jobs/new, and the WHOLE update_sow delta discarded. Two of the
  // five runs on 15 Sep lost a complete turn that way (09:12:15 and 09:15:13,
  // release bca27d1): the deep-levelling area, the phase labour plan and the
  // working constraints were all in the rejected payload.
  //
  // Zero is not a fixed price anyone could mean — a job quoted at £0 is not a
  // fixed-price job — so there is no information in the number to preserve.
  // The guard that matters is kept: a positive amount is still required for a
  // fixed price to exist at all.
  fixed_amount: z.preprocess(
    (value) => (typeof value === "number" && value <= 0 ? null : value),
    z.number().positive().nullable().default(null),
  ),
});

export type Pricing = z.infer<typeof pricingSchema>;

// The effective pricing mode for a SoW: the stated mode, or null when the
// question never landed (pricing === null). Single source of truth so the
// pipeline, editor, and analytics never diverge on how unset state is handled.
export const resolvePricingMode = (
  // Total, so that being the single source of truth is actually true. It used
  // to require a non-null SoW, which meant every caller holding a nullable one
  // had to guard or cast — and a cast in stated-price-guard erased a null that
  // then arrived here and threw `Cannot read properties of null (reading
  // 'pricing')`, returning HTTP 500 from every save of a typed-in quote.
  //
  // A SoW that does not exist has no pricing mode, which is the same answer
  // this already gave for a SoW whose `pricing` was null. Widening only: every
  // existing caller still typechecks.
  sow: Partial<Pick<SowState, "pricing">> | null | undefined,
): PricingMode | null => sow?.pricing?.mode ?? null;

// What an incoming pricing delta MEANS, when the model did not say.
//
// An explicit mode always wins — the contractor said it, or changed their mind.
// Absent a mode, a stated positive amount IS the answer to "how do you want it
// priced": naming a number is choosing a fixed price, and treating that as
// anything else discards the one figure the contractor actually gave.
//
// With neither, there is nothing to infer and the slot stays unanswered, so the
// question gets asked again. That is the correct outcome, and the whole reason
// the old `.default("calculated")` was wrong: it manufactured an answer.
export const resolvePricingModeFromDelta = (delta: {
  mode?: PricingMode;
  fixed_amount?: number | null;
}): PricingMode | undefined => {
  if (delta.mode) return delta.mode;
  if (delta.fixed_amount != null && delta.fixed_amount > 0) return "fixed";
  return undefined;
};

export const assumptionTreatment = z.enum(["excluded", "provisional_sum", "assumed_ok"]);

export const assumptionSchema = z.object({
  description: z.string(),
  treatment: assumptionTreatment,
});

export type Assumption = z.infer<typeof assumptionSchema>;

export const sowStateSchema = z.object({
  job_type: z.string(),
  rooms: z.array(sowRoomSchema).default([]),
  materials_mentioned: z.array(z.string()).default([]),
  // Occupancy, working-hours limits, room-by-room requirements, parking,
  // keys — constraints on HOW/WHEN the work can happen. Distinct from
  // existing_conditions below (state of the current installation).
  access_issues: nullishString,
  // State of the current installation/fabric — e.g. "old rubber cable
  // throughout". Not a working constraint, so it doesn't belong in
  // access_issues; kept separate so it renders under its own heading
  // instead of being mis-filed as an access note.
  existing_conditions: nullishString,
  timeline: nullishString,
  // People + duration if stated ("2 people, ~8 days"). Feeds timeline
  // synthesis (see sow-narrative.ts) when the contractor never states a
  // plain-English timeline directly.
  labour_plan: labourPlanSchema.nullable().default(null),
  deadline: deadlineSchema.nullable().default(null),
  // Checklist question 3 — see materialsSupplySchema above.
  materials_supply: materialsSupplySchema.nullable().default(null),
  // Checklist question 5 — see agreedCostsSchema above.
  agreed_costs: agreedCostsSchema.nullable().default(null),
  // How the contractor wants this job priced — see pricingSchema above.
  // Nullable at the SoW level: null means the mode question hasn't landed
  // yet and resolvePricingMode returns null (see applyPricingMode for legacy handling).
  pricing: pricingSchema.nullable().default(null),
  // Explicit in-scope items, e.g. making good/plastering chases.
  inclusions: z.array(z.string()).default([]),
  // Explicit out-of-scope items, e.g. "kitchen sockets staying".
  exclusions: z.array(z.string()).default([]),
  // Catch-all for clearly-requested work that doesn't belong to a specific
  // room, e.g. "one radiator swap", "haul rubbish away". Kept so schema-first
  // never means schema-only: these flow through to drafting so no requested
  // item is silently dropped.
  additional_items: z.array(z.string()).default([]),
  // Things the contractor said they couldn't verify or might need to
  // revisit, each with how it should be priced. Supersedes the old flat
  // `assumptions: string[]` — same mechanism, richer shape, still the one
  // source of truth for the SoW's "Assumptions" section.
  assumptions_and_unknowns: z.array(assumptionSchema).default([]),
  // Customer + site contact fields, captured live during the call so a
  // completed SoW is never missing who it's for. All nullable — the send
  // flow (see actions.ts) blocks on these being filled in, not this schema.
  customer_name: nullishString,
  site_address: z.preprocess(addressToString, nullishString),
  customer_phone: nullishString,
  customer_email: nullishString,
  complete: z.boolean().default(false),
  next_question: nullishString,
  // Written once, after the conversation completes — a short narrative
  // paragraph summarising the job and its assumptions in plain language.
  // Never produced turn-by-turn, so it's not part of sowDeltaSchema/merge.
  overview_narrative: nullishString,
  // How many times job_type has actually changed to a different value
  // mid-conversation (not just repeated). Internal bookkeeping for
  // mergeSowDelta's reclassification policy below — never set by the model
  // directly, so it isn't part of sowDeltaSchema.
  reclassification_count: z.number().int().nonnegative().default(0),
  // Set once, at job completion, from question-packs/fallback.ts — true
  // when the final job_type had no matching question pack. Persisted on
  // sow_json so which job types fall back most often is queryable later,
  // not just observable live. Never set by the model directly.
  used_generic_fallback: z.boolean().default(false),
  // PRICE-1: Structured record of every monetary amount stated during the
  // conversation. Extracted via extractStatedPrices (src/lib/voice/stated-prices.ts).
  // Foundation for price-fidelity chain (PRICE-2 through PRICE-5 consume this).
  stated_prices: z.array(statedPriceSchema).default([]),
  // Fix 4 — the call ended without ever putting one or more REQUIRED slots
  // (crew/duration/materials_supply) to the contractor: the wrap detour could
  // not run because the data channel was already gone, or it ran and timed out
  // with the contractor never engaging. Recorded here (rather than silently
  // presenting a complete-looking job) so the job page can surface a "tap to
  // answer" flag. wrap_incomplete mirrors unasked_required.length > 0 for a
  // cheap boolean check. Empty/false on a clean wrap. Never set by the model.
  // VOICE-3: Also includes customer detail slots (customer_name, customer_contact).
  wrap_incomplete: z.boolean().default(false),
  unasked_required: z
    .array(
      z.enum(UNASKED_REQUIRED_IDS),
    )
    .default([]),
  // Slots the contractor was asked about and declined to answer — "I'll sort
  // the dates later", "I'm not giving you a day rate". D14: a declined slot is
  // recorded as DECLINED, which is a different fact from a slot nobody got to.
  //
  // Two things depend on the difference. A declined slot stops being asked, in
  // this session and the next, because re-asking something someone has already
  // refused is how an assistant becomes an interrogation. And the drafting
  // model is told the difference, because "they told me not to price this" and
  // "nobody ever asked" call for different quotes — the first is a deliberate
  // TBC, the second is a gap.
  declined_slots: z
    .array(
      z.enum(CHECKLIST_QUESTION_IDS),
    )
    .default([]),
  // VOICE-4: Set when the call ended because a hard limit was reached (turn cap
  // or time cap), rather than because the conversation wrapped naturally. Surfaces
  // a warning on the job page so the contractor knows the call was cut short.
  cap_ended: z.boolean().default(false),
});

export type SowState = z.infer<typeof sowStateSchema>;

// What the model returns per turn: only what's new or changed in the
// contractor's latest message, not the full accumulated state. Keeps output
// (and therefore turnaround latency) roughly constant instead of growing with
// every turn. `mergeSowDelta` below folds this into the running SowState.
export const sowDeltaSchema = z.object({
  job_type: nullishString,
  rooms: z.array(sowRoomDeltaSchema).default([]),
  materials_mentioned: z.array(z.string()).default([]),
  access_issues: nullishString,
  existing_conditions: nullishString,
  timeline: nullishString,
  labour_plan: labourPlanSchema.nullable().optional(),
  deadline: deadlineSchema.nullable().optional(),
  materials_supply: materialsSupplySchema.nullable().optional(),
  agreed_costs: agreedCostsSchema.nullable().optional(),
  pricing: pricingSchema.nullable().optional(),
  inclusions: z.array(z.string()).default([]),
  exclusions: z.array(z.string()).default([]),
  additional_items: z.array(z.string()).default([]),
  assumptions_and_unknowns: z.array(assumptionSchema).default([]),
  customer_name: nullishString,
  site_address: z.preprocess(addressToString, nullishString),
  customer_phone: nullishString,
  customer_email: nullishString,
  complete: z.boolean().default(false),
  next_question: nullishString,
  stated_prices: z.array(statedPriceSchema).default([]),
  // Lenient on purpose: the model sometimes lists things that are not checklist
  // slots ("site_address", "deposit") beside a real one. A strict enum rejected
  // the whole key, so the genuine decline was lost with the stray entry and the
  // slot was asked again or left open. Keep the valid names, drop the rest.
  declined_slots: z
    .array(z.string())
    .default([])
    .transform((names) =>
      names.filter((n): n is (typeof CHECKLIST_QUESTION_IDS)[number] =>
        (CHECKLIST_QUESTION_IDS as readonly string[]).includes(n),
      ),
    ),
});

// Input type for mergeSowDelta — accepts the pre-transform types (null for
// nullishString fields, undefined for defaulted arrays).
export type SowDeltaInput = z.input<typeof sowDeltaSchema>;
// Public type for delta objects passed to mergeSowDelta. Aliased to the input
// type since callers construct deltas (pre-transform), not receive them (post-
// transform). The Zod transform is an internal detail of mergeSowDelta's parsing.
export type SowDelta = SowDeltaInput;

// JSON-schema parameters for the Realtime API's `update_sow` tool. A subset
// of SowDelta covering only job data — `complete`/`next_question` aren't
// here because flow control is a separate `finish_job` tool call; the
// Realtime model speaks its own follow-up question directly instead of
// emitting next_question text for a TTS step. Keep in sync with
// sowDeltaSchema by hand — no zod-to-json-schema dependency in this project.
//
// Every property carries a one-line `description` so the live model files
// facts into the right field instead of guessing (see field comments on
// sowStateSchema above for the fuller rationale on each split).
export const SOW_DELTA_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    job_type: {
      type: "string",
      description:
        "Classify the job into the single closest category from this list and send that word: 'downlights' (any recessed/spot/ceiling lighting), 'door hanging' (fitting or hanging internal doors), 'cooker circuit' (a hob/cooker/oven circuit or point), 'rewire' (a full or partial house rewire), 'boiler' (boiler replacement/install), 'bathroom', 'kitchen', or 'general' if none fit closely. Pick the closest even if the contractor's words differ (e.g. 'spotlights' → 'downlights', 'wiring a new hob' → 'cooker circuit'). Set this as soon as the job is clear.",
    },
    rooms: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          dimensions: { type: "string" },
          work_items: {
            type: "array",
            items: { type: "string" },
            description:
              "New or corrected work items for this room, written as complete facts (e.g. 'Install 10 double sockets, kitchen excluded'). Do not repeat items already reported unchanged.",
          },
          removed_work_items: {
            type: "array",
            items: { type: "string" },
            description:
              "Work items previously reported for this room that the contractor just corrected or retracted — match the wording you used when you first reported them. Always pair a removal with the corrected replacement in work_items. Example: you earlier reported work_items: ['fourteen double sockets'] for room 'Downstairs'; the contractor then says 'actually, scrap that — it's ten, four in the kitchen are staying' — call update_sow again with room 'Downstairs', removed_work_items: ['fourteen double sockets'], work_items: ['ten double sockets, four in the kitchen excluded'].",
          },
        },
        required: ["name", "work_items"],
      },
    },
    materials_mentioned: { type: "array", items: { type: "string" } },
    access_issues: {
      type: "string",
      description:
        "Constraints on how/when the work can happen: occupancy, working-hours limits, room-by-room requirements, parking, keys. NOT the state of the existing installation — that's existing_conditions. Leave this field out entirely if the contractor hasn't mentioned any — never write filler like 'no access issues' or 'none mentioned'.",
    },
    existing_conditions: {
      type: "string",
      description:
        "The state of the current installation/fabric the contractor described, e.g. 'old rubber cable throughout'. NOT a working constraint — that's access_issues. Leave this field out entirely if nothing was mentioned — never write filler like 'no notable existing conditions'.",
    },
    timeline: {
      type: "string",
      description: "A timeline the contractor stated directly in plain language, if any.",
    },
    labour_plan: {
      type: "object",
      description:
        "People and duration if stated, e.g. 'me and one other lad for about eight days' → people_count 2, duration_days 8. Used to synthesise a timeline when none is stated directly.",
      properties: {
        people_count: { type: "number" },
        duration_days: {
          type: "number",
          description:
            "How long the JOB runs, in days. Never the sum of everyone's days: 'me four days, Daniel five, Liam three' is a job of five days, not twelve. If the contractor gave days per person and never said how long the job runs overall, leave this out and fill in crew_days instead.",
        },
        crew_days: {
          type: "array",
          description:
            "Days PER PERSON, whenever the contractor gives them that way — 'me four days, Daniel five, Liam three' → [{name:'me',days:4},{name:'Daniel',days:5},{name:'Liam',days:3}]. This is the only place the split across the crew can be recorded, and the crew are on different rates, so it is what prices the labour. Record it in ADDITION to people_count and duration_days, never instead of them, and restate the whole crew whenever any one person's days change.",
          items: {
            type: "object",
            properties: {
              name: {
                type: "string",
                description: "As the contractor said it — 'me', 'Daniel', 'the labourer'.",
              },
              days: { type: "number" },
            },
            required: ["name", "days"],
          },
        },
        crew_description: {
          type: "string",
          description: "Who's on site, in plain words, e.g. 'just me', 'me and a labourer', 'with a subcontractor for the wiring'.",
        },
        working_dates: {
          type: "string",
          description:
            "WHEN the work is scheduled, in the contractor's own words, e.g. 'Tuesday and Wednesday the fifteenth and sixteenth of September'. Distinct from duration_days (how long it takes) and from deadline.job_by (the date it must be finished by) — record all three separately when all three are stated, and never infer one from another.",
        },
      },
    },
    deadline: {
      type: "object",
      description: "Any stated date pressure — distinguish a deadline for the quote itself from a deadline for the job.",
      properties: {
        quote_by: { type: "string", description: "e.g. 'quote needed by Friday'." },
        job_by: { type: "string", description: "e.g. 'job done before Christmas'." },
      },
    },
    materials_supply: {
      type: "object",
      description:
        "Who's supplying materials, and roughly how much. ALWAYS set `responsibility` — it is the answer, and the arrays are only the exceptions. Do not itemise on a straight 'I'm supplying everything' or 'the customer is': set responsibility and leave both arrays empty. Itemise only when the answer is genuinely split. Capture quantity_guidance when the contractor mentions quantities or says you should work it out.",
      properties: {
        responsibility: {
          type: "string",
          enum: ["contractor", "customer", "split"],
          description:
            "Who BUYS the materials. 'contractor' — the tradesperson buys them. 'customer' — the customer buys them. 'split' — some each, and only then name which in the arrays below. Never leave this out: an empty pair of arrays with no responsibility is indistinguishable from never having asked, and the contract then states nothing about materials at all. THIS IS ABOUT WHO BUYS, NEVER ABOUT PRICING. A contractor saying 'customer price', 'these are customer prices', 'the price to the customer' or 'no markup' is describing what they are CHARGING for materials they are supplying themselves — that is 'contractor'. Quoting a price for a material is claiming it: nobody quotes you a price for something you are buying yourself.",
        },
        quantity_guidance: {
          type: "string",
          description:
            "How much material is needed — actual quantities ('about 40 square metres'), or 'you work it out' if the contractor is delegating quantity estimation to you. Capture this alongside responsibility when the contractor mentions amounts, or explicitly says to work it out from the job.",
        },
        contractor_supplied: {
          type: "array",
          items: { type: "string" },
          description:
            "On a SPLIT only: the specific materials the contractor is supplying, e.g. 'sockets', 'cable'. Leave empty when responsibility answers it on its own.",
        },
        customer_supplied: {
          type: "array",
          items: { type: "string" },
          description:
            "On a SPLIT only: the specific materials the customer is bringing themselves, e.g. 'tiles', 'paint'. Naming what the customer brings does NOT mean the contractor supplies nothing — set responsibility 'split' when the contractor is supplying the rest.",
        },
      },
    },
    agreed_costs: {
      type: "object",
      description:
        "The DEPOSIT for this job, and anything else already agreed with the customer on cost before this quote. The question you ask is about the deposit: whether one has been discussed, or whether they want one, and at what percentage. ASK before you set this. If they say no deposit and nothing agreed, set nothing_agreed to true — do NOT send an empty object, which no longer counts as an answer.",
      properties: {
        day_rate: { type: "number", description: "Agreed day rate in GBP, if stated." },
        fixed_price: { type: "number", description: "Agreed fixed/total price in GBP, if stated." },
        deposit_pct: { type: "number", description: "The deposit as a PERCENTAGE of the job, 0-100. This is the normal way a deposit is given — 'twenty five percent', or just 'twenty five' when the question was about a percentage. Use this, not deposit_amount, unless they clearly named a sum of money." },
        deposit_amount: { type: "number", description: "The deposit as a SUM OF MONEY in GBP, only when the contractor clearly said an amount rather than a percentage — 'five hundred pounds up front'. Never put a percentage here." },
        notes: { type: "string", description: "Any other detail about the agreed cost that doesn't fit the fields above." },
        nothing_agreed: { type: "boolean", description: "True only when you asked and the contractor confirmed nothing has been agreed with the customer on cost." },
      },
    },
    pricing: {
      type: "object",
      description:
        "How the contractor wants THIS job priced, once scope is clear. ALWAYS set mode — it is required. 'days' = they'll tell you the days (and crew) and you price the labour from their rates. 'fixed' = they gave you a single total for the whole job, e.g. 'call it two grand' — set mode to 'fixed' AND put that number in fixed_amount; never send fixed_amount on its own. 'calculated' = they want you to work it out from the job (what to use if they deflect, e.g. 'you do it'). Set mode whenever they answer the pricing question.",
      properties: {
        mode: {
          type: "string",
          enum: ["days", "fixed", "calculated"],
          description: "The pricing approach the contractor chose.",
        },
        fixed_amount: {
          type: "number",
          description: "For 'fixed' mode only: the single total price in GBP the contractor stated for the whole job (net, before VAT). Leave out for 'days'/'calculated'. If you set this, mode MUST be 'fixed'.",
        },
      },
      required: ["mode"],
    },
    inclusions: {
      type: "array",
      items: { type: "string" },
      description:
        "Explicit in-scope items the contractor confirmed, e.g. 'making good included'." +
        " NO MONETARY AMOUNTS. The statement of work is the scope document and the quote is the priced document; a figure here is one the customer cannot reconcile against anything, because this document carries no totals. Describe the work, never the price — 'two extra double sockets', not 'two extra double sockets at £85 each'. Where the contractor stated a price for one of these, it belongs on the quote as a line at that figure.",
    },
    exclusions: {
      type: "array",
      items: { type: "string" },
      description:
        "Explicit out-of-scope items the contractor stated, e.g. 'kitchen sockets staying', 'decorating by customer'." +
        " NO MONETARY AMOUNTS. The statement of work is the scope document and the quote is the priced document; a figure here is one the customer cannot reconcile against anything, because this document carries no totals. Describe the work, never the price — 'two extra double sockets', not 'two extra double sockets at £85 each'. Where the contractor stated a price for one of these, it belongs on the quote as a line at that figure." +
        " NEVER state who supplies materials here. That question has its own structured field (materials_supply) and its own rendered section; an exclusion repeating it can only agree redundantly or contradict damagingly, and on a signed document the contradiction is the argument the tradesperson loses.",
    },
    additional_items: {
      type: "array",
      items: { type: "string" },
      description:
        "Clearly-requested work that doesn't belong to a specific room and fits no other field, e.g. 'one radiator swap', 'haul the rubbish away'. Use this rather than dropping an item you can't file elsewhere — never leave a requested job out." +
        " NO MONETARY AMOUNTS. The statement of work is the scope document and the quote is the priced document; a figure here is one the customer cannot reconcile against anything, because this document carries no totals. Describe the work, never the price — 'two extra double sockets', not 'two extra double sockets at £85 each'. Where the contractor stated a price for one of these, it belongs on the quote as a line at that figure.",
    },
    assumptions_and_unknowns: {
      type: "array",
      description:
        "Anything the contractor said they couldn't verify or might need to revisit, e.g. 'couldn't check earthing/bonding, may need upgrading'. " +
        "A STATED PRICE DISQUALIFIES AN ITEM FROM THIS LIST. If the contractor named a figure for it, it is settled work and belongs in the scope — not here — even if they also gave a reason for it or sounded tentative saying it. " +
        "'I'll do the supplementary bonding, that's ninety quid, because the board's old' is a priced item with a rationale, NOT an unknown. " +
        "'I couldn't get at the bonding, might need upgrading' has no figure and IS an unknown.",
      items: {
        type: "object",
        properties: {
          description: { type: "string" },
          treatment: {
            type: "string",
            enum: ["excluded", "provisional_sum", "assumed_ok"],
            description:
              "How this should be priced: 'excluded' if it's out of scope entirely, 'provisional_sum' if it may need a separate quote later, 'assumed_ok' if the quote assumes it's fine and only needs flagging.",
          },
        },
        required: ["description", "treatment"],
      },
    },
    customer_name: { type: "string", description: "The customer's name, if stated." },
    site_address: { type: "string", description: "The site/job address, if stated — include the postcode if given." },
    customer_phone: { type: "string", description: "The customer's phone number, if stated." },
    customer_email: { type: "string", description: "The customer's email address, if stated." },
    declined_slots: {
      type: "array",
      description:
        "Required questions the contractor has explicitly REFUSED or deferred — 'I'll sort the dates later', 'I'm not giving you my day rate'. Name the slot here so it stops being asked, in this call and the next. Only for an actual refusal: a question they simply haven't reached yet, or answered vaguely, does NOT go here.",
      items: {
        type: "string",
        enum: ["crew", "duration", "materials_supply", "material_prices", "working_dates", "deadline", "agreed_costs"],
      },
    },
  },
  required: [],
} as const;

// Wraps an `update_sow` tool-call payload (job data only, no flow-control
// fields) into the shape mergeSowDelta expects, then folds it into state.
// The model often files the working dates at the top level of the call instead
// of inside labour_plan (8 of 70 eval runs), and the schema silently strips the
// unknown key, so a slot the contractor answered stayed open. Move it where it
// belongs; an explicit labour_plan.working_dates always wins.
const liftMisfiledWorkingDates = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.working_dates !== "string" || obj.working_dates.trim() === "") return raw;
  const { working_dates, ...rest } = obj;
  const plan =
    typeof rest.labour_plan === "object" && rest.labour_plan !== null
      ? (rest.labour_plan as Record<string, unknown>)
      : {};
  if (plan.working_dates != null && plan.working_dates !== "") return rest;
  return { ...rest, labour_plan: { ...plan, working_dates } };
};

export const mergeSowToolDelta = (current: SowState | null, rawInput: unknown): SowState => {
  const raw = liftMisfiledWorkingDates(rawInput);
  const attempt = sowDeltaSchema.safeParse(raw);
  // The PARSED delta, not `raw`. `mergeSowDelta` parses whatever it is handed,
  // and parsing raw input differs from re-parsing parsed output — enough to
  // change the SoW's serialised JSON, which the narrative prompt embeds
  // verbatim. Passing raw here broke the pipeline harness's recorded prompt
  // hash, which is exactly the tripwire that shape of drift deserves.
  if (attempt.success) return mergeSowDelta(current, attempt.data);

  // ONE BAD FIELD COSTS THAT FIELD, NOT THE TURN.
  //
  // This used to be a bare `.parse`, so a single value the schema disliked
  // threw out of the server action and took the entire delta with it —
  // everything the contractor had just said, not merely the part that was
  // wrong. The `fixed_amount: 0` case above is what exposed it, but the shape
  // is general: the model produces a large object and any one field can be out
  // of range.
  //
  // Recovery drops the TOP-LEVEL keys the schema named and re-parses. The
  // delta's fields are independent — rooms, labour_plan, materials_supply,
  // exclusions — so losing one leaves the rest intact and mergeable. A payload
  // that still will not parse is genuinely unusable and throws as before.
  const rejectedKeys = new Set<string>();
  for (const issue of attempt.error.issues) {
    const [key] = issue.path;
    if (typeof key === "string") rejectedKeys.add(key);
  }
  if (rejectedKeys.size === 0 || typeof raw !== "object" || raw === null) {
    throw attempt.error;
  }

  const salvaged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!rejectedKeys.has(key)) salvaged[key] = value;
  }
  console.warn("[sow] dropped unparseable fields from delta", [...rejectedKeys]);
  return mergeSowDelta(current, salvaged as SowDeltaInput);
};

const normalizeRoomName = (name: string) => name.trim().toLowerCase();
const normalizeJobType = (jobType: string) => jobType.trim().toLowerCase();
const normalizeFact = (value: string) => value.trim().toLowerCase();

// How many times the contractor's job_type is allowed to actually change
// mid-conversation (as opposed to just being repeated). The model sometimes
// second-guesses an early classification once more detail comes out — one
// reclassification accommodates that. Beyond that, further "changes" are far
// more likely to be the model drifting/misreporting than a real correction,
// so we hold the job_type steady rather than let it thrash for the rest of
// the call.
export const MAX_JOB_TYPE_RECLASSIFICATIONS = 1;

// Resolves job_type + reclassification_count for the next state. Returns
// the existing job_type unchanged once the reclassification budget is
// spent, even if the model keeps reporting a different one.
const resolveJobType = (
  base: SowState,
  deltaJobType: string | undefined,
): Pick<SowState, "job_type" | "reclassification_count"> => {
  if (!deltaJobType) {
    return { job_type: base.job_type, reclassification_count: base.reclassification_count };
  }
  const isFirstClassification = base.job_type === "";
  const isActualChange =
    !isFirstClassification && normalizeJobType(deltaJobType) !== normalizeJobType(base.job_type);

  if (!isActualChange) {
    return { job_type: deltaJobType, reclassification_count: base.reclassification_count };
  }
  if (base.reclassification_count >= MAX_JOB_TYPE_RECLASSIFICATIONS) {
    return { job_type: base.job_type, reclassification_count: base.reclassification_count };
  }
  return { job_type: deltaJobType, reclassification_count: base.reclassification_count + 1 };
};

// A removal matches a work item if either fully contains the other once
// normalized — a conservative fuzzy match that tolerates the model
// paraphrasing slightly between the original report and the correction,
// without being so loose it drops unrelated items.
const matchesRemoval = (workItem: string, removal: string) => {
  const a = normalizeFact(workItem);
  const b = normalizeFact(removal);
  return a.includes(b) || b.includes(a);
};

// Appends new strings to a list, skipping anything already present
// (case/whitespace-insensitive). Used for cumulative list fields.
const dedupeAppend = (base: string[], additions: string[]): string[] => {
  const result = [...base];
  for (const item of additions) {
    if (!result.some((existing) => normalizeFact(existing) === normalizeFact(item))) result.push(item);
  }
  return result;
};

export const EMPTY_SOW_STATE: SowState = {
  job_type: "",
  rooms: [],
  materials_mentioned: [],
  access_issues: undefined,
  existing_conditions: undefined,
  timeline: undefined,
  labour_plan: null,
  deadline: null,
  materials_supply: null,
  agreed_costs: null,
  pricing: null,
  inclusions: [],
  exclusions: [],
  additional_items: [],
  assumptions_and_unknowns: [],
  declined_slots: [],
  customer_name: undefined,
  site_address: undefined,
  customer_phone: undefined,
  customer_email: undefined,
  complete: false,
  next_question: undefined,
  reclassification_count: 0,
  used_generic_fallback: false,
  wrap_incomplete: false,
  unasked_required: [],
  stated_prices: [],
  cap_ended: false,
};

// Deterministically folds a turn's delta into the running SowState. Room
// matching is by name (case-insensitive) so a room mentioned again just gets
// its new work items appended rather than duplicated; unmentioned fields
// (materials, assumptions, access_issues, timeline, job_type) simply carry
// forward from the current state. Idempotent even if the model over-reports
// unchanged data, so correctness never depends on the model following the
// "only report deltas" instruction perfectly.
//
// Corrections: scalar fields (access_issues, existing_conditions, timeline,
// customer_*, site_address) are last-value-wins by construction — a new
// delta value simply replaces the old one. List fields that are genuinely
// cumulative (materials_mentioned, inclusions, exclusions) append-dedupe.
// Room work_items are the one place a correction needs an explicit signal
// (removed_work_items) since two different facts can otherwise look like
// two unrelated strings to append.
export const mergeSowDelta = (current: SowState | null, delta: SowDeltaInput): SowState => {
  // Parse the input delta through the schema to apply transforms and defaults
  const parsed = sowDeltaSchema.parse(delta);
  const base: SowState = current ?? EMPTY_SOW_STATE;

  const rooms = base.rooms.map((room) => ({ ...room, work_items: [...room.work_items] }));
  for (const deltaRoom of parsed.rooms) {
    const idx = rooms.findIndex(
      (room) => normalizeRoomName(room.name) === normalizeRoomName(deltaRoom.name),
    );
    if (idx === -1) {
      rooms.push({ name: deltaRoom.name, dimensions: deltaRoom.dimensions, work_items: deltaRoom.work_items });
      continue;
    }
    const existing = rooms[idx]!;
    if (deltaRoom.removed_work_items.length > 0) {
      existing.work_items = existing.work_items.filter(
        (item) => !deltaRoom.removed_work_items.some((removed) => matchesRemoval(item, removed)),
      );
    }
    for (const item of deltaRoom.work_items) {
      if (!existing.work_items.includes(item)) existing.work_items.push(item);
    }
    existing.dimensions = deltaRoom.dimensions ?? existing.dimensions;
  }

  const materials_mentioned = [...base.materials_mentioned];
  for (const material of parsed.materials_mentioned) {
    if (!materials_mentioned.includes(material)) materials_mentioned.push(material);
  }

  const inclusions = [...base.inclusions];
  for (const inclusion of parsed.inclusions) {
    if (!inclusions.some((existing) => normalizeFact(existing) === normalizeFact(inclusion))) {
      inclusions.push(inclusion);
    }
  }

  const exclusions = [...base.exclusions];
  for (const exclusion of parsed.exclusions) {
    if (!exclusions.some((existing) => normalizeFact(existing) === normalizeFact(exclusion))) {
      exclusions.push(exclusion);
    }
  }

  const additional_items = dedupeAppend(base.additional_items, parsed.additional_items);

  const assumptions_and_unknowns = [...base.assumptions_and_unknowns];
  for (const assumption of parsed.assumptions_and_unknowns) {
    const existingIdx = assumptions_and_unknowns.findIndex(
      (a) => normalizeFact(a.description) === normalizeFact(assumption.description),
    );
    if (existingIdx === -1) assumptions_and_unknowns.push(assumption);
    else assumptions_and_unknowns[existingIdx] = assumption;
  }

  const labour_plan =
    parsed.labour_plan === undefined
      ? base.labour_plan
      : parsed.labour_plan === null
        ? base.labour_plan
        : {
            people_count: parsed.labour_plan.people_count ?? base.labour_plan?.people_count ?? null,
            duration_days: parsed.labour_plan.duration_days ?? base.labour_plan?.duration_days ?? null,
            // Restated in full or not at all. A crew the contractor revises
            // ("actually Liam's only on for two") is sent again complete, and
            // merging person-by-person would leave the dropped one behind.
            crew_days: parsed.labour_plan.crew_days ?? base.labour_plan?.crew_days,
            crew_description: parsed.labour_plan.crew_description ?? base.labour_plan?.crew_description,
            working_dates: parsed.labour_plan.working_dates ?? base.labour_plan?.working_dates,
          };

  const deadline =
    parsed.deadline === undefined
      ? base.deadline
      : parsed.deadline === null
        ? base.deadline
        : {
            quote_by: parsed.deadline.quote_by ?? base.deadline?.quote_by,
            job_by: parsed.deadline.job_by ?? base.deadline?.job_by,
          };

  // Object presence (even with empty arrays) means the question was
  // addressed — see materialsSupplySchema comment above.
  const materials_supply =
    parsed.materials_supply === undefined
      ? base.materials_supply
      : parsed.materials_supply === null
        ? base.materials_supply
        : {
            contractor_supplied: dedupeAppend(
              base.materials_supply?.contractor_supplied ?? [],
              parsed.materials_supply.contractor_supplied,
            ),
            customer_supplied: dedupeAppend(
              base.materials_supply?.customer_supplied ?? [],
              parsed.materials_supply.customer_supplied,
            ),
            // Last stated wins, unlike the arrays beside it. The arrays are
            // append-only because a second mention adds a material; this is one
            // answer to one question, so a correction ("actually he's bringing
            // the lot") must REPLACE rather than accumulate. Falls back to what
            // was already recorded when a later delta omits it.
            responsibility:
              parsed.materials_supply.responsibility ??
              base.materials_supply?.responsibility,
            // #749: quantity guidance — "about 40 square metres", "you work it out", etc.
            // Last stated wins, like responsibility above.
            quantity_guidance:
              parsed.materials_supply.quantity_guidance ??
              base.materials_supply?.quantity_guidance,
            // The structured counts beside that prose. The model never sends
            // these — `extractStatedQuantities` writes them over the whole
            // transcript after each turn — so a delta can only ever carry what
            // is already recorded, and this preserves it rather than dropping
            // it every time the model touches any other materials field.
            quantities: base.materials_supply?.quantities,
          };

  // Object presence (even with all fields empty) means the question was
  // addressed — see agreedCostsSchema comment above.
  const agreed_costs =
    parsed.agreed_costs === undefined
      ? base.agreed_costs
      : parsed.agreed_costs === null
        ? base.agreed_costs
        : {
            day_rate: parsed.agreed_costs.day_rate ?? base.agreed_costs?.day_rate ?? null,
            fixed_price: parsed.agreed_costs.fixed_price ?? base.agreed_costs?.fixed_price ?? null,
            deposit_amount: parsed.agreed_costs.deposit_amount ?? base.agreed_costs?.deposit_amount ?? null,
            deposit_pct: parsed.agreed_costs.deposit_pct ?? base.agreed_costs?.deposit_pct ?? null,
            notes: parsed.agreed_costs.notes ?? base.agreed_costs?.notes,
            // Sticky like every other field: once the contractor has said
            // nothing was agreed, a later delta that omits it does not reopen
            // the question. A later delta carrying a FIGURE still lands, and
            // the figure answers the slot on its own.
            nothing_agreed:
              parsed.agreed_costs.nothing_agreed ?? base.agreed_costs?.nothing_agreed,
          };

  // Pricing mode is last-value-wins on the chosen mode (the contractor can
  // change their mind mid-call — "actually just do it for me"). fixed_amount
  // carries forward unless the delta restates it, so a mode-only correction
  // doesn't wipe a number already given.
  const pricing =
    parsed.pricing === undefined
      ? base.pricing
      : parsed.pricing === null
        ? base.pricing
        : (() => {
            const fixed_amount =
              parsed.pricing.fixed_amount ?? base.pricing?.fixed_amount ?? null;
            const mode =
              resolvePricingModeFromDelta({
                mode: parsed.pricing.mode,
                fixed_amount: parsed.pricing.fixed_amount,
              }) ?? base.pricing?.mode;
            // A delta carrying neither a mode nor an amount says nothing about
            // pricing. Leaving `pricing` as it was is right; writing an object
            // with an undefined mode would read as "asked and answered".
            return mode ? { mode, fixed_amount } : base.pricing;
          })();

  return {
    ...resolveJobType(base, parsed.job_type),
    rooms,
    materials_mentioned,
    access_issues: parsed.access_issues ?? base.access_issues,
    existing_conditions: parsed.existing_conditions ?? base.existing_conditions,
    timeline: parsed.timeline ?? base.timeline,
    labour_plan,
    deadline,
    materials_supply,
    agreed_costs,
    pricing,
    inclusions,
    exclusions,
    additional_items,
    assumptions_and_unknowns,
    customer_name: parsed.customer_name ?? base.customer_name,
    site_address: parsed.site_address ?? base.site_address,
    customer_phone: parsed.customer_phone ?? base.customer_phone,
    customer_email: parsed.customer_email ?? base.customer_email,
    complete: parsed.complete,
    next_question: parsed.next_question,
    used_generic_fallback: base.used_generic_fallback,
    // Completion-time markers (never set per-turn) carry forward untouched.
    wrap_incomplete: base.wrap_incomplete,
    unasked_required: base.unasked_required,
    cap_ended: base.cap_ended,
    stated_prices: parsed.stated_prices ?? base.stated_prices,
    // Cumulative and one-way. A refusal cannot be un-refused by a later turn
    // that simply does not mention it, which is what an `?? base` on an array
    // the model rebuilds each turn would allow.
    declined_slots: [...new Set([...base.declined_slots, ...(parsed.declined_slots ?? [])])],
  };
};

// "Approx. 8 working days, 2-person team" from labour_plan, falling back to
// a stated timeline, falling back to a neutral "to be confirmed" — never
// the old, slightly alarming-sounding "not specified yet".
//
// Duration and crew ONLY. The stated job deadline (checklist question 4) is a
// separate field and belongs in its own cell; synthesizeTimeline below is the
// variant that joins the two into one prose string, for consumers that have
// nowhere else to put it.
export const synthesizeDuration = (
  sow: Pick<SowState, "timeline" | "labour_plan">,
  // The crew size the pricing actually used (see labourCrewSize). When a
  // priced quote exists it's the single source for the team-size phrase,
  // overriding labour_plan.people_count so the timeline can't understate the
  // crew (the Fenland "1-person team" bug where the real crew was two).
  crewSizeOverride?: number,
): string => {
  const durationDays = sow.labour_plan?.duration_days ?? null;
  const peopleCount =
    crewSizeOverride && crewSizeOverride > 0
      ? crewSizeOverride
      : sow.labour_plan?.people_count ?? null;
  let base: string;
  if (peopleCount || durationDays) {
    const parts: string[] = [];
    if (durationDays) parts.push(`Approx. ${durationDays} working day${durationDays === 1 ? "" : "s"}`);
    if (peopleCount) parts.push(`${peopleCount}-person team`);
    base = parts.length > 0 ? parts.join(", ") : sow.timeline || "To be confirmed before work begins.";
  } else {
    base = sow.timeline || "To be confirmed before work begins.";
  }
  return base;
};

/**
 * The duration/crew phrase WITH the stated job deadline appended as a trailing
 * sentence, for the consumers that have one prose field and no separate cell
 * for the deadline (the flat extraction shape, and the quote PDF's meta row).
 *
 * A document that renders "Job needed by" as its own cell must use
 * synthesizeDuration instead. The statement of work does exactly that, and
 * calling this there printed the deadline TWICE: once spliced into the end of
 * the Timeline value and once in its own cell. The spliced copy also made the
 * Timeline string far longer than its share of a five-column meta row, so it
 * wrapped into the neighbouring cell and the two collided mid-word —
 * "Approx. 2 working days, 1-per- 22nd September son team Needed by: 22nd
 * September." on a customer-facing document.
 */
export const synthesizeTimeline = (
  sow: Pick<SowState, "timeline" | "labour_plan" | "deadline">,
  crewSizeOverride?: number,
): string => {
  const base = synthesizeDuration(sow, crewSizeOverride);
  if (sow.deadline?.job_by) {
    return `${base} Needed by: ${sow.deadline.job_by}.`;
  }
  return base;
};

// The customer-facing title for a job, derived from what was actually
// captured.
//
// job_type is a required string on SowState but is frequently the empty one —
// the classifier had nothing confident to say — and both consumers fell back to
// the literal word "Job". A statement of work headed "Job" is the amateur look
// the product exists to prevent, and the material for a real title was sitting
// one field away in rooms[].work_items the whole time.
//
// Deterministic, and drawn only from captured content: no model call, and
// nothing invented. Where there is genuinely nothing captured, "Job" remains —
// an honest blank is better than a fabricated description of work.
const TITLE_MAX = 80;

export const deriveJobTitle = (
  sow: Pick<SowState, "job_type" | "rooms"> | null | undefined,
  fallbackJobType?: string | null,
): string => {
  const stated = sow?.job_type?.trim() || fallbackJobType?.trim();
  if (stated) return stated;

  // First two distinct work items, in the order they were captured. Two is
  // deliberate: one under-describes a mixed job ("Consumer unit replacement"
  // when there was also socket work), and three reads as a list rather than a
  // title.
  const workItems: string[] = [];
  for (const room of sow?.rooms ?? []) {
    for (const item of room.work_items) {
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (workItems.some((seen) => seen.toLowerCase() === trimmed.toLowerCase())) continue;
      workItems.push(trimmed);
      if (workItems.length === 2) break;
    }
    if (workItems.length === 2) break;
  }

  if (workItems.length === 0) return "Job";

  // Lower-case the second clause's first letter so "Replace six sockets & Move
  // the cooker spur" reads as one title rather than two headings.
  const joined =
    workItems.length === 1
      ? workItems[0]
      : `${workItems[0]} & ${workItems[1].charAt(0).toLowerCase()}${workItems[1].slice(1)}`;
  const title = joined.charAt(0).toUpperCase() + joined.slice(1);

  if (title.length <= TITLE_MAX) return title;
  // Truncate on a word boundary — a title cut mid-word looks more broken than
  // one that is merely short.
  const cut = title.slice(0, TITLE_MAX);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).replace(/[,&\s]+$/, "")}…`;
};

// Flattens the room-by-room SoW into the flat shape the existing quote
// drafter, knowledge layer, and material-price memory already consume.
export const sowToExtraction = (sow: SowState): JobExtraction => {
  const scopeItems = sow.rooms.flatMap((room) =>
    room.work_items.map((item) =>
      room.dimensions ? `${room.name} (${room.dimensions}): ${item}` : `${room.name}: ${item}`,
    ),
  );
  const dimensions = sow.rooms
    .filter((room) => room.dimensions)
    .map((room) => `${room.name}: ${room.dimensions}`)
    .join("; ");

  const notesParts: string[] = [];
  if (sow.existing_conditions) notesParts.push(`Existing conditions: ${sow.existing_conditions}`);
  if (sow.inclusions.length > 0) notesParts.push(`Included: ${sow.inclusions.join("; ")}`);
  if (sow.exclusions.length > 0) notesParts.push(`Excluded: ${sow.exclusions.join("; ")}`);
  if (sow.assumptions_and_unknowns.length > 0) {
    notesParts.push(
      `Assumptions: ${sow.assumptions_and_unknowns.map((a) => `${a.description} (${a.treatment})`).join("; ")}`,
    );
  }
  if (sow.deadline?.quote_by) notesParts.push(`Quote needed by: ${sow.deadline.quote_by}`);
  if (sow.agreed_costs) {
    const costParts: string[] = [];
    if (sow.agreed_costs.day_rate) costParts.push(`day rate £${sow.agreed_costs.day_rate}`);
    if (sow.agreed_costs.fixed_price) costParts.push(`fixed price £${sow.agreed_costs.fixed_price}`);
    if (sow.agreed_costs.deposit_amount) costParts.push(`deposit £${sow.agreed_costs.deposit_amount}`);
    if (sow.agreed_costs.deposit_pct != null) costParts.push(`deposit ${sow.agreed_costs.deposit_pct}%`);
    if (sow.agreed_costs.notes) costParts.push(sow.agreed_costs.notes);
    if (costParts.length > 0) notesParts.push(`Agreed costs: ${costParts.join(", ")}`);
  }

  return {
    job_type: sow.job_type,
    scope_items: scopeItems,
    additional_items: sow.additional_items,
    dimensions: dimensions || undefined,
    materials_mentioned: sow.materials_mentioned,
    access_issues: sow.access_issues,
    timeline: synthesizeTimeline(sow),
    notes: notesParts.length > 0 ? notesParts.join(" | ") : undefined,
    crew_description: sow.labour_plan?.crew_description,
    materials_supply: sow.materials_supply,
  };
};

// The five practical checklist questions Motko asks after the initial job
// description, in the order they should be asked. Each id maps to a
// plain-language, trade-friendly prompt and a check for whether the
// contractor already covered it (either unprompted during the initial
// description, or via a previous answer this call).
export const CHECKLIST_QUESTIONS: Record<ChecklistQuestionId, string> = {
  crew: "Who's going to be on site — just you, or will someone else be with you, like a labourer, subcontractor, or apprentice?",
  // The pricing-mode slot (Task B), merged with the old duration question so
  // it's asked once: "four days, me and Liam" answers the days AND picks the
  // 'days' mode in a single breath. A stated total ("call it two grand") is
  // 'fixed'; deferring ("you work it out") is 'calculated'. Set pricing.mode
  // (and, for days, labour_plan.duration_days; for fixed, pricing.fixed_amount)
  // via update_sow from whichever they give.
  duration: "How do you want to price it — tell me the days, give me a fixed price, or I'll work it out from the job for you to check?",
  // The price, asked separately from who supplies and how many. It was tried
  // as a fourth clause on materials_supply and taken back out: that question
  // already carries three, and a fourth was the one that got dropped in the
  // answer -- which is how the price came to be missing in the first place.
  //
  // Takes a rate or a total, because a trade gives either ("twelve a bag",
  // "ninety six for the lot") and the compiler reads both.
  material_prices:
    "And what do you want to charge for the materials you're supplying — a price each, or a total for the lot?",
  // P2-15 — the binary first, the itemisation only where it is actually
  // needed. The old wording ("If you're supplying some and they're supplying
  // others, which is which?") invited a list in every answer, and a contractor
  // naming only what the CUSTOMER brings left contractor_supplied empty, which
  // the old derivation read as "the contractor supplies nothing". That put
  // "Materials will be supplied by: Customer" on a £7,200 contract.
  // #749 — now asks all three parts: WHO supplies, HOW MUCH, and WHAT SPECIFICALLY.
  // Three questions, and the price is deliberately NOT a fourth: it has its own
  // slot (material_prices) because a fourth clause here was the one that got
  // dropped in the answer.
  materials_supply: "Who's supplying the materials for this job — you or the customer? And roughly how much are we talking — or should I work it out from the job?",
  // Promoted to a required slot (D12). It was already a field —
  // labour_plan.working_dates — but nothing ever asked for it, so a customer
  // routinely got a quote that said how LONG the job would take and never when
  // anyone was turning up.
  working_dates: "When are you planning to do the work — roughly which days?",
  deadline: "When does the customer need this done by?",
  // ASKS ABOUT THE DEPOSIT, AND NOTHING ELSE.
  //
  // It used to ask "has anything already been agreed with the customer on cost
  // -- a day rate, a fixed price, or a deposit?", which is indistinguishable
  // from the pricing question the contractor has already answered a minute
  // earlier. Reported 22 Sep as the app asking the same thing twice: it is a
  // different fact, and saying so in the wording is not something a contractor
  // mid-call should have to do.
  //
  // The day rate and fixed price are dropped from the ask rather than from the
  // record: `pricing.mode` already captures how THIS job is priced, and
  // agreed_costs.day_rate/fixed_price stay on the schema for a contractor who
  // volunteers one. Nobody is asked for them any more.
  //
  // A PERCENTAGE, because that is how a trade says it and how the rest of the
  // app stores it. It reaches quotes.deposit_pennies through parseDeposit,
  // against this quote's own total.
  agreed_costs: "Have you discussed a deposit with the customer, or do you want to put one in? What percentage?",
};

// Short, sentence-fragment labels for each checklist slot, for surfacing which
// slot a call ended without asking (Fix 4's job-page flag: "Call ended before
// <label> was asked"). Kept terse — these slot into a sentence, they are not
// the full question above.
export const CHECKLIST_SLOT_LABELS: Record<ChecklistQuestionId, string> = {
  crew: "who's on site",
  duration: "how to price it",
  materials_supply: "who supplies the materials",
  material_prices: "what the materials cost",
  working_dates: "when you're doing the work",
  deadline: "the deadline",
  // Stays "what's been agreed on cost" although the QUESTION now asks only
  // about the deposit. tests/acceptance/735.test.tsx pins this label, and a
  // deposit is a cost agreement -- the label is a fair description of the slot
  // either way, so there is no contract to retire here and nothing gained by
  // retiring one.
  agreed_costs: "what's been agreed on cost",
};

/**
 * How the wrap-up detour asks for the customer's name.
 *
 * ONLY the name. Contact details and the site address are deliberately absent:
 * a contractor mid-call does not know their customer's email off by heart, and
 * the quote editor already has fields for all three plus a graceful no-channel
 * send (Jacob's decision, 12 Sep — see #707). The name is the one a trade always
 * knows, and the one whose absence stops a quote being addressed to anybody.
 */
export const CUSTOMER_NAME_QUESTION =
  "Who's this quote for — the customer's name?";

// VOICE-3: customer detail slot identifiers for gaps detected by getMissingCustomerDetails.
export type CustomerDetailSlot = "customer_name" | "customer_contact" | "site_address";

// VOICE-3: Short labels for customer detail slots, analogous to CHECKLIST_SLOT_LABELS.
// Used by the job page banner to surface which customer details a call ended without
// capturing. Kept terse — these slot into "Call ended before <label> was captured".
export const CUSTOMER_DETAIL_LABELS: Record<CustomerDetailSlot, string> = {
  customer_name: "the customer's name",
  customer_contact: "contact details",
  site_address: "the site address",
};

/**
 * Type guard to identify whether a slot ID is a customer detail slot
 * (customer_name, customer_contact, or site_address) rather than a
 * scope/checklist slot.
 *
 * Used by IncompleteCaptureCard to filter customer details out of its warning
 * list — those gaps belong in the editor's "Before you send" section, not on
 * the job page where nothing can be fixed.
 */
export const isCustomerDetailSlot = (slotId: string): slotId is CustomerDetailSlot => {
  return (
    slotId === "customer_name" ||
    slotId === "customer_contact" ||
    slotId === "site_address"
  );
};

/**
 * One `unasked_required` id as a human-readable phrase, across both label maps.
 *
 * The job page carried this lookup inline and `/jobs/[id]/run` did not carry it
 * at all — that pane printed raw ids (`customer_name`) at a contractor. One
 * place now, so a new slot cannot land in one surface and not the other.
 *
 * Falls back to the raw id rather than throwing: an id from a SoW written
 * before a label existed is still worth showing, and a banner is the wrong
 * place to fail.
 */
export const describeUnaskedSlot = (id: string): string => {
  if (id in CHECKLIST_SLOT_LABELS) {
    return CHECKLIST_SLOT_LABELS[id as ChecklistQuestionId];
  }
  if (id in CUSTOMER_DETAIL_LABELS) {
    return CUSTOMER_DETAIL_LABELS[id as CustomerDetailSlot];
  }
  return id;
};

// Whether the merged duration/pricing-mode slot is genuinely answered. A mode
// must be chosen, and any mode that names a companion value ('fixed' → a stated
// total, 'days' → a stated number of days) is answered only once that value is
// actually present. 'calculated' has no companion — the contractor handed the
// number to us — so the mode alone answers it.
const isDurationSlotAnswered = (sow: SowState): boolean => {
  const pricing = sow.pricing;
  if (pricing?.mode == null) return false;
  if (pricing.mode === "fixed") return pricing.fixed_amount != null;
  if (pricing.mode === "days") return sow.labour_plan?.duration_days != null;
  return true; // 'calculated'
};

/**
 * Whether the agreed-costs slot carries a DECISION rather than an object.
 *
 * Mirrors isDurationSlotAnswered above, and for the same reason: a slot that
 * exists but names nothing is half-answered, and treating it as answered is how
 * a question stops being asked. Answered means a figure was given, or the
 * contractor said there was nothing agreed and that was recorded as an answer.
 *
 * `notes` alone also counts — the contractor said something about cost that did
 * not fit a field, which is a conversation that happened.
 */
const isAgreedCostsSlotAnswered = (sow: SowState): boolean => {
  const agreed = sow.agreed_costs;
  if (!agreed) return false;
  if (agreed.nothing_agreed === true) return true;
  return (
    agreed.day_rate != null ||
    agreed.fixed_price != null ||
    agreed.deposit_amount != null ||
    agreed.deposit_pct != null ||
    Boolean(agreed.notes?.trim())
  );
};

/**
 * Whether the materials_supply slot is fully answered — all three parts captured.
 *
 * #749: The materials question now asks WHO supplies (responsibility), HOW MUCH
 * is needed (quantity_guidance), and WHAT SPECIFICALLY (the item arrays). A
 * partial answer keeps the slot unanswered.
 *
 * Backward compatibility across three eras:
 *  1. Pre-P2-15 (very old): no responsibility field, possibly items, no quantity_guidance
 *     → object exists OR items present = answered
 *  2. P2-15 to #749: responsibility field added, possibly items, no quantity_guidance
 *     → responsibility AND (quantity_guidance OR items) = answered
 *  3. Post-#749 (new): both responsibility and quantity_guidance fields present
 *     → both must be set to be answered
 *
 * Empty string for quantity_guidance is treated as missing (same as undefined).
 */
const isMaterialsSupplySlotAnswered = (sow: SowState): boolean => {
  const materials = sow.materials_supply;
  if (!materials) return false;

  const hasResponsibility = materials.responsibility != null;
  const hasQuantity = materials.quantity_guidance != null && materials.quantity_guidance.trim() !== "";
  const hasItems = materials.contractor_supplied.length > 0 || materials.customer_supplied.length > 0;

  // Very old rows (pre-P2-15): no responsibility field
  // These predated responsibility field entirely, so either having items OR just
  // the object existing was considered answered
  if (!hasResponsibility && !hasQuantity) {
    return true; // Legacy: object existence was enough
  }

  // P2-15 onward: responsibility field exists
  // Answered if: responsibility AND (quantity OR items)
  // This handles:
  //  - P2-15 era: responsibility + items (quantity_guidance didn't exist yet)
  //  - Post-#749: responsibility + quantity_guidance (new complete rows)
  // A fixed price absorbs the materials (see the fixed-price property test), so
  // once the contractor has said who supplies them there is no quantity left
  // to ask: "it's all in the six hundred" is a complete answer. Responsibility
  // must still have been given explicitly — this never infers who supplies.
  const absorbedByFixedPrice =
    sow.pricing?.mode === "fixed" && sow.pricing.fixed_amount != null;
  // When the customer buys everything there is no materials cost for Motko to
  // size, so a quantity is not a question worth asking either.
  const customerSupplies = materials.responsibility === "customer";
  return hasResponsibility && (hasQuantity || hasItems || absorbedByFixedPrice || customerSupplies);
};

/**
 * What the materials cost — asked only where there is something to charge for.
 *
 * Four ways it is already answered, and each is a call where asking would be a
 * question with no answer rather than a gap:
 *
 *  - NOTHING NAMED. No materials in the call, nothing to price.
 *  - NONE OF THEM THEIRS. The customer buys the lot, so the contractor has
 *    nothing to charge for. `materials_supply` is the slot that settles this
 *    and it is asked first, which is why this one can lean on it.
 *  - A FIXED PRICE FOR THE JOB. In 'fixed' mode the quote collapses to a
 *    single works line at the contractor's own total; the materials are inside
 *    that figure and are not separately charged.
 *  - A FIGURE WAS GIVEN. Any stated price in the call answers it. Deliberately
 *    loose: a contractor who has said any money out loud has been through the
 *    subject, and the alternative — insisting on a price that matches a
 *    material by name — would trap a wrap on the extractor's judgement rather
 *    than on what was said.
 *
 * A DECLINE IS AN ANSWER, as everywhere on this checklist, and it is the one
 * that matters most here: "I haven't got the material price yet, leave it
 * unconfirmed" is an ordinary thing for a trade to say and the quote carries
 * the line unpriced on purpose (#848). getUnansweredChecklistQuestions filters
 * declined_slots for every slot, so that path needs nothing of its own.
 */
const isMaterialPricesSlotAnswered = (sow: SowState): boolean => {
  if (sow.materials_mentioned.length === 0) return true;
  if (sow.materials_supply?.responsibility === "customer") return true;
  if (sow.pricing?.mode === "fixed") return true;
  return sow.stated_prices.length > 0;
};

// Returns, in checklist order, the questions not yet answered by the
// current SoW state. A question counts as answered once its corresponding
// field has been explicitly set — including "asked and there's nothing to
// report" (an object with empty arrays/null sub-fields), per the
// nullable-object convention used throughout this file.
export const getUnansweredChecklistQuestions = (sow: SowState): ChecklistQuestionId[] => {
  const unanswered: ChecklistQuestionId[] = [];
  if (!sow.labour_plan?.crew_description) unanswered.push("crew");
  // The merged duration/pricing-mode slot (Task B). Picking a mode is necessary
  // but not always sufficient: a mode that names a value the contractor never
  // gave is a half-answered slot, and treating it as answered is exactly how
  // "Correct." (mode 'fixed', fixed_amount still null) slipped through as a
  // priced quote with no price behind it. So:
  //   * 'fixed'      — answered only once fixed_amount is set (the stated total)
  //   * 'days'       — answered only once labour_plan.duration_days is set
  //   * 'calculated' — answered on mode alone; there is no companion value, the
  //                    contractor deferred the number to us on purpose
  // An incidental duration mention alone still does NOT satisfy it; the mode
  // must be explicitly chosen first.
  if (!isDurationSlotAnswered(sow)) unanswered.push("duration");
  if (!isMaterialsSupplySlotAnswered(sow)) unanswered.push("materials_supply");
  if (!isMaterialPricesSlotAnswered(sow)) unanswered.push("material_prices");
  if (!sow.labour_plan?.working_dates) unanswered.push("working_dates");
  if (!sow.deadline?.job_by) unanswered.push("deadline");
  if (!isAgreedCostsSlotAnswered(sow)) unanswered.push("agreed_costs");
  // A slot the contractor declined is not unanswered — it is answered "no"
  // (D14). Filtering here rather than at each call site means the wrap detour,
  // the required-slot gate and the telemetry summary all agree, and none of
  // them re-asks something that has already been refused.
  return unanswered.filter((id) => !sow.declined_slots.includes(id));
};

// The checklist slots promoted to REQUIRED (Task D): who's on site, how long
// the job takes, who supplies materials — the facts pricing most depends on.
// Every job, whether it matched a question pack or fell back to the generic
// flow, must have these asked before a normal wrap, so they can never surface
// after the call as a contractor flag. An "I don't know" is a fine answer — it
// flows to the assumptions layer, not a flag.
export const REQUIRED_CHECKLIST_QUESTIONS: ChecklistQuestionId[] = [
  "crew",
  "duration",
  "materials_supply",
  // Promoted 22 Sep, by the owner's decision. Not asking it does not leave a
  // field blank -- it leaves the CONTRACTOR to price their own materials by
  // hand, on a quote they have just talked through, because Motko will not
  // invent the figure. Every material line came back "Not priced".
  //
  // Safe to promote because of the exemptions in isMaterialPricesSlotAnswered:
  // it is not asked when nothing was named, when the customer buys the lot,
  // when the job has a fixed price, or when any figure was given. What is left
  // is precisely the call that would otherwise produce an unpriced quote, and
  // a deflection lands in declined_slots, which the checklist filters. Neither
  // can trap a wrap.
  "material_prices",
  // Added by D12. Access, by contrast, is NOT here and never was: it is a
  // discretionary detail asked only when the job implies it matters (D11), and
  // it has never consumed a required turn.
  "working_dates",
  // Promoted 8 Sep (P2-13). It was displayed and dropped: null on 13 of the 14
  // completed SoWs in production, with `declined_slots` empty on every recent
  // one — never asked, not refused.
  //
  // It concerns money, and not only as a missing field. `agreedPriceDisagrees`
  // is the send-time guard for the two independently-stored figures for one job
  // disagreeing — it exists because a quote went out reading "at a fixed price
  // of £5,000" above a single priced line of £5.00 — and it returns false when
  // EITHER figure is absent. Unasked, it was dead on almost every job.
  //
  // Safe to promote because of how "answered" is defined below: the OBJECT'S
  // PRESENCE satisfies it, not any figure being set, and the update_sow tool
  // already says to "set this even if nothing was agreed (all fields empty), so
  // it's clear you asked". Nothing-agreed clears it in one breath, and a
  // deflection lands in `declined_slots`, which the checklist filters. Neither
  // can trap a wrap.
  "agreed_costs",
];

// The required subset of getUnansweredChecklistQuestions — the slots that
// still block a clean wrap. Used by the live client to force these three to
// be asked before ending a call the model/contractor tried to conclude.
export const getUnansweredRequiredChecklistQuestions = (sow: SowState): ChecklistQuestionId[] =>
  getUnansweredChecklistQuestions(sow).filter((id) => REQUIRED_CHECKLIST_QUESTIONS.includes(id));

// VOICE-3: Detects missing customer details that should have been captured during
// voice intake. Returns which customer detail slots are missing:
//  - "customer_name" if no name present
//  - "customer_contact" if neither phone nor email present (one contact channel is enough)
//  - Site address is NOT included in the blocking list (it's reported separately)
//
// Treats whitespace-only strings, empty strings, null, and undefined as missing.
// Analogous to getUnansweredChecklistQuestions, but for customer details instead
// of checklist slots.
export const getMissingCustomerDetails = (
  sow: Pick<SowState, "customer_name" | "customer_phone" | "customer_email">,
): CustomerDetailSlot[] => {
  const missing: CustomerDetailSlot[] = [];

  // Helper: treats null, undefined, empty string, and whitespace-only as missing
  const isMissing = (value: string | null | undefined): boolean => {
    return value == null || value.trim() === "";
  };

  if (isMissing(sow.customer_name)) {
    missing.push("customer_name");
  }

  // One contact channel is enough (matching quote editor validation at
  // src/app/jobs/[id]/quote-editor.tsx:274). Missing means BOTH are absent.
  if (isMissing(sow.customer_phone) && isMissing(sow.customer_email)) {
    missing.push("customer_contact");
  }

  // site_address is NOT included here. That is P1·6's decision and
  // tests/acceptance/373.test.tsx freezes it — "reports missing site address
  // separately, not as a blocking gap". See missingSiteAddress below, which is
  // the separate mechanism that assertion has always pointed at.

  return missing;
};

/**
 * The site address, reported on its own — the "different mechanism"
 * `tests/acceptance/373.test.tsx` names and nothing ever built.
 *
 * P1·6 kept `site_address` out of `unasked_required` and out of
 * `wrap_incomplete`. Production says that was too quiet: **11 of the 15 signed
 * contracts have no site address**, and 14 of the 24 SoWs carry none. A signed
 * contract that does not say where the work happens is a worse document than a
 * quote missing a checklist answer, and nothing anywhere told the contractor.
 * `CUSTOMER_DETAIL_LABELS.site_address` has existed since VOICE-3 and was dead:
 * a label for a slot no code ever produced.
 *
 * Superseded on Jacob's decision of 9 Sep, and deliberately only half of it. It
 * REPORTS — the job-page banner gains "the site address" alongside the customer
 * details it already lists. It does NOT gate: `concludeOrAskRequired` detours on
 * `getUnansweredRequiredChecklistQuestions`, which is checklist slots only and
 * is untouched, so no call is ever held open for this. Holding a wrap for it is
 * the trap P1·6 was right to avoid.
 *
 * Kept out of `getMissingCustomerDetails` rather than added to it, so 373's
 * frozen assertion stays true AND stays meaningful: that function is still the
 * blocking list, and this is still separate.
 */
export const missingSiteAddress = (
  sow: Pick<SowState, "site_address">,
): CustomerDetailSlot[] =>
  sow.site_address == null || sow.site_address.trim() === "" ? ["site_address"] : [];

// Required-slot coverage for a completed SoW — telemetry logged with
// voice_session_completed. `asked` is what the client reports it actually put
// to the contractor (deduped, required-only); `answered` is how many of those
// landed a concrete value in the SoW; `unknown` is the remainder (asked, but
// the contractor didn't know — flows to assumptions rather than being a flag).
export const summarizeRequiredSlotCoverage = (
  sow: SowState,
  asked: ChecklistQuestionId[],
): { asked: number; answered: number; unknown: number } => {
  const requiredAsked = [...new Set(asked)].filter((id) =>
    REQUIRED_CHECKLIST_QUESTIONS.includes(id),
  );
  const unanswered = getUnansweredChecklistQuestions(sow);
  const answered = requiredAsked.filter((id) => !unanswered.includes(id)).length;
  return { asked: requiredAsked.length, answered, unknown: requiredAsked.length - answered };
};

// Why a live intake ended. Logged with voice_session_completed so a
// regression of the old "session could never conclude" loop is visible in
// the events data: a spike in cap_questions/cap_time means the model is
// failing to wrap up on its own and the hard safety net is doing it instead.
export type WrapReason = "slots" | "user" | "cap_questions" | "cap_time" | "manual";

// VOICE-4: Returns whether a wrap reason represents a capped ending (the call
// was terminated because a hard limit was hit) versus a natural ending.
export const endedOnCap = (reason: WrapReason): boolean => {
  return reason === "cap_questions" || reason === "cap_time";
};

// Hard caps that guarantee a live intake always terminates, independent of
// the model choosing to call wrap_up. Belt-and-braces on top of the
// model-level question budget — the failure mode being fixed is the model
// looping forever, so termination can't depend on the model behaving.
export const MAX_ASSISTANT_QUESTIONS = 12;
export const MAX_SESSION_MS = 6 * 60 * 1000;

// Plain-language "I'm finished" signals the contractor might say to end the
// call themselves. Deliberately phrase-based (not a bare "done", which
// appears in "not done yet") so an ordinary mid-job remark never ends the
// call prematurely.
const COMPLETION_PHRASES = [
  "that's it",
  "thats it",
  "that's everything",
  "thats everything",
  "that's all",
  "thats all",
  "that's the lot",
  "thats the lot",
  "that's me done",
  "thats me done",
  "i'm done",
  "im done",
  "we're done",
  "were done",
  "nothing else",
  "that's us",
  "thats us",
];

export const userSignaledCompletion = (utterance: string): boolean => {
  const text = utterance.trim().toLowerCase();
  return COMPLETION_PHRASES.some((phrase) => text.includes(phrase));
};

// Deterministically resolves WHY a live intake is ending, in priority order,
// so the reason logged is unambiguous and the client stays a thin caller.
// Manual (the contractor tapped "Finish and price it") outranks everything —
// they chose to stop. Then an explicit spoken "that's it". Then the two hard
// caps (questions before time, since hitting the question cap is the more
// specific signal). Otherwise the ordinary path: the checklist is satisfied.
export const resolveWrapReason = (input: {
  manual: boolean;
  userSignaledDone: boolean;
  questionsAsked: number;
  elapsedMs: number;
}): WrapReason => {
  if (input.manual) return "manual";
  if (input.userSignaledDone) return "user";
  if (input.questionsAsked >= MAX_ASSISTANT_QUESTIONS) return "cap_questions";
  if (input.elapsedMs >= MAX_SESSION_MS) return "cap_time";
  return "slots";
};

/**
 * The descriptions of work the statement of work put OUTSIDE this quote.
 *
 * `excluded` says so outright. `provisional_sum` says it may need a separate
 * quote later — which, for the purpose of "is this a line the customer pays
 * for today", is the same answer. `assumed_ok` is not included: that is work
 * IN the quote which merely carries a caveat.
 *
 * Fed to the compiler so a line describing this work does not sit in the
 * payable table with no price on it, blocking the quote.
 */
export const outOfScopeNotes = (sow: Pick<SowState, "assumptions_and_unknowns"> | null): string[] =>
  (sow?.assumptions_and_unknowns ?? [])
    .filter((entry) => entry.treatment === "excluded" || entry.treatment === "provisional_sum")
    .map((entry) => entry.description)
    .filter((description) => description.trim().length > 0);
