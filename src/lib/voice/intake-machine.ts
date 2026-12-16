import {
  CHECKLIST_QUESTIONS,
  CUSTOMER_NAME_QUESTION,
  EMPTY_SOW_STATE,
  mergeSowToolDelta,
  getMissingCustomerDetails,
  getUnansweredChecklistQuestions,
  getUnansweredRequiredChecklistQuestions,
  MAX_ASSISTANT_QUESTIONS,
  MAX_SESSION_MS,
  REQUIRED_CHECKLIST_QUESTIONS,
  resolveWrapReason,
  userSignaledCompletion,
  type ChecklistQuestionId,
  type SowState,
  type WrapReason,
} from "@/lib/schemas/sow";
import { isSpokenResponse } from "@/lib/voice/is-spoken-response";
import { emptyAskHistory, nextAsk, type Ask, type AskHistory } from "@/lib/voice/ask-policy";

// VOICE-4: the live intake conversation as a pure function.
//
//     step(state, input, env) -> { state, commands }
//
// Everything that DECIDES what the call does next lives here: the question
// queue, the caps, the wrap-up detour, the name asks, the one-owner-of-
// response.create queue and every timer. job-intake.tsx is an adapter: it feeds
// Realtime events, timer fires and button presses in, and executes the
// commands that come out (writing to the data channel, starting a timeout,
// drafting the quote). Nothing here touches WebRTC, React, the clock or the
// network, so a whole call can be replayed from a script of events -- see
// tests/helpers/fake-realtime.ts.
//
// This is a MOVE, not a redesign. The behaviour, and the reasons for it, are
// the controller's from before the move; the comments that explain a rule
// travelled with the rule. If you are changing what the call does, change it
// here and add a test that scripts the incident.

// ---------------------------------------------------------------------------
// The caps and timers. Every constant the system map lists lives here (or, for
// MAX_ASSISTANT_QUESTIONS and MAX_SESSION_MS, is re-exported from where it is
// defined) so there is one file to read to know when a call ends.
// ---------------------------------------------------------------------------

export { MAX_ASSISTANT_QUESTIONS, MAX_SESSION_MS };

/**
 * v2 only. The v2 controller asks from a policy (ask-policy.ts) rather than
 * letting the model decide, so the question cap is a safety net, not a steering
 * mechanism (VOICE-5). The session time cap is unchanged.
 */
export const V2_MAX_ASSISTANT_QUESTIONS = 20;
/** v2: how many times a failed background save is retried before it is given up. */
export const MAX_PERSIST_ATTEMPTS = 3;

/** Description phase ends after this many update_sow calls. */
export const MAX_TOOL_TURNS = 5;

// A follow-up question gets re-asked once if the contractor's answer didn't land
// in the expected field, then the app moves on rather than getting stuck
// repeating itself.
export const MAX_QUESTION_ATTEMPTS = 2;

// A wrap-up detour (the compact combined ask of any still-unanswered required
// slots when the contractor ends the call, or a cap trips) is hard-bounded to
// this many CONTRACTOR turns. Past that we draft from whatever's landed rather
// than re-asking -- un-landed required slots flow to the assumptions layer,
// never a loop.
export const WRAP_DETOUR_MAX_TURNS = 2;

// Wall-clock backstop for a wrap-up detour. The turn bound only advances on
// contractor turns; if the contractor goes silent or the Realtime channel stops
// emitting them (seen on iOS Safari when the mic/AudioContext stalls) the detour
// would otherwise hang forever -- the drafting pipeline never starts, so its own
// PIPELINE_TIMEOUT_MS never applies.
export const WRAP_DETOUR_TIMEOUT_MS = 15_000;

// How long the wrap detour waits when Motko has just asked the contractor
// something and they have not answered yet. See `deferredWrap`: the detour is a
// `response.create`, which starts talking immediately, and sending one over an
// unanswered question of our own is the app interrupting the person it just
// asked. One contractor turn releases it; this is only the backstop for a
// contractor who says nothing at all.
export const WRAP_DEFER_TIMEOUT_MS = 7_000;

// Realtime `error` events recorded per call. A misbehaving session can emit one
// per frame; each is still logged, but only this many become rows in `events`.
export const MAX_REALTIME_ERROR_EVENTS = 10;

// How many times one call may put the customer's name to the contractor, early
// follow-up and wrap-up ask together. "Asked once more at most, then it drafts":
// the name blocks the SEND, which is why it is chased at all, but a contractor
// who will not give it is not going to be talked into it by a third ask.
export const MAX_NAME_ASKS = 2;

// How long the mic has to sit below the speech threshold, after speech has
// happened, before the UI treats the contractor as "done talking for now" and
// moves to "thinking". The audio sampler that measures it lives in the
// component; the rule it applies is `silenceElapsed` below.
export const SILENCE_MS = 2800;

/** v2: how long a response.create may go unconfirmed before the queue moves on. */
export const UNCONFIRMED_GRACE_MS = 3000;

/** The local silence backstop: has the contractor been quiet long enough? */
export const silenceElapsed = (input: {
  hasSpoken: boolean;
  lastSpeechAt: number;
  now: number;
}): boolean => input.hasSpoken && input.now - input.lastSpeechAt >= SILENCE_MS;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// "description" is the initial free-form "talk me through the job" phase;
// "followup" is the one-question-at-a-time checklist phase that runs after it
// (see maybeStartFollowups) for whichever of the practical questions the
// contractor didn't already cover unprompted.
export type Phase = "description" | "followup";

// What the follow-up phase can ask. The customer's name is not a checklist slot
// (and must not become one: tests/acceptance/373 and 749 pin that), but it rides
// the same queue so it is asked early, in the flow, like crew and dates.
export type FollowupId = ChecklistQuestionId | "customer_name";

export const followupQuestionText = (id: FollowupId): string =>
  id === "customer_name" ? CUSTOMER_NAME_QUESTION : CHECKLIST_QUESTIONS[id];

// One queued response.create. `detour` marks the wrap-up ask, and `asksName`
// any request that puts the customer's name: both are tracked from the moment
// they are actually sent, not the moment they were asked for. See pump.
export type QueuedResponse = {
  instructions?: string;
  detour?: boolean;
  asksName?: boolean;
  // Set once a request has been put back after losing a collision, so it is put
  // back once and never looped.
  retried?: boolean;
  // v2: this request is the extraction turn (record what they said, say nothing).
  extract?: boolean;
  // v2: constrain the turn. "required" = tool call only (the extraction turn),
  // "none" = speech only (an ask or the read-back).
  toolChoice?: "required" | "none";
};

export type TimerId = "detour" | "defer";

export type IntakeVariant = "v1" | "v2";

export type MachineState = {
  variant: IntakeVariant;

  // The merged SoW the call has built so far.
  sow: SowState | null;
  phase: Phase;
  activeQuestion: FollowupId | null;
  followupQueue: FollowupId[];
  questionAttempts: number;
  toolTurns: number;

  // Which required slots were actually put to the contractor this call.
  askedRequiredSlots: ChecklistQuestionId[];
  // The reason a wrap was trying to conclude with while we detour to ask
  // outstanding required slots first.
  pendingWrapReason: WrapReason | null;
  // Whether Motko actually SAID the customer's name question aloud: a spoken
  // response.done after the request went out. Not "a request was handed over".
  customerNameAsked: boolean;
  nameAskAttempts: number;
  nameAskInFlight: boolean;

  // THE WRAP DETOUR MAY NOT END BEFORE IT HAS BEEN HEARD. Session 776fcf56
  // (15 Dec): the detour began and 1.7 seconds later, with no Motko speech
  // between, drafting started -- an update_sow for the PREVIOUS answer was read
  // as "the contractor answered the detour". So the detour carries three facts:
  // its ask went out, its ask was spoken, and the contractor has spoken since.
  // Only the third lets an update_sow or the turn bound end it.
  wrapDetourActive: boolean;
  wrapDetourTurns: number;
  detourAskTransmitted: boolean;
  detourAskSpoken: boolean;
  detourAnswerHeard: boolean;

  // Motko's last spoken turn ended in a question and the contractor has not
  // answered it yet, and a wrap that arrived while one was hanging.
  assistantAsked: boolean;
  deferredWrap: WrapReason | null;

  // Required slots the call ended without an answer to, from the final SoW.
  wrapIncompleteSlots: ChecklistQuestionId[];
  wrapReason: WrapReason;
  userDone: boolean;

  // Counters. `questionsAsked` counts SPOKEN assistant turns only (VOICE-1);
  // `responsesTotal` counts every response.done, beside it, never against a cap.
  questionsAsked: number;
  responsesTotal: number;
  sessionStartedAt: number;

  // ONE OWNER OF response.create. The Realtime API allows ONE active response, so
  // a request made while one is running waits in the queue and goes out on the
  // next response.done, one per response. `toolCallsPending` holds the queue
  // while a tool call has not had its output sent.
  responseActive: boolean;
  responseQueue: QueuedResponse[];
  toolCallsPending: number;
  // The last request sent that no response.created has confirmed yet. If the
  // server rejects it as a collision it is put back rather than lost.
  unconfirmedRequest: QueuedResponse | null;
  // When that request was sent, so v2 can stop waiting for a confirmation that
  // never comes (see pump).
  unconfirmedAt: number;
  realtimeErrorsReported: number;

  // v2 (VOICE-5/7). The controller owns what is asked: `askHistory` is what has
  // been put to the contractor, `currentAsk` what is being asked now (the live
  // checklist reads it, VOICE-8). A contractor turn is answered by an extraction
  // response, then ONE spoken response carrying the next ask. Saves run in the
  // background (`pendingPersists`) and never hold speech.
  askHistory: AskHistory;
  currentAsk: Ask | null;
  awaitingAsk: boolean;
  extractionInFlight: boolean;
  readBackDone: boolean;
  pendingPersists: Record<string, { current: SowState | null; delta: unknown; attempt: number }>;

  ended: boolean;
  // Transient inside one step: something asked for the queue to be drained.
  pumpRequested: boolean;
};

export const initialMachineState = (variant: IntakeVariant = "v1"): MachineState => ({
  variant,
  sow: null,
  phase: "description",
  activeQuestion: null,
  followupQueue: [],
  questionAttempts: 0,
  toolTurns: 0,
  askedRequiredSlots: [],
  pendingWrapReason: null,
  customerNameAsked: false,
  nameAskAttempts: 0,
  nameAskInFlight: false,
  wrapDetourActive: false,
  wrapDetourTurns: 0,
  detourAskTransmitted: false,
  detourAskSpoken: false,
  detourAnswerHeard: false,
  assistantAsked: false,
  deferredWrap: null,
  wrapIncompleteSlots: [],
  wrapReason: "slots",
  userDone: false,
  questionsAsked: 0,
  responsesTotal: 0,
  sessionStartedAt: 0,
  responseActive: false,
  responseQueue: [],
  toolCallsPending: 0,
  unconfirmedRequest: null,
  unconfirmedAt: 0,
  realtimeErrorsReported: 0,
  askHistory: emptyAskHistory(),
  currentAsk: null,
  awaitingAsk: false,
  extractionInFlight: false,
  readBackDone: false,
  pendingPersists: {},
  ended: false,
  pumpRequested: false,
});

/** What the machine is told. Timestamps and channel health arrive in `env`. */
export type MachineInput =
  | { type: "reset" }
  | { type: "session_started"; variant: IntakeVariant }
  | { type: "channel_opened" }
  | { type: "speech_started" }
  | { type: "error"; code: string; message: string }
  | { type: "response_created" }
  | { type: "response_done"; event: unknown }
  | { type: "transcript"; speaker: "contractor" | "assistant"; text: string }
  | {
      type: "tool_call";
      name: string;
      callId: string;
      args: string;
      // The adapter could not act on it (no channel, or no job row yet). The
      // call still counts as handled so the queue is released afterwards.
      skip?: boolean;
    }
  // The result of a persist_delta command: the merged SoW, or null if the save
  // failed (a single failed save must not kill the live conversation).
  | { type: "delta_persisted"; callId: string; sow: SowState | null }
  | { type: "timer"; id: TimerId }
  | { type: "finish_pressed" }
  | { type: "call_torn_down" };

export type MachineEnv = {
  /** Wall clock, milliseconds. */
  now: number;
  /** Whether the data channel is open right now. */
  channelOpen: boolean;
};

export type FinishSummary = {
  reason: WrapReason;
  sow: SowState | null;
  questionsAsked: number;
  responsesTotal: number;
  requiredSlotsAsked: ChecklistQuestionId[];
  unaskedRequired: ChecklistQuestionId[];
  customerNameAsked: boolean;
};

/** What the adapter must do. Order matters; they are executed as listed. */
export type MachineCommand =
  | { type: "send_response_create"; instructions?: string; toolChoice?: "required" | "none" }
  | { type: "send_tool_ack"; callId: string; output: unknown }
  | {
      type: "persist_delta";
      callId: string;
      current: SowState | null;
      delta: unknown;
      /** v2: 1 for the first save, higher for a retry. */
      attempt?: number;
    }
  | { type: "set_ask"; ask: Ask | null }
  | { type: "start_timer"; id: TimerId; ms: number }
  | { type: "cancel_timer"; id: TimerId }
  | { type: "finish"; summary: FinishSummary }
  | { type: "set_sow"; sow: SowState }
  | { type: "set_phase"; phase: Phase }
  | { type: "set_active_question"; id: FollowupId | null }
  | { type: "record_first_name"; firstName: string }
  | { type: "record_person"; person: { name: string; role?: string; day_rate: number } }
  | {
      type: "realtime_error";
      code: string;
      message: string;
      phase: Phase;
      wrapDetourActive: boolean;
      /** Whether this one becomes an `events` row (capped per call). */
      report: boolean;
    };

export type StepResult = {
  state: MachineState;
  commands: MachineCommand[];
  /**
   * response.done only: the original handler RETURNED before its UI tail (back
   * to "listening") because a cap started a detour or ended the call. The
   * adapter skips that tail when this is set.
   */
  skipUiTail: boolean;
};

// ---------------------------------------------------------------------------
// Instructions for a single response.create. They steer one response without
// changing the session-level instructions, so the rest of the live call is
// unaffected.
// ---------------------------------------------------------------------------

// Fix 3b (voice-question-quality audit): the field must be set ONLY from what
// the contractor actually expressed. A definite negative ("just me", "nothing's
// been agreed") is a real answer and is recorded. But an acknowledgement or
// filler ("great", "ok", "correct", "yeah", silence) answers nothing -- it must
// NOT be turned into a value. Session C in the audit set pricing.mode from a
// bare "Correct."; this wording, together with the deterministic gate in
// getUnansweredChecklistQuestions, stops that. If all we got was filler, re-ask
// once in different words, then leave the field unset so it flows to the
// assumptions layer as an unknown.
export const buildQuestionInstructions = (id: FollowupId) =>
  `Ask the contractor this question, in your own natural voice, then wait for their answer: ` +
  `"${followupQuestionText(id)}" Set fields via update_sow ONLY from what they actually tell you. ` +
  `A definite negative is a real answer — record it ("no one else" or "just me", "nothing's been ` +
  `agreed", "the customer's supplying everything"). But an acknowledgement or filler is NOT an answer — ` +
  `"great", "ok", "correct", "yeah", "cheers", or silence tells you nothing, so leave the field unset. ` +
  `If all you got was filler, ask once more in different words; if it's still filler, leave it unset and ` +
  `move on — it'll be carried as an unknown. Ask only this one question, nothing else — don't move on to ` +
  `any other topic.`;

// The wrap-up detour asks every still-open required slot together, in ONE short
// turn, rather than looping question-by-question -- the contractor is trying to
// end the call, so we get the must-haves in a single quick breath.
//
// The customer's name rides along when it is still missing. Reported 12 Sep:
// Motko asked "what's the customer's name and the site address?" and then, in
// the very next breath, asked the wrap-up question instead -- so the contractor
// was never able to answer either. The detour was replacing an in-flight
// question rather than joining it, because `toAsk` is checklist-only and the
// name is not a checklist slot.
//
// Name only. Contact details and the site address stay out by decision (#707):
// a trade mid-call does not know an email address, and the quote editor already
// captures all three.
export const buildCombinedWrapInstruction = (
  ids: ChecklistQuestionId[],
  askCustomerName: boolean,
) => {
  const questions = [
    ...ids.map((id) => CHECKLIST_QUESTIONS[id]),
    ...(askCustomerName ? [CUSTOMER_NAME_QUESTION] : []),
  ].join(" ");
  return (
    `Before I price this up, quickly ask the contractor these remaining questions together, in one ` +
    `short natural turn — in your own voice, not read out verbatim: ${questions} ` +
    `Ask them all in a single breath as a brief wrap-up, then wait. Record ONLY what they actually ` +
    `answer. Definite answers get set — including "you work it out" (→ calculated pricing), "no one ` +
    `else", and "nothing agreed". But filler or a non-answer ("not sure", "ok", "great", "correct", ` +
    `silence) leaves that field unset — don't invent a value from it. This is a last quick pass, so ` +
    `don't push or re-ask; whatever's still unanswered is taken as an unknown. Ask only these, nothing new.`
  );
};

// THE ONE THING THE COMPACT ASK MAY NOT LOSE. buildCombinedWrapInstruction says,
// deliberately, "don't push or re-ask; whatever is still unanswered is taken as
// an unknown". That is right for a scope slot. The customer's name is not one of
// those: a quote cannot be SENT without it. Reported 21 Sep, from a live call:
// "Has anything already been agreed on cost...? And who's this quote for?" --
// the cost was answered, the name was not, and nothing asked again. So: ONE more
// turn, for the name alone, and only when the compact ask already went out and
// the name still is not there.
export const buildNameOnlyInstruction = () =>
  `They didn't give the customer's name. Ask just for that, in one short ` +
  `sentence -- "${CUSTOMER_NAME_QUESTION}" -- and nothing else. A quote can't be sent ` +
  `without it, so it's worth the one question. If they still don't give it, ` +
  `accept that and stop; don't ask a third time and don't ask anything new.`;

// ---------------------------------------------------------------------------
// The machine
// ---------------------------------------------------------------------------

type Ctx = {
  s: MachineState;
  env: MachineEnv;
  cmds: MachineCommand[];
  skipUiTail: boolean;
};

const wrapReasonNow = (c: Ctx): WrapReason =>
  resolveWrapReason({
    manual: false,
    userSignaledDone: c.s.userDone,
    questionsAsked: c.s.questionsAsked,
    elapsedMs: c.s.sessionStartedAt ? c.env.now - c.s.sessionStartedAt : 0,
  });

// Fires a response.create, optionally overriding just this one response's
// instructions. Returns whether the request WILL be delivered, not whether it
// has been spoken: "queued behind a response that is still running" counts, and
// so does a request coalesced into one already queued.
const sendResponse = (
  c: Ctx,
  instructions?: string,
  tags: {
    detour?: boolean;
    asksName?: boolean;
    extract?: boolean;
    toolChoice?: "required" | "none";
  } = {},
): boolean => {
  if (!c.env.channelOpen) return false;
  const queue = c.s.responseQueue;
  if (instructions) {
    // An instructed request supersedes a bare "carry on": the bare one would
    // only produce a second, unscripted turn ahead of it.
    c.s.responseQueue = queue.filter((request) => request.instructions);
    c.s.responseQueue.push({ instructions, ...tags });
  } else if (queue.length === 0) {
    queue.push({});
  }
  // else: a bare request behind anything already queued is redundant -- every
  // tool ack in one turn would otherwise queue its own back-to-back response.
  //
  // Drained at the END of the step, so everything requested in this step is in
  // the queue before the first one is chosen (the update_sow path sends a bare
  // "carry on" and then, on the fifth tool call, an instructed question).
  c.s.pumpRequested = true;
  return true;
};

// Sends the head of the queue if no response is running, and nothing otherwise.
// The ONLY place a response.create is emitted, and it emits at most one: the
// next goes out on the next response.done.
const pump = (c: Ctx) => {
  if (!c.env.channelOpen) return;
  if (c.s.responseActive) return;
  if (c.s.toolCallsPending > 0) return;
  // v2 turns the server's auto-response off, so the only way a second create can
  // collide is the machine sending it before the first has been confirmed. The
  // event-ordering search (tests/properties) found it: the contractor speaks over
  // the opening, and the extraction create went out beside the opening's. Wait for
  // response.created, but not for ever: a create that was lost must not stall the
  // call, so after UNCONFIRMED_GRACE_MS the queue is allowed through again.
  if (
    c.s.variant === "v2" &&
    c.s.unconfirmedRequest &&
    c.env.now - c.s.unconfirmedAt < UNCONFIRMED_GRACE_MS
  ) {
    return;
  }
  const next = c.s.responseQueue.shift();
  if (!next) return;
  // Recorded when the request is SENT, which with the queue is not when it was
  // asked for. A name ask that is still waiting behind a running response has
  // not been put to anybody.
  if (next.detour) c.s.detourAskTransmitted = true;
  if (next.asksName) {
    c.s.nameAskAttempts += 1;
    c.s.nameAskInFlight = true;
  }
  if (next.extract) c.s.extractionInFlight = true;
  c.s.unconfirmedRequest = next;
  c.s.unconfirmedAt = c.env.now;
  c.cmds.push({
    type: "send_response_create",
    ...(next.instructions ? { instructions: next.instructions } : {}),
    ...(next.toolChoice ? { toolChoice: next.toolChoice } : {}),
  });
};

const armWrapDetourTimeout = (c: Ctx) => {
  c.cmds.push({ type: "start_timer", id: "detour", ms: WRAP_DETOUR_TIMEOUT_MS });
};

const finishConversation = (c: Ctx, reason: WrapReason) => {
  if (c.s.ended) return;
  c.s.ended = true;
  // What this call ended WITHOUT, derived from the final SoW state at the one
  // point every ending funnels through. It used to be accumulated by whichever
  // branch remembered, and computed from the set FILTERED by what had been
  // asked, so a slot that was asked and never answered vanished from the flag as
  // well as from the detour -- three of seven instrumented calls reported a clean
  // wrap while missing crew and materials. Asked-once governs whether we ASK
  // again; it has no business deciding whether we KNOW. Declines are already
  // filtered out upstream, so a contractor who refused a slot does not trip this.
  const finalSow = c.s.sow ?? EMPTY_SOW_STATE;
  c.s.wrapIncompleteSlots = getUnansweredRequiredChecklistQuestions(finalSow);
  c.s.wrapReason = reason;
  c.cmds.push({
    type: "finish",
    summary: {
      reason,
      sow: c.s.sow,
      questionsAsked: c.s.questionsAsked,
      responsesTotal: c.s.responsesTotal,
      requiredSlotsAsked: [...c.s.askedRequiredSlots],
      unaskedRequired: [...c.s.wrapIncompleteSlots],
      customerNameAsked: c.s.customerNameAsked,
    },
  });
};

// Ends a wrap-up detour: whatever the contractor gave to the compact ask has
// been saved; draft now. Idempotent -- the update_sow answer and the turn-bound
// backstop both call it, whichever fires first.
const concludeWrapDetour = (c: Ctx) => {
  if (!c.s.wrapDetourActive) return;
  c.s.wrapDetourActive = false;
  c.cmds.push({ type: "cancel_timer", id: "detour" });
  const reason = c.s.pendingWrapReason ?? wrapReasonNow(c);
  c.s.pendingWrapReason = null;
  finishConversation(c, reason);
};

// Sends the name-only follow-up, once, and reports whether it went out. Returns
// false -- so the caller concludes as before -- when the name is not outstanding,
// was never part of this detour, has already been chased, or the channel has gone.
const askForTheNameOnce = (c: Ctx): boolean => {
  // Only a RETRY: something must already have gone out asking for it, and the
  // call must not have used up its asks. The first ask is never this function's.
  if (c.s.nameAskAttempts < 1 || c.s.nameAskAttempts >= MAX_NAME_ASKS) return false;
  const current = c.s.sow ?? EMPTY_SOW_STATE;
  if (!getMissingCustomerDetails(current).includes("customer_name")) return false;
  if (!c.env.channelOpen) return false;
  if (!sendResponse(c, buildNameOnlyInstruction(), { detour: true, asksName: true })) return false;
  // A fresh sub-ask: it has to be spoken and answered before the detour may
  // close, exactly as the first one did.
  c.s.detourAskTransmitted = false;
  c.s.detourAskSpoken = false;
  c.s.detourAnswerHeard = false;
  // The turn counter is wound back by exactly ONE, not reset: the contractor gets
  // a single go at the name and the wrap closes on it. MAX_NAME_ASKS is what
  // stops this ever running twice.
  c.s.wrapDetourTurns = WRAP_DETOUR_MAX_TURNS - 1;
  armWrapDetourTimeout(c);
  return true;
};

// Every way of ending the call -- the model's wrap_up/finish_job, the
// contractor's "Finish & price it up", or a hard cap -- funnels through here.
// None may end while any REQUIRED slot is still unanswered and unasked. If any
// remain, we detour to ask them ALL in one compact turn, hard-bounded to
// WRAP_DETOUR_MAX_TURNS, then conclude with the reason the wrap started with.
const concludeOrAskRequired = (c: Ctx, reason: WrapReason) => {
  if (c.s.ended) return;
  // Already mid-detour (a cap tripped, or Done was tapped again, while the
  // compact ask is out). An automatic re-trigger must not stack a second ask. But
  // a manual press is the contractor forcing the issue: draft now.
  if (c.s.wrapDetourActive) {
    if (reason === "manual") concludeWrapDetour(c);
    return;
  }
  const current = c.s.sow ?? EMPTY_SOW_STATE;
  // Only detour for required slots we haven't already put to the contractor this
  // call. A slot asked once but never landed a concrete value ("just work it
  // out") must NOT hold up the wrap -- an un-landed answer flows to the
  // assumptions layer. That answers "do we ask again?", not "did this call end
  // complete?" -- see finishConversation.
  const toAsk = getUnansweredRequiredChecklistQuestions(current).filter(
    (id) => !c.s.askedRequiredSlots.includes(id),
  );
  // The name is asked by the same detour rather than left to the model's
  // discretion. It is bounded by MAX_NAME_ASKS, which counts the early follow-up
  // ask too, so a contractor who was already asked is asked at most once more.
  const askCustomerName =
    getMissingCustomerDetails(current).includes("customer_name") &&
    c.s.nameAskAttempts < MAX_NAME_ASKS;
  if ((toAsk.length === 0 && !askCustomerName) || !c.env.channelOpen) {
    // Nothing left to put to them, or the data channel is already gone so the
    // compact ask cannot be sent. Either way there is no detour to run; whether
    // the call ended complete is decided in finishConversation.
    finishConversation(c, reason);
    return;
  }
  // DON'T TALK OVER THE QUESTION WE JUST ASKED. Reported 22 Sep: Motko asked
  // "...Anything else you'd like to add?" and, with nothing between, the compact
  // ask started over the top while the contractor was answering the first. This
  // is the third appearance of one shape (#714, the 12 Sep turn bound): the wrap
  // speaking over an outstanding question. So the wrap is held, once, until they
  // have had their turn. A manual press is exempt.
  if (c.s.assistantAsked && c.s.deferredWrap === null && reason !== "manual") {
    c.s.deferredWrap = reason;
    c.cmds.push({ type: "cancel_timer", id: "defer" });
    c.cmds.push({ type: "start_timer", id: "defer", ms: WRAP_DEFER_TIMEOUT_MS });
    return;
  }
  c.cmds.push({ type: "cancel_timer", id: "defer" });

  c.s.pendingWrapReason = reason;
  c.s.wrapDetourActive = true;
  c.s.wrapDetourTurns = 0;
  c.s.detourAskTransmitted = false;
  c.s.detourAskSpoken = false;
  c.s.detourAnswerHeard = false;
  armWrapDetourTimeout(c);
  c.s.phase = "followup";
  c.cmds.push({ type: "set_phase", phase: "followup" });
  const asked = sendResponse(c, buildCombinedWrapInstruction(toAsk, askCustomerName), {
    detour: true,
    asksName: askCustomerName,
  });
  if (!asked) {
    // The channel closed between the check above and the send. Nothing was put
    // to the contractor, so nothing is marked asked.
    concludeWrapDetour(c);
    return;
  }
  // Marked asked AFTER the send, not before it.
  for (const id of toAsk) {
    if (!c.s.askedRequiredSlots.includes(id)) c.s.askedRequiredSlots.push(id);
  }
  // customer_name_asked is not set here: with the queue, "a request was handed
  // over" is not "anybody heard it". It is set when a spoken response follows.
};

// Pops and asks the next unanswered checklist question over the same live call,
// or finishes the conversation once the queue is empty.
const askNextQuestion = (c: Ctx) => {
  const nextId = c.s.followupQueue.shift();
  if (!nextId || !c.env.channelOpen) {
    // A wrap that detoured to ask outstanding required slots concludes with the
    // reason it started with; an ordinary drained queue resolves it fresh.
    const reason = c.s.pendingWrapReason ?? wrapReasonNow(c);
    c.s.pendingWrapReason = null;
    // Through concludeOrAskRequired, never straight to finishConversation. A
    // drained queue means every CHECKLIST slot landed -- it says nothing about the
    // customer's name, which is not a checklist slot (reported 13 Sep).
    concludeOrAskRequired(c, reason);
    return;
  }
  c.s.questionAttempts = 0;
  c.s.activeQuestion = nextId;
  c.cmds.push({ type: "set_active_question", id: nextId });
  if (
    nextId !== "customer_name" &&
    REQUIRED_CHECKLIST_QUESTIONS.includes(nextId) &&
    !c.s.askedRequiredSlots.includes(nextId)
  ) {
    c.s.askedRequiredSlots.push(nextId);
  }
  sendResponse(c, buildQuestionInstructions(nextId), { asksName: nextId === "customer_name" });
};

// Called once the initial free-form description phase ends (the model called
// finish_job, or the tool-turn bound was reached). Only asks whatever the
// checklist wasn't already covered -- if everything was covered it still goes
// through the required-slot gate, which is where the name is asked.
const maybeStartFollowups = (c: Ctx) => {
  const current = c.s.sow ?? EMPTY_SOW_STATE;
  // THE NAME FIRST, WHILE THE CONTRACTOR IS STILL IN THE FLOW. It used to be
  // asked only at the very end, inside the wrap-up detour, which is the one place
  // a cap, a collision or an early update_sow can cut it off -- and the one
  // question a quote cannot be sent without. If it does not land the wrap still
  // carries it, up to MAX_NAME_ASKS in all.
  const nameFirst: FollowupId[] =
    getMissingCustomerDetails(current).includes("customer_name") &&
    c.s.nameAskAttempts < MAX_NAME_ASKS
      ? ["customer_name"]
      : [];
  const queue: FollowupId[] = [...nameFirst, ...getUnansweredChecklistQuestions(current)];
  if (queue.length === 0) {
    // A complete checklist is not a complete call: a contractor who covered every
    // slot while describing the job must still get the name question.
    concludeOrAskRequired(c, wrapReasonNow(c));
    return;
  }
  c.s.followupQueue = queue;
  c.s.phase = "followup";
  c.cmds.push({ type: "set_phase", phase: "followup" });
  askNextQuestion(c);
};

// The tail of an update_sow tool call: what the call does next now that the
// delta is saved and the ack has gone.
const afterUpdateSow = (c: Ctx, updated: SowState | null) => {
  // The contractor answered the compact wrap-up ask (whatever landed is saved) --
  // draft now, no per-slot loop. BUT ONLY IF IT IS ITS ANSWER. An update_sow is
  // just as often the tool call for the PREVIOUS answer: the detour starts in the
  // same breath as the reply that released it, and the model's save for that reply
  // lands a moment later. That is how session 776fcf56 drafted 1.7 seconds after
  // its last contractor turn and never asked the name.
  //
  // Not the answer: the ack has gone, and nothing more is sent -- the detour's own
  // request is already queued or in flight.
  if (c.s.wrapDetourActive) {
    if (c.s.detourAnswerHeard) {
      // The name is the one slot that blocks the send, so a missing one is chased
      // before the detour closes, not just on the turn bound.
      if (askForTheNameOnce(c)) return;
      concludeWrapDetour(c);
    }
    return;
  }

  if (c.s.phase === "followup" && c.s.activeQuestion) {
    const stillUnanswered = updated
      ? c.s.activeQuestion === "customer_name"
        ? getMissingCustomerDetails(updated).includes("customer_name")
        : getUnansweredChecklistQuestions(updated).includes(c.s.activeQuestion)
      : true;
    if (!stillUnanswered) {
      askNextQuestion(c);
    } else {
      c.s.questionAttempts += 1;
      if (c.s.questionAttempts >= MAX_QUESTION_ATTEMPTS) {
        // Didn't land after a retry -- move on rather than get stuck.
        askNextQuestion(c);
      } else {
        sendResponse(c, buildQuestionInstructions(c.s.activeQuestion), {
          asksName: c.s.activeQuestion === "customer_name",
        });
      }
    }
    return;
  }

  sendResponse(c);

  if (c.s.phase === "description" && c.s.toolTurns >= MAX_TOOL_TURNS) {
    maybeStartFollowups(c);
  }
};

// A tool call is "pending" from the moment its arguments arrive until its handler
// has finished, which is after the function_call_output ack went out. WHY THE
// QUEUE HAS TO KNOW: response.done releases a queued request at once, but the ack
// for the tool call that response contained is only sent after the delta is saved,
// a network write. Without this, a request queued during the response goes out in
// that gap -- a new response made against a function call with no output yet.
const toolCallFinished = (c: Ctx) => {
  // Clamped: a call ending resets the count, and a handler that finishes
  // afterwards must not drive it negative and undercount the next.
  c.s.toolCallsPending = Math.max(0, c.s.toolCallsPending - 1);
  c.s.pumpRequested = true;
};

const handleToolCall = (c: Ctx, input: Extract<MachineInput, { type: "tool_call" }>) => {
  if (c.s.variant === "v2") return handleToolCallV2(c, input);
  const { name, callId, args } = input;
  c.s.toolCallsPending += 1;

  if (input.skip) {
    toolCallFinished(c);
    return;
  }

  if (name === "update_sow") {
    c.s.toolTurns += 1;
    let parsedArgs: unknown = {};
    try {
      parsedArgs = args ? JSON.parse(args) : {};
    } catch {
      // Malformed args -- ack with nothing captured rather than dropping the
      // conversation.
    }
    // Finished by `delta_persisted`: the ack and everything after it wait for
    // the save, exactly as before.
    c.cmds.push({ type: "persist_delta", callId, current: c.s.sow, delta: parsedArgs });
    return;
  }

  if (name === "finish_job") {
    c.cmds.push({ type: "send_tool_ack", callId, output: { ok: true } });
    if (c.s.phase === "description") {
      maybeStartFollowups(c);
    } else {
      concludeOrAskRequired(c, wrapReasonNow(c));
    }
    toolCallFinished(c);
    return;
  }

  // The model asked the contractor their own name (only when it wasn't already
  // known) and is reporting it back.
  if (name === "record_first_name") {
    let firstName = "";
    try {
      const parsed = args ? (JSON.parse(args) as { first_name?: unknown }) : {};
      if (typeof parsed.first_name === "string") firstName = parsed.first_name.trim();
    } catch {
      // Malformed args -- ack and move on rather than dropping the call.
    }
    c.cmds.push({ type: "send_tool_ack", callId, output: { ok: true } });
    if (firstName) c.cmds.push({ type: "record_first_name", firstName });
    sendResponse(c);
    toolCallFinished(c);
    return;
  }

  // The contractor named someone helping on the job who isn't on their team, and
  // gave their role and day rate (Task D).
  if (name === "record_person") {
    let personName = "";
    let role: string | undefined;
    let dayRate: number | null = null;
    try {
      const parsed = args
        ? (JSON.parse(args) as { name?: unknown; role?: unknown; day_rate?: unknown })
        : {};
      if (typeof parsed.name === "string") personName = parsed.name.trim();
      if (typeof parsed.role === "string" && parsed.role.trim()) role = parsed.role.trim();
      if (typeof parsed.day_rate === "number" && Number.isFinite(parsed.day_rate)) {
        dayRate = parsed.day_rate;
      }
    } catch {
      // Malformed args -- ack and move on rather than dropping the call.
    }
    c.cmds.push({ type: "send_tool_ack", callId, output: { ok: true } });
    if (personName && dayRate != null && dayRate >= 0) {
      c.cmds.push({
        type: "record_person",
        person: { name: personName, ...(role ? { role } : {}), day_rate: dayRate },
      });
    }
    sendResponse(c);
    toolCallFinished(c);
    return;
  }

  // The model's clean-conclusion tool: it decided there's nothing left worth
  // asking, or the contractor said they're done. Ends the call -- but first
  // ensures the required slots were asked.
  if (name === "wrap_up") {
    c.cmds.push({ type: "send_tool_ack", callId, output: { ok: true } });
    concludeOrAskRequired(c, wrapReasonNow(c));
  }
  toolCallFinished(c);
};

const handleResponseDone = (c: Ctx, event: unknown) => {
  if (c.s.variant === "v2") return handleResponseDoneV2(c, event);
  // Each SPOKEN assistant turn counts toward the hard question cap. SPOKEN, NOT
  // EVERY response.done: the Realtime API emits one for every response, including
  // the silent update_sow tool-call ones, and each contractor answer produces both.
  // Counting them all made each answer cost two of the twelve (VOICE-1). The raw
  // count is kept beside it so the two can be compared on the same call.
  c.s.responsesTotal += 1;
  if (isSpokenResponse(event)) {
    c.s.questionsAsked += 1;
    // Spoken is what makes an ask an ask. A name request that went out and was
    // then followed by speech has been heard; one that produced only a tool call,
    // or was rejected, has not.
    if (c.s.nameAskInFlight) {
      c.s.nameAskInFlight = false;
      c.s.customerNameAsked = true;
    }
    if (c.s.wrapDetourActive && c.s.detourAskTransmitted) {
      c.s.detourAskSpoken = true;
    }
  }
  // Whatever was running has finished: the next queued request, if any, may go.
  // Cleared HERE so a cap that ends the call below sees a clean slate, and pumped
  // AFTER the cap logic so it never speaks into a call that logic just ended.
  c.s.responseActive = false;
  if (c.s.wrapDetourActive && !c.s.ended) {
    // The channel is alive, so push the inactivity backstop out rather than firing
    // it mid-conversation. IT DOES NOT COUNT A TURN: response.done fires for the
    // ASSISTANT'S OWN speech, including the very turn that delivers the detour
    // question, so counting it spent the contractor's goes before they spoke
    // (reported 12 Sep). The bound is counted on the contractor's turns.
    armWrapDetourTimeout(c);
  } else if (!c.s.ended) {
    const elapsed = c.s.sessionStartedAt ? c.env.now - c.s.sessionStartedAt : 0;
    // Route caps through the same required-slot safety net as a manual wrap: if a
    // must-ask slot is still open, one compact detour asks it before drafting
    // (itself turn-bounded); otherwise it drafts immediately.
    if (c.s.questionsAsked >= MAX_ASSISTANT_QUESTIONS) {
      concludeOrAskRequired(c, "cap_questions");
      c.skipUiTail = true;
      return;
    }
    if (elapsed >= MAX_SESSION_MS) {
      concludeOrAskRequired(c, "cap_time");
      c.skipUiTail = true;
      return;
    }
  }
  if (!c.s.ended) c.s.pumpRequested = true;
};

const handleTranscript = (
  c: Ctx,
  input: Extract<MachineInput, { type: "transcript" }>,
) => {
  const { speaker, text } = input;
  if (c.s.variant === "v2") return handleTranscriptV2(c, input);
  // Is a question of ours hanging in the air? Set from Motko's own words, cleared
  // the moment the contractor speaks -- and a wrap held behind one is released
  // here, which is the whole point of holding it.
  if (speaker === "assistant") {
    c.s.assistantAsked = /\?\s*$/.test(text.trim());
  } else {
    c.s.assistantAsked = false;
    const held = c.s.deferredWrap;
    if (held !== null && !c.s.ended) {
      c.s.deferredWrap = null;
      c.cmds.push({ type: "cancel_timer", id: "defer" });
      concludeOrAskRequired(c, held);
    }
  }
  // Latch a spoken "that's it / that's everything" so the wrap reason logs as
  // 'user' even if the model, rather than the heuristic, is what ultimately calls
  // wrap_up. Only the contractor's own words count, never the assistant's read-back.
  if (speaker === "contractor" && userSignaledCompletion(text)) {
    c.s.userDone = true;
  }
  // The wrap detour's turn bound, counted on the CONTRACTOR'S turns -- "they had
  // two goes at the compact ask". Only turns taken AFTER the ask was heard are
  // the contractor's "goes at it". The turn that released a held wrap, or any
  // reply to what was asked before the detour began, is not one.
  if (speaker === "contractor" && c.s.wrapDetourActive && !c.s.ended) {
    if (c.s.detourAskSpoken) {
      c.s.detourAnswerHeard = true;
      c.s.wrapDetourTurns += 1;
      armWrapDetourTimeout(c);
      if (c.s.wrapDetourTurns >= WRAP_DETOUR_MAX_TURNS) {
        // Before the detour closes: the name, if it was asked for and still isn't
        // there. Only on the TURN bound -- the timeout path means the contractor
        // went quiet, and there is nobody to ask.
        if (askForTheNameOnce(c)) return;
        concludeWrapDetour(c);
      }
    }
  }
};

const handleError = (c: Ctx, input: Extract<MachineInput, { type: "error" }>) => {
  // A response.create that lost a collision with a response the server had
  // already started (its auto-response, whose response.created had not reached us
  // yet) is PUT BACK, once, to go out after that response ends. Left alone it is
  // silently lost, and if it was the wrap-up ask or the name, so is the question.
  // Only this one code: any other error is logged and left alone.
  if (input.code === "conversation_already_has_active_response") {
    c.s.responseActive = true;
    const rejected = c.s.unconfirmedRequest;
    c.s.unconfirmedRequest = null;
    if (rejected && !rejected.retried) {
      // Undo what sending it recorded: it was not put to anybody.
      if (rejected.detour) c.s.detourAskTransmitted = false;
      if (rejected.asksName) {
        c.s.nameAskAttempts = Math.max(0, c.s.nameAskAttempts - 1);
        c.s.nameAskInFlight = false;
      }
      c.s.responseQueue.unshift({ ...rejected, retried: true });
    }
  }
  const report = c.s.realtimeErrorsReported < MAX_REALTIME_ERROR_EVENTS;
  if (report) c.s.realtimeErrorsReported += 1;
  c.cmds.push({
    type: "realtime_error",
    code: input.code,
    message: input.message,
    phase: c.s.phase,
    wrapDetourActive: c.s.wrapDetourActive,
    report,
  });
};

// ---------------------------------------------------------------------------
// v2: the controller owns the conversation (VOICE-5), and saves never hold speech
// (VOICE-7). The server does not auto-respond (create_response: false), so each
// contractor turn gets exactly this: an EXTRACTION response (record what they said,
// say nothing), then ONE spoken response carrying the next ask from the policy.
// ---------------------------------------------------------------------------

export const V2_EXTRACT_INSTRUCTION =
  "The contractor has just spoken. Record anything they told you with update_sow: " +
  "values they gave, corrections (a later statement replaces an earlier one), and any " +
  "slot they declined (declined_slots). An acknowledgement or filler (\"yeah\", \"ok\", " +
  "\"cheers\") is not an answer, so record nothing for it. Never invent a price. " +
  "If there is nothing to record, do nothing. Do not speak in this turn.";

export const buildV2AskInstructions = (ask: Ask): string =>
  `Ask the contractor this, in your own natural voice, in one short turn, then stop and wait: ` +
  `"${ask.text}" ` +
  (ask.optional
    ? "It is optional: if they skip or decline any part of it, accept that and say nothing more about it. "
    : "") +
  `Ask only this, nothing else. Do not summarise and do not call a tool in this turn.`;

export const V2_READ_BACK_INSTRUCTION =
  "Read the job back to the contractor in two or three short sentences: what the work is, " +
  "how it is priced, who is on it, who supplies the materials, and the dates if they gave " +
  "them. Use only what they told you and never add a price they did not give. Then ask once " +
  "whether anything needs changing. Do not call a tool in this turn.";

// The checklist slots each ask covers, for the slot-coverage telemetry.
const V2_SLOTS_BY_GROUP: Partial<Record<Ask["group"], ChecklistQuestionId[]>> = {
  pricing: ["duration"],
  crew: ["crew"],
  materials: ["materials_supply", "material_prices"],
  dates: ["working_dates"],
  extras: ["agreed_costs"],
};

const decideAskV2 = (c: Ctx) => {
  const s = c.s;
  s.awaitingAsk = false;
  if (s.ended) return;
  const elapsed = s.sessionStartedAt ? c.env.now - s.sessionStartedAt : 0;
  if (elapsed >= MAX_SESSION_MS) return finishConversation(c, "cap_time");
  if (s.questionsAsked >= V2_MAX_ASSISTANT_QUESTIONS) return finishConversation(c, "cap_questions");

  const ask = nextAsk(s.sow, s.askHistory);
  if (ask) {
    s.askHistory.attempts[ask.group] = ask.attempt;
    s.currentAsk = ask;
    for (const id of V2_SLOTS_BY_GROUP[ask.group] ?? []) {
      if (!s.askedRequiredSlots.includes(id)) s.askedRequiredSlots.push(id);
    }
    c.cmds.push({ type: "set_ask", ask });
    const asksName = ask.group === "customer_name";
    if (asksName) s.nameAskAttempts += 1;
    sendResponse(c, buildV2AskInstructions(ask), { asksName, toolChoice: "none" });
    return;
  }
  s.currentAsk = null;
  c.cmds.push({ type: "set_ask", ask: null });
  // Nothing left to ask. One combined read-back, then the contractor's last word,
  // then the draft. A contractor who said "that's it" skips the read-back.
  if (!s.readBackDone && !s.userDone) {
    s.readBackDone = true;
    sendResponse(c, V2_READ_BACK_INSTRUCTION, { toolChoice: "none" });
    return;
  }
  finishConversation(c, wrapReasonNow(c));
};

const handleTranscriptV2 = (c: Ctx, input: Extract<MachineInput, { type: "transcript" }>) => {
  const { speaker, text } = input;
  if (speaker === "assistant") {
    c.s.assistantAsked = /\?\s*$/.test(text.trim());
    return;
  }
  c.s.assistantAsked = false;
  if (userSignaledCompletion(text)) c.s.userDone = true;
  if (c.s.ended) return;
  c.s.awaitingAsk = true;
  sendResponse(c, V2_EXTRACT_INSTRUCTION, { extract: true, toolChoice: "required" });
};

const handleToolCallV2 = (c: Ctx, input: Extract<MachineInput, { type: "tool_call" }>) => {
  const { name, callId, args } = input;
  c.s.toolCallsPending += 1;
  if (input.skip) return toolCallFinished(c);

  if (name === "update_sow") {
    c.s.toolTurns += 1;
    let parsed: unknown = {};
    try {
      parsed = args ? JSON.parse(args) : {};
    } catch {
      // Malformed args: ack with nothing captured rather than dropping the call.
    }
    // Merged HERE, not after the save: the next ask is decided from this SoW, and
    // the save (network) must never hold speech. The ack goes out at once.
    const before = c.s.sow;
    try {
      c.s.sow = mergeSowToolDelta(before, parsed);
      c.cmds.push({ type: "set_sow", sow: c.s.sow });
    } catch {
      // A delta that cannot merge changes nothing.
    }
    c.s.pendingPersists[callId] = { current: before, delta: parsed, attempt: 1 };
    c.cmds.push({ type: "send_tool_ack", callId, output: { ok: true } });
    c.cmds.push({ type: "persist_delta", callId, current: before, delta: parsed, attempt: 1 });
    return toolCallFinished(c);
  }

  c.cmds.push({ type: "send_tool_ack", callId, output: { ok: true } });
  if (name === "record_first_name") {
    try {
      const p = args ? (JSON.parse(args) as { first_name?: unknown }) : {};
      if (typeof p.first_name === "string" && p.first_name.trim()) {
        c.cmds.push({ type: "record_first_name", firstName: p.first_name.trim() });
      }
    } catch {
      // ack and move on
    }
  } else if (name === "record_person") {
    try {
      const p = args
        ? (JSON.parse(args) as { name?: unknown; role?: unknown; day_rate?: unknown })
        : {};
      if (typeof p.name === "string" && p.name.trim() && typeof p.day_rate === "number" && p.day_rate >= 0) {
        c.cmds.push({
          type: "record_person",
          person: {
            name: p.name.trim(),
            ...(typeof p.role === "string" && p.role.trim() ? { role: p.role.trim() } : {}),
            day_rate: p.day_rate,
          },
        });
      }
    } catch {
      // ack and move on
    }
  }
  // finish_job / wrap_up: acknowledged and ignored. In v2 the controller ends the call.
  toolCallFinished(c);
};

const handleDeltaPersistedV2 = (
  c: Ctx,
  input: Extract<MachineInput, { type: "delta_persisted" }>,
) => {
  const pending = c.s.pendingPersists[input.callId];
  if (!pending) return;
  if (input.sow) {
    delete c.s.pendingPersists[input.callId];
    return;
  }
  // A failed save is retried in the background and never ends the call. The local
  // SoW already holds the answer, and the draft reads it from there.
  if (pending.attempt < MAX_PERSIST_ATTEMPTS) {
    const attempt = pending.attempt + 1;
    c.s.pendingPersists[input.callId] = { ...pending, attempt };
    c.cmds.push({
      type: "persist_delta",
      callId: input.callId,
      current: pending.current,
      delta: pending.delta,
      attempt,
    });
  } else {
    delete c.s.pendingPersists[input.callId];
  }
};

const handleResponseDoneV2 = (c: Ctx, event: unknown) => {
  c.s.responsesTotal += 1;
  if (isSpokenResponse(event)) {
    c.s.questionsAsked += 1;
    if (!c.s.extractionInFlight && c.s.currentAsk?.group === "customer_name") {
      c.s.customerNameAsked = true;
    }
  }
  c.s.responseActive = false;
  const wasExtraction = c.s.extractionInFlight;
  c.s.extractionInFlight = false;
  if (!c.s.ended && wasExtraction && c.s.awaitingAsk) decideAskV2(c);
  if (!c.s.ended) c.s.pumpRequested = true;
};

/**
 * The whole conversation, one input at a time. Pure: the state in is never
 * mutated, and the same state, input and env always give the same result.
 */
export const step = (
  state: MachineState,
  input: MachineInput,
  env: MachineEnv,
): StepResult => {
  if (input.type === "reset") {
    return { state: initialMachineState(state.variant), commands: [], skipUiTail: false };
  }

  const s: MachineState = {
    ...state,
    askedRequiredSlots: [...state.askedRequiredSlots],
    followupQueue: [...state.followupQueue],
    askHistory: { attempts: { ...state.askHistory.attempts } },
    pendingPersists: { ...state.pendingPersists },
    responseQueue: state.responseQueue.map((request) => ({ ...request })),
    unconfirmedRequest: state.unconfirmedRequest ? { ...state.unconfirmedRequest } : null,
    pumpRequested: false,
  };
  const c: Ctx = { s, env, cmds: [], skipUiTail: false };

  switch (input.type) {
    case "session_started":
      s.variant = input.variant;
      break;

    case "channel_opened":
      // Start the hard cap from the moment the live call is actually up -- not
      // from connect/permission time. Motko speaks first: kick off the opening
      // assistant turn straight away rather than waiting for the contractor to
      // talk (semantic_vad otherwise sits silent until it hears speech). The
      // session instructions tell it how to open.
      s.sessionStartedAt = env.now;
      sendResponse(c);
      break;

    case "speech_started":
      // The contractor has begun speaking since the detour's ask was heard. Taken
      // from speech_started rather than only from the transcript, because the
      // transcript of a turn can arrive AFTER the model's response to it has
      // already begun: waiting for it would hold the detour open past the very
      // update_sow that answers it.
      if (s.wrapDetourActive && s.detourAskSpoken) s.detourAnswerHeard = true;
      break;

    case "error":
      handleError(c, input);
      break;

    case "response_created":
      // The server's own marker that a response is running -- ours or its
      // auto-response. From here until response.done, requests queue.
      s.responseActive = true;
      s.unconfirmedRequest = null;
      break;

    case "response_done":
      handleResponseDone(c, input.event);
      break;

    case "transcript":
      handleTranscript(c, input);
      break;

    case "tool_call":
      handleToolCall(c, input);
      break;

    case "delta_persisted":
      if (s.variant === "v2") {
        handleDeltaPersistedV2(c, input);
        break;
      }
      if (input.sow) {
        s.sow = input.sow;
        c.cmds.push({ type: "set_sow", sow: input.sow });
      }
      // A single failed save shouldn't kill the live conversation -- the model
      // will likely mention it again if it mattered.
      c.cmds.push({ type: "send_tool_ack", callId: input.callId, output: { ok: true } });
      afterUpdateSow(c, input.sow);
      toolCallFinished(c);
      break;

    case "timer":
      if (input.id === "detour") {
        // Timed out (Fix 4): the compact required-slot ask went out but the
        // contractor never engaged before the backstop fired. Any required slot
        // still open is genuinely uncaptured; finishConversation records which.
        if (s.wrapDetourActive && !s.ended) concludeWrapDetour(c);
      } else if (!s.ended) {
        // They said nothing at all. Release the held wrap rather than leaving it
        // hanging on a reply that is not coming.
        const held = s.deferredWrap;
        s.deferredWrap = null;
        s.assistantAsked = false;
        if (held !== null) concludeOrAskRequired(c, held);
      }
      break;

    case "finish_pressed":
      if (s.variant === "v2") {
        // A manual press is the contractor forcing the issue: draft now. What the
        // call ended without is recorded from the final SoW, never inferred.
        finishConversation(c, "manual");
        break;
      }
      // Through concludeOrAskRequired, not straight to teardown: if a must-ask
      // slot is still open, it detours to ask it. A manual press is exempt from
      // the hold and forces an active detour to conclude.
      concludeOrAskRequired(c, "manual");
      break;

    case "call_torn_down":
      // Nothing queued survives the call it was queued in.
      s.responseQueue = [];
      s.responseActive = false;
      s.toolCallsPending = 0;
      s.nameAskAttempts = 0;
      s.nameAskInFlight = false;
      s.detourAskTransmitted = false;
      s.detourAskSpoken = false;
      s.detourAnswerHeard = false;
      s.unconfirmedRequest = null;
      // A wrap held behind an unanswered question, on a call that is now over.
      s.deferredWrap = null;
      c.cmds.push({ type: "cancel_timer", id: "defer" }, { type: "cancel_timer", id: "detour" });
      break;
  }

  if (s.pumpRequested) pump(c);
  s.pumpRequested = false;

  return { state: s, commands: c.cmds, skipUiTail: c.skipUiTail };
};
