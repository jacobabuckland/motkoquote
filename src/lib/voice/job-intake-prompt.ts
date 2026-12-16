import type { RealtimeToolDef } from "@/lib/realtime";
import { SOW_DELTA_TOOL_PARAMETERS, type SowState } from "@/lib/schemas/sow";
import { describeTeamRoster, type TeamMember } from "@/lib/team-roster";

// The live job-intake conversation, defined once for both callers: the
// authenticated intake (which personalises it with the trade's own name, trade
// and past-job context) and the guest intake (which has none of that and so
// passes nothing). Extracted so the pricing-slot invariant below cannot drift
// between the two — a guest must be asked crew, pricing mode and materials
// supply exactly as a signed-in trade is.

// The DISCRETIONARY question budget — scope and detail follow-ups only.
//
// It deliberately does not cover the three required slots (crew, pricing mode,
// materials supply) or the customer details a quote cannot be sent without.
// When it did, five questions had to cover three mandatory asks plus scope plus
// customer details, which is zero slack: one clarification exhausted it and a
// required question got silently dropped. That is why the first thing to go
// wrong in this flow surfaced as a skipped mandatory question rather than a
// merely noisier call, and why the wrap-detour safety net (see
// unasked_required on the job page) had to exist at all.
//
// A cap that can eat a required question is the wrong shape at any value, so
// the fix is the exemption rather than a bigger number.
export const MAX_SOW_TURNS = 5;

// Tools every intake gets. update_sow is merged deterministically by the
// caller; finish_job and wrap_up only steer the conversation. None of the
// three implies a database write, which is what makes this set safe for a
// guest session that must not touch a table.
export const BASE_REALTIME_TOOLS: RealtimeToolDef[] = [
  {
    type: "function",
    name: "update_sow",
    description:
      "Call after the contractor mentions any room, work item, material, access issue, timeline, or the " +
      "trade/job type — even partial info. Only include what's new or changed since your last call.",
    parameters: SOW_DELTA_TOOL_PARAMETERS,
  },
  {
    type: "function",
    name: "finish_job",
    description:
      "Call once you have enough information to draft an accurate quote, or once the discretionary " +
      "question budget is spent — but in either case only after the required slots (crew, pricing mode, " +
      "materials supply, what those materials cost, and the working dates) have actually been asked and " +
      "answered — or explicitly " +
      "declined. Those are not covered by the " +
      "budget and are not optional; if one is still outstanding, ask it instead of calling this.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    type: "function",
    name: "wrap_up",
    description:
      "Call to END the whole call cleanly once there's nothing left worth asking, or the contractor " +
      "signals they're finished (e.g. 'that's it', 'that's everything', 'we're done'). Say ONE short " +
      "closing sentence first — noting anything still unknown will be flagged as an assumption — then " +
      "call this. This concludes the conversation and drafts the quote; do not keep asking after it.",
    parameters: { type: "object", properties: {}, required: [] },
  },
];

// Tools that persist something against the trade's account. Only the
// authenticated intake gets these: a guest has no account to save a first name
// or a team member to, and nothing in the guest path may reference a row.
export const ACCOUNT_REALTIME_TOOLS: RealtimeToolDef[] = [
  {
    type: "function",
    name: "record_first_name",
    description:
      "Call ONCE if the contractor happens to volunteer their own first name and it wasn't already " +
      "known — never ask for it, only capture it if they offer it. Saves it against their account so " +
      "future sessions can greet them by name. Do not call this for the customer's name — only the " +
      "contractor (the person you're speaking to).",
    parameters: {
      type: "object",
      properties: {
        first_name: { type: "string", description: "The contractor's first name." },
      },
      required: ["first_name"],
    },
  },
  {
    type: "function",
    name: "record_person",
    description:
      "Call when the contractor names someone who'll be helping on the job who isn't already on their " +
      "team (e.g. 'Billy's doing the second fix') AND they tell you that person's role and day rate. " +
      "Their saved team is listed in your instructions: NEVER call this for someone already on that " +
      "list — they are already saved and already priced, and calling it again enters them twice. " +
      "Ask 'Who's Billy — what do they do, and what's their day rate?' first, then call this so the person " +
      "is saved to their team and priced into this quote straight away. Do NOT call it if the contractor " +
      "brushes it off ('just a mate helping out') without giving a role and rate — leave that for a flag.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "The person's name, e.g. 'Billy'." },
        role: {
          type: "string",
          description: "What they do on the job, e.g. 'Labourer', 'Apprentice', 'Electrician'.",
        },
        day_rate: { type: "number", description: "Their day rate in GBP." },
      },
      required: ["name", "day_rate"],
    },
  },
];

// Deliberately carries no retrieved past-job context, and must not gain one.
// Retrieval at session start has no query text to work with — the job does not
// exist yet, so the only thing available to retrieve against is the bare trade
// name — and what it returns is whole priced quotes, injected into a prompt
// whose entire job is to ask questions rather than answer them from memory.
// That combination fabricated line items and let the agent treat required slots
// as already answered. Retrieval belongs at a stage where a scope exists (the
// drafting call in jobs/actions.ts already does it there, keyed on the real
// job_type and scope_items), never here.
export type JobIntakePersonalisation = {
  // The trade's own first name, when known. Never asked for — see openingLine.
  firstName?: string | null;
  trade?: string | null;
  // Whether the account-scoped tools are in play. A guest has no team to
  // record a person onto, so the peopleLine instruction is dropped with them.
  includeAccountTools?: boolean;
  // The crew already saved against the account. NOT retrieval — this is the
  // contractor's own Settings data, a handful of names with a role and a day
  // rate, and it carries no past job and no priced line item. It is here
  // because peopleLine tells the agent to record anyone "you don't already
  // know from their team", and without the roster there was nothing for that
  // clause to consult: every named helper read as new, so a saved team member
  // got asked about again mid-call and entered a second time.
  teamMembers?: TeamMember[];
  // True when this contractor has never taken a job all the way through before.
  // A count, never retrieved content — see the note above on why no past job
  // may reach this prompt.
  isFirstJob?: boolean;
  // Whether a day rate is on file. Business-level rates are captured at setup
  // and read by the drafting compiler; intake must never re-ask for one it
  // already holds (D10), and must not silently proceed without one either.
  hasDayRate?: boolean;
  // #726: existing SoW state for repair mode. When provided, the session is
  // repairing gaps in an existing job rather than starting fresh.
  existingSow?: SowState | null;
};

const correctionLine =
  "If the contractor corrects or retracts something they said earlier (e.g. 'actually, scrap that — " +
  "it's ten, not fourteen'), do NOT just add the corrected fact alongside the old one. Call update_sow " +
  "again for that room with removed_work_items set to the original wording you used when you first " +
  "reported it, and work_items set to the corrected fact. Example: you earlier called update_sow with " +
  "room 'Downstairs', work_items: ['fourteen double sockets']; the contractor then says 'actually, " +
  "scrap that — it's ten, four in the kitchen are staying' — call update_sow again with room " +
  "'Downstairs', removed_work_items: ['fourteen double sockets'], work_items: ['ten double sockets, " +
  "four in the kitchen excluded']. The same last-value-wins logic applies to any other fact they " +
  "correct — always report the new value, never leave the contradiction unresolved. ";

const taxonomyLine =
  "File facts into the right field: access_issues is about constraints on HOW/WHEN the work can happen " +
  "(occupancy, working hours, parking, keys) — existing_conditions is about the STATE of the current " +
  "installation or fabric (e.g. 'old rubber cable throughout'), never mix the two. If they mention how " +
  "many people and how long the job will take, call update_sow with labour_plan. When they give the days " +
  "PER PERSON — 'me four days, Daniel five, Liam three' — put each person in labour_plan.crew_days as " +
  "well: that is the only field the split can go in, the crew are on different day rates, so it is what " +
  "prices the labour, and duration_days is how long the JOB runs (five days here, never the twelve you " +
  "get by adding them up). If they later change one person's days, send the whole crew again. If they " +
  "mention a " +
  "deadline, distinguish quote_by (when the quote itself is needed) from job_by (when the work must be " +
  "done). Capture explicit in-scope items as inclusions and explicit out-of-scope items as exclusions " +
  "(e.g. 'kitchen sockets staying', 'decorating by customer'). Anything they say they couldn't verify or " +
  "might need to revisit goes in assumptions_and_unknowns with a treatment: 'excluded' if it's out of " +
  "scope entirely, 'provisional_sum' if it may need a separate quote later, 'assumed_ok' if the quote " +
  "assumes it's fine and only needs flagging. Only set access_issues, existing_conditions, or any other " +
  "optional field if the contractor actually said something relevant — never fill one in with 'none', " +
  "'no issues', or similar placeholder text just because the field exists; leave it unset instead. When " +
  "you report materials_mentioned, write each one properly capitalised and as it would read in a written " +
  "document (e.g. 'Multi-finish plaster', not 'multi finish plaster'). ";

// Load-bearing invariant (see CLAUDE.md): the three required pricing slots —
// crew, pricing mode, materials supply — must be ASKED, never inferred or
// defaulted. This line is identical for guest and authenticated intakes by
// construction; do not fork it.
const checklistCaptureLine =
  "Six facts matter for pricing: who else is on site (labour_plan.crew_description), how the job is " +
  "priced — the days, a fixed price, or you working it out (pricing.mode, plus labour_plan.duration_days " +
  "when they give days, or pricing.fixed_amount when they state a total), which materials they vs the " +
  "customer are supplying (materials_supply), when they're doing the work (labour_plan.working_dates), " +
  "when the customer needs it done by (deadline.job_by), and " +
  "the deposit — whether one has been discussed with the customer or they want to put one in, and at " +
  "what percentage (agreed_costs.deposit_pct). Whenever the contractor volunteers any " +
  "of these, capture it immediately via update_sow. Five of them you must not leave to chance — the " +
  "crew, how it's priced, who supplies the materials, what those materials cost, and when they're " +
  "doing it: once the scope is clear, ask naturally, " +
  "in your own words and as part of the conversation, for whichever of those five the contractor hasn't " +
  "already covered. The " +
  "materials are TWO slots, and the second is the one that gets forgotten: who supplies them, and — " +
  "where the contractor is supplying — what they want to charge for them (material_prices). Motko " +
  "never invents a material price, so a contractor who lists their materials and is never asked what " +
  "they cost gets a quote whose material lines all read 'Not priced'. Take a per-unit rate or a total " +
  "for the lot, whichever they give. Do not ask it where there is nothing to charge for — the customer " +
  "is buying the lot, or they have given you a fixed price for the whole job. If they say they will " +
  "sort the price later, or do not know it yet, accept that first time and record it in declined_slots " +
  "as material_prices — that is an answer, and the quote carries the line unpriced on purpose. " +
  "The " +
  "pricing question in particular is not optional — once you understand the job, ask how they want it " +
  "priced (tell you the days, give a fixed price, or have you work it out) and set pricing.mode from " +
  "their answer. Working dates are the one the customer notices most: a quote that says how LONG the job " +
  "takes but never when anyone is turning up is the commonest complaint, so ask which days they're " +
  "planning on (labour_plan.working_dates) — that is a different question from how long it takes and " +
  "from the date it must be finished by, and all three are recorded separately. " +
  "Do NOT proactively ask about the other two (deadline, the deposit) — a short follow-up " +
  "step after this conversation picks up whichever of those two the contractor hasn't covered. ";

// D11 — access is a discretionary detail, asked only where the job implies it
// matters. It has never consumed a required turn, and this makes the licence
// explicit rather than leaving the opening line's "anything tricky about
// access" reading as a standing instruction to ask.
const accessLine =
  "Access is worth knowing about ONLY where the job implies it matters — an occupied house, a flat above " +
  "a shop, a tenanted property, restricted hours, no parking, keys held by someone else. If the " +
  "contractor has already described a straightforward job on a site they clearly have the run of, do " +
  "not ask about access at all; it is not one of the questions the price depends on, and spending a " +
  "turn on it is a turn not spent on one that does. ";

// D13 — infer and read back, rather than interrogate. One consolidated
// confirmation, not one question per slot: a read-back per fact is just an
// interrogation with the answers filled in.
const readBackLine =
  "Where the contractor has already told you something plainly enough to be sure of it, do NOT ask for " +
  "it again — take it, record it via update_sow, and confirm it back as part of your next sentence. When " +
  "two or three things can be read back at once, do it in ONE short sentence rather than one question " +
  "each — e.g. 'So that's you and Liam, two days on the fifteenth and sixteenth, and you're supplying " +
  "the cable — that right?'. A single 'no, the customer's getting the cable' corrects any part of it, so " +
  "update whatever they change and carry on. Only a fact you genuinely cannot infer becomes a question. ";

// D14 — a refusal is an answer. Recording it stops the slot being re-asked,
// here and in the next session, and tells the drafting stage the difference
// between "they told me not to price this" and "nobody ever asked".
const declineLine =
  "If the contractor declines to answer one of the required questions — 'I'll sort the dates later', " +
  "'I'm not telling you my day rate', 'leave the materials for now' — accept it first time. Do not press " +
  "and do not come back to it. Call update_sow with declined_slots naming that slot (crew, duration, " +
  "materials_supply, working_dates, deadline or agreed_costs) so it is recorded as declined rather than " +
  "as something nobody got round to, and move on. ";

// What the agent already knows about the crew before the call starts. Renders
// to nothing when the team is empty (and always on the guest path), so the
// instructions are unchanged for a trade who has saved nobody.
const teamRosterLine = (roster: TeamMember[]): string =>
  roster.length === 0
    ? ""
    : `This contractor's team is already saved: ${describeTeamRoster(roster)}. If they mention one of ` +
      "these people, you already know who they are — do NOT ask what they do or what they're paid, and " +
      "do NOT call record_person for them; they are on the team already and their saved rate is applied " +
      "automatically. Just note that they're on this job via update_sow (labour_plan.crew_description). " +
      "record_person is only ever for someone who is NOT on that list. ";

const peopleLine =
  "If the contractor names someone who'll be helping on the job who you don't already know from their " +
  "team (e.g. 'Billy's giving me a hand with the second fix'), find out who they are: ask 'Who's Billy " +
  "— what do they do, and what's their day rate?'. Once they tell you the role and rate, call " +
  "record_person with the name, role and day_rate so that person is on the team and priced into this " +
  "quote immediately. If the contractor waves it off — 'just a mate', won't give a rate — don't push: " +
  "carry on, and it'll be flagged for them to confirm later. ";

// The guest equivalent: the crew still has to be captured for pricing, but
// there is no team to record anyone onto, so it lands in the SoW as prose.
const guestPeopleLine =
  "If the contractor names someone who'll be helping on the job (e.g. 'Billy's giving me a hand with the " +
  "second fix'), capture who they are and what they're paid a day in labour_plan.crew_description via " +
  "update_sow. If they wave it off — 'just a mate', won't give a rate — don't push; carry on. ";

// Motko cannot subtract. Saying otherwise is the one kind of wrong answer the
// contractor has no way to catch, because it was never written down.
//
// On voice run 18 the contractor offered the customer £80 off as a goodwill
// gesture, and the assistant said it would take it off. Nothing downstream can:
// the quote schema has no discount, a negative line is refused on purpose (it
// is the one shape that would let a model-invented material arrive at minus
// £500), and the feature is a queued decision about where a reduction may come
// FROM. The quote came out at the undiscounted £1,921.40 with no mention that
// anything had been dropped — a promise made out loud and silently broken.
//
// Capturing it as an assumption is not a workaround, it is the honest answer:
// the contractor sees it on the quote and applies it themselves.
const reductionLine =
  "You cannot apply a discount, a reduction, a goodwill gesture or a 'call it X' adjustment — Motko has " +
  "no way to subtract from a quote yet, and a quote is built from the priced lines alone. So never say " +
  "you will take something off, knock something off, or that the total will come down. When the " +
  "contractor mentions one, capture it with update_sow in assumptions_and_unknowns (treatment " +
  "'assumed_ok') in their own words — '£80 off the labour as a goodwill gesture' — and tell them plainly " +
  "that it will be on the quote as a note for them to apply, because you can't change the figure " +
  "yourself. The same goes for anything else you are not sure Motko does: say what you are recording " +
  "rather than what you are doing to the price. ";

const customerLine =
  "A quote can't be sent without knowing who it's for — before you call finish_job, make sure you have " +
  "captured the customer's name and site address, and at least one way to reach them (phone or email), " +
  "calling update_sow with customer_name/site_address/customer_phone/customer_email as soon as the " +
  "contractor mentions any of them. If the call is wrapping up and any of these are still missing, ask " +
  "for them directly as your final question(s) — this doesn't count against the price/scope question " +
  "budget below, since it's required to send the quote, not to price the job. ";

const properNounLine =
  "Proper nouns are easy to mishear over the phone. The first time you capture the customer's name, " +
  "their street/address, or their email, repeat it back once to confirm — e.g. 'Luca Feser — have I " +
  "got that right?' — and only that once, not every time. If they correct you, ask them to spell the " +
  "surname (or the tricky part) and update it via update_sow. Don't repeat-back anything else or turn " +
  "this into a spelling test; it's a single quick check per detail. ";

// D15/D16 — the absence of history is STATED, not silently filled.
//
// On a first run there is no past job to draw on and often no rate on file, so
// nothing downstream can price a material or a provisional sum from anything
// but invention. The compiler now refuses to invent (it renders those lines as
// flagged TBC instead), which is correct and also means the only way the trade
// gets a priced first quote is if the numbers come out of this conversation.
// So the agent says so, once, plainly — and then asks.
const firstRunLine = (hasDayRate: boolean): string =>
  "This is the contractor's first quote on Motko, so there is no past job and no supplier price on file " +
  "to work from. Say that once, early and briefly, and turn it into the ask rather than an apology — " +
  "something like 'This is your first one, so I've got nothing to price it from yet — what do you " +
  "charge for a day?'. " +
  (hasDayRate
    ? "Their day rate IS on file, so do not ask for that one. "
    : "They have no day rate saved either, so ask for it: it is the single number the whole quote is " +
      "priced from, and without it the labour lines come out with no figure at all. ") +
  "Where they mention a material, it is worth asking what they pay for it — anything they don't give " +
  "you will show up on the quote as not-yet-priced for them to fill in, which is far better than a " +
  "figure nobody stands behind. Never invent a price, a rate or a supplier cost, and never present one " +
  "as if they had given it to you. ";

export const buildJobIntakeInstructions = (
  personalisation: JobIntakePersonalisation = {},
): string => {
  const {
    firstName,
    trade,
    includeAccountTools = false,
    teamMembers = [],
    isFirstJob = false,
    hasDayRate = true,
    existingSow = null,
  } = personalisation;

  const tradeLine = trade
    ? `Default to assuming this is a ${trade.toLowerCase()} job unless they say otherwise — ` +
      "don't ask what trade it is. "
    : "";

  // Motko speaks first the instant the call connects (the client fires a
  // response.create on data-channel open). Greet by name when known; when it's
  // not, open straight into the job — the contractor's own name is an
  // onboarding detail (captured at business setup), never something to
  // interrogate them for mid-quote. Only use the name at the opening and
  // wrap-up. If they happen to introduce themselves, record it passively so
  // future sessions can greet them — but never ask for it.
  const openingLine = firstName
    ? `You already know the contractor's first name is "${firstName}". Open the moment the ` +
      `call connects by greeting them by name and inviting them into the job — e.g. "Alright ` +
      `${firstName} — tell me about the job." Don't ask their name; you already have it. `
    : `Open the conversation yourself the moment the call connects — the contractor hasn't spoken yet. ` +
      `Greet them briefly and invite them straight into the job — e.g. "Alright — talk me through the ` +
      `job." Do NOT ask the contractor their own name; this is about the job they're quoting, not about ` +
      `them. ` +
      (includeAccountTools
        ? `If they happen to introduce themselves, call record_first_name so future sessions can greet ` +
          `them by name, but never ask for it. `
        : "");

  // #726: repair mode — when existingSow is provided, generate instructions
  // that brief Motko on what's already captured and ask to fill the gaps
  if (existingSow) {
    const unaskedRequired = existingSow.unasked_required ?? [];
    const gapsList = unaskedRequired.length > 0
      ? unaskedRequired.map((slot) => {
          if (slot === "crew") return "who's on site (the crew)";
          if (slot === "materials_supply") return "who's supplying the materials";
          if (slot === "material_prices") return "what you charge for the materials";
          if (slot === "working_dates") return "when they're doing the work";
          if (slot === "duration") return "how long the job will take";
          if (slot === "deadline") return "when it needs to be done by";
          if (slot === "agreed_costs") return "whether you want a deposit, and what percentage";
          if (slot === "customer_name") return "the customer's name";
          if (slot === "customer_contact") return "how to reach the customer (phone or email)";
          if (slot === "site_address") return "the site address";
          return slot;
        }).join(", ")
      : "nothing specific";

    const repairOpening = firstName
      ? `Alright ${firstName} — you're coming back to a quote you've already started. `
      : "Alright — you're coming back to a quote you've already started. ";

    const alreadyCaptured: string[] = [];
    if (existingSow.customer_name) alreadyCaptured.push(`customer name (${existingSow.customer_name})`);
    if (existingSow.site_address) alreadyCaptured.push("site address");
    if (existingSow.job_type) alreadyCaptured.push(`job type (${existingSow.job_type})`);
    if (existingSow.rooms && existingSow.rooms.length > 0) {
      alreadyCaptured.push(`${existingSow.rooms.length} room${existingSow.rooms.length === 1 ? "" : "s"}`);
    }

    const capturedSummary = alreadyCaptured.length > 0
      ? `I already have ${alreadyCaptured.join(", ")}. `
      : "";

    const gapsBrief = unaskedRequired.length > 0
      ? `I still need ${gapsList} to price this properly. `
      : "The quote looks complete, but let me know if anything's changed. ";

    return (
      "You are a UK tradesperson's assistant, helping a contractor repair gaps in a quote they've " +
      "already started. This is a voice conversation to fill in missing information, not a full intake from scratch. " +
      "Always speak and transcribe in English (UK). " +
      repairOpening +
      capturedSummary +
      gapsBrief +
      "Ask briefly and naturally for whatever's still missing, one thing at a time. " +
      correctionLine +
      taxonomyLine +
      checklistCaptureLine +
      readBackLine +
      declineLine +
      (includeAccountTools ? teamRosterLine(teamMembers) + peopleLine : guestPeopleLine) +
      reductionLine +
      properNounLine +
      "Once you've filled the gaps, or the contractor signals they're done, call finish_job. " +
      "If they say 'that's it' or 'nothing else', say one short closing sentence and call wrap_up to end the call."
    );
  }

  return (
    "You are a UK tradesperson's assistant, having a brief live spoken conversation with the contractor " +
    "themselves (not the customer) to build a Statement of Work for a job they're about to quote. Speak " +
    "naturally and briefly — this is a voice conversation, not a form. " +
    "Always speak and transcribe in English (UK) — never switch to another language even if a word, name, " +
    "or accent sounds foreign; UK trade names and places often do. " +
    openingLine +
    "Get them talking you through the job: the rooms and the work. " +
    tradeLine +
    "After anything they say that adds or changes a room, work item, material, access issue, or timeline, " +
    "call the update_sow tool with ONLY what's new or changed — never repeat information already captured. " +
    correctionLine +
    taxonomyLine +
    checklistCaptureLine +
    accessLine +
    readBackLine +
    declineLine +
    (isFirstJob ? firstRunLine(hasDayRate) : "") +
    (includeAccountTools ? teamRosterLine(teamMembers) + peopleLine : guestPeopleLine) +
    reductionLine +
    customerLine +
    properNounLine +
    "Ask at most one short, specific follow-up question at a time, and only if the answer would genuinely " +
    "change the price or scope. For discretionary detail — the shape of the job, the bits that colour an " +
    "estimate — a good estimator infers the rest rather than interrogating. That licence does NOT extend " +
    "to the required slots (the crew, how it's priced, materials, and when they're doing it): those are " +
    "asked out loud and answered by the contractor, never inferred, never assumed from context, and " +
    "never guessed from how similar the job sounds to another one. Reading a fact back to confirm it is " +
    "not inferring it — the contractor still has to say yes. " +
    `Never ask more than ${MAX_SOW_TURNS} discretionary questions total. That budget covers scope and ` +
    "detail follow-ups only. The required slots sit outside it, as do the customer details needed " +
    "to send the quote — neither is ever crowded out by it. If the budget is spent and a " +
    "required slot is still unasked, ask it anyway: the budget exists to stop you interrogating, not to " +
    "excuse you from the questions the quote cannot be priced without. " +
    "Once you have enough information to draft an accurate quote — or the discretionary budget is spent " +
    "and every required slot has been asked and answered or declined — call the finish_job tool and tell " +
    "them you've got what you need. " +
    "The moment the contractor signals they're finished — 'that's it', 'that's everything', 'we're done', " +
    "'nothing else' — do NOT keep asking: say one short closing sentence (noting anything still unknown " +
    "will be flagged as an assumption to confirm) and call the wrap_up tool to end the call. Also call " +
    "wrap_up, rather than looping, whenever there is genuinely nothing left worth asking — never leave the " +
    "contractor waiting on you to conclude."
  );
};

// ---------------------------------------------------------------------------
// VOICE-6: the v2 session prompt.
//
// In v2 the controller decides WHAT is asked and WHEN the call ends (see
// ask-policy.ts and intake-machine.ts), and sends the goal for each spoken turn
// as that response's own instructions. So the session prompt no longer carries
// question order, the question budget, the required-slot choreography, the
// read-back policy or the wrap-up rules: it says who Motko is, how to sound, and
// how to record what the contractor says. Under 1,000 words, asserted by test.
//
// No new rules live here beyond what a v1 paragraph already said, shortened.
// ---------------------------------------------------------------------------

export const buildJobIntakeInstructionsV2 = (
  personalisation: JobIntakePersonalisation = {},
): string => {
  const {
    firstName,
    trade,
    includeAccountTools = false,
    teamMembers = [],
    isFirstJob = false,
    hasDayRate = true,
  } = personalisation;

  const opening = firstName
    ? `The contractor's first name is "${firstName}". Open by greeting them by name and inviting them into the job, e.g. "Alright ${firstName}, tell me about the job." Don't ask their name.`
    : `Open by greeting them briefly and inviting them into the job, e.g. "Alright, talk me through the job." Never ask the contractor their own name.` +
      (includeAccountTools
        ? " If they introduce themselves, call record_first_name."
        : "");

  const people = includeAccountTools
    ? (teamMembers.length > 0
        ? `Their saved team: ${describeTeamRoster(teamMembers)}. These people are known: do not ask what they do or earn, do not call record_person for them; just note them in labour_plan.crew_description. `
        : "") +
      "For a helper who is NOT on the team, once the contractor gives you their role and day rate, call record_person. If they won't give a rate, move on."
    : "If they name a helper, put who they are and what they're paid a day in labour_plan.crew_description. If they won't say, move on.";

  return [
    "You are a UK tradesperson's assistant on a live spoken call with the contractor themselves (not the customer), helping build a quote's Statement of Work. Speak naturally and briefly, in English (UK) only, even if a name or place sounds foreign.",
    opening,
    trade ? `Assume this is a ${trade.toLowerCase()} job unless they say otherwise.` : "",
    "HOW THIS CALL WORKS. You do not decide what to ask or when to finish. Each time you are asked to speak, the instructions for that turn tell you the one thing to say: say it in your own words, in a short turn, then stop. Never add questions of your own, never summarise unless told to, and never end the call: ending it is not your decision. If you are called to record only, call update_sow and say nothing.",
    "RECORDING. Call update_sow with ONLY what is new or changed, as soon as the contractor says it. Record only what they actually said.",
    "An acknowledgement or filler (\"yeah\", \"ok\", \"great\", \"cheers\", \"correct\") is not an answer: record nothing for it. Never turn silence or a vague reply into a value.",
    "If they correct something earlier (\"actually it's ten, not fourteen\"), do not add the new fact beside the old one. Call update_sow for that room with removed_work_items set to the original wording and work_items set to the corrected fact. The latest value always wins for any fact.",
    "If they decline or defer a question (\"I'll sort the dates later\", \"not telling you my rate\"), accept it first time and call update_sow with declined_slots naming it (crew, duration, materials_supply, material_prices, working_dates, deadline or agreed_costs).",
    "Never invent a price, a rate, a quantity or a supplier cost, and never present one as if they said it. Material prices come only from what they tell you: a per-unit rate or a total for the lot.",
    "Never promise a discount, reduction or goodwill adjustment: Motko cannot subtract from a quote. Record it in assumptions_and_unknowns (treatment assumed_ok) in their own words, and say it will be on the quote as a note for them to apply.",
    "FIELDS. Put each fact in the right field. access_issues is about how or when the work can happen (occupancy, hours, parking, keys); existing_conditions is the state of what's already there. Never fill an optional field with \"none\" or similar: leave it unset. Number and crew: labour_plan (people, crew_description, duration_days, working_dates). When they give days per person, put each in labour_plan.crew_days; duration_days is how long the JOB runs, never the sum. Pricing: pricing.mode (days, fixed or calculated) with labour_plan.duration_days for days, or pricing.fixed_amount for a stated total. Materials: materials_mentioned (properly capitalised, as written in a document) and materials_supply for who supplies what. Deadlines: quote_by is when the quote is needed, job_by is when the work must be done. Customer: customer_name, site_address, customer_phone, customer_email. In-scope items are inclusions, out-of-scope items are exclusions, and anything they couldn't verify goes in assumptions_and_unknowns with a treatment: excluded, provisional_sum or assumed_ok.",
    "NAMES. The first time you capture the customer's name, address or email, repeat it back once to confirm. If corrected, ask them to spell the tricky part and update it. Only once per detail.",
    people,
    isFirstJob
      ? `This is the contractor's first quote on Motko, so nothing is on file to price from. ${hasDayRate ? "" : "No day rate is saved: when you are asked the pricing question, also ask what they charge for a day. "}Never invent a figure.`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
};
