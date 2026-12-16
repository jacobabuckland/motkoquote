import { describe, expect, it } from "vitest";
import {
  buildNameOnlyInstruction,
  initialMachineState,
  MAX_ASSISTANT_QUESTIONS,
  MAX_NAME_ASKS,
  MAX_QUESTION_ATTEMPTS,
  MAX_REALTIME_ERROR_EVENTS,
  MAX_SESSION_MS,
  MAX_TOOL_TURNS,
  SILENCE_MS,
  silenceElapsed,
  step,
  WRAP_DEFER_TIMEOUT_MS,
  WRAP_DETOUR_MAX_TURNS,
  WRAP_DETOUR_TIMEOUT_MS,
} from "./intake-machine";
import { createFakeRealtime, spokenResponse } from "../../../tests/helpers/fake-realtime";
import {
  CUSTOMER_NAME_QUESTION,
  EMPTY_SOW_STATE,
  getUnansweredRequiredChecklistQuestions,
  mergeSowToolDelta,
  type SowState,
} from "@/lib/schemas/sow";

// Every REQUIRED checklist slot answered; the customer's name is NOT given.
const EVERYTHING_BUT_THE_NAME: SowState = mergeSowToolDelta(null, {
  job_type: "bathroom",
  rooms: [{ name: "Bathroom", work_items: ["Replace shower, sink and toilet"] }],
  materials_mentioned: ["shower unit"],
  pricing: { mode: "fixed", fixed_amount: 600 },
  labour_plan: { people_count: 1, crew_description: "just me", working_dates: "26th to 29th December" },
  materials_supply: { responsibility: "contractor", contractor_supplied: ["shower unit"] },
  agreed_costs: { nothing_agreed: true },
});

const WITH_THE_NAME: SowState = mergeSowToolDelta(EVERYTHING_BUT_THE_NAME, {
  customer_name: "Test Customer",
});

const lastInstruction = (call: ReturnType<typeof createFakeRealtime>) =>
  call.sent[call.sent.length - 1]?.instructions ?? "";

describe("the caps table", () => {
  it("holds every constant the system map lists", () => {
    expect(MAX_ASSISTANT_QUESTIONS).toBe(12);
    expect(MAX_SESSION_MS).toBe(6 * 60 * 1000);
    expect(MAX_TOOL_TURNS).toBe(5);
    expect(MAX_QUESTION_ATTEMPTS).toBe(2);
    expect(WRAP_DETOUR_MAX_TURNS).toBe(2);
    expect(WRAP_DETOUR_TIMEOUT_MS).toBe(15_000);
    expect(WRAP_DEFER_TIMEOUT_MS).toBe(7_000);
    expect(SILENCE_MS).toBe(2800);
    expect(MAX_NAME_ASKS).toBe(2);
    expect(MAX_REALTIME_ERROR_EVENTS).toBe(10);
  });

  it("the silence backstop needs speech first, then SILENCE_MS of quiet", () => {
    expect(silenceElapsed({ hasSpoken: false, lastSpeechAt: 0, now: 99_999 })).toBe(false);
    expect(silenceElapsed({ hasSpoken: true, lastSpeechAt: 1000, now: 1000 + SILENCE_MS - 1 })).toBe(false);
    expect(silenceElapsed({ hasSpoken: true, lastSpeechAt: 1000, now: 1000 + SILENCE_MS })).toBe(true);
  });
});

describe("step is pure", () => {
  it("never mutates the state it is given, and is repeatable", () => {
    const before = initialMachineState();
    const snapshot = JSON.stringify(before);
    const env = { now: 5, channelOpen: true };
    const a = step(before, { type: "channel_opened" }, env);
    const b = step(before, { type: "channel_opened" }, env);

    expect(JSON.stringify(before)).toBe(snapshot);
    expect(a.commands).toEqual(b.commands);
    expect(a.state).toEqual(b.state);
  });
});

describe("one owner of response.create", () => {
  it("the opener goes out once the channel opens", () => {
    const call = createFakeRealtime();
    call.connect();
    expect(call.sent).toEqual([{}]);
  });

  it("a request made while a response is running waits, and goes out exactly once after it", () => {
    const call = createFakeRealtime();
    call.connect();
    call.responseCreated(); // the opener is running
    call.toolCall("record_first_name", { first_name: "Test" });
    expect(call.sent).toHaveLength(1); // the bare "carry on" is held

    call.feed({ type: "response_done", event: spokenResponse() });
    expect(call.sent).toHaveLength(2);

    call.feed({ type: "response_done", event: spokenResponse() });
    expect(call.sent).toHaveLength(2); // nothing left to send
  });

  it("nothing is sent while a tool call has no output yet", () => {
    const call = createFakeRealtime();
    call.connect();
    call.motkoSays("Talk me through the job.");
    call.toolCall("update_sow", { job_type: "bathroom" });
    call.responseCreated();
    call.feed({ type: "response_done", event: spokenResponse() });
    const before = call.sent.length;

    call.settle(); // the save lands: ack first, THEN the response

    expect(call.acks).toHaveLength(1);
    expect(call.sent.length).toBe(before + 1);
    const ackAt = call.log.findIndex((c) => c.type === "send_tool_ack");
    const createAt = call.log.findIndex((c, i) => i > ackAt && c.type === "send_response_create");
    expect(ackAt).toBeGreaterThan(-1);
    expect(createAt).toBeGreaterThan(ackAt);
  });

  it("a bare request behind an instructed one is dropped, and an instructed one replaces a bare", () => {
    const call = createFakeRealtime({ sow: EVERYTHING_BUT_THE_NAME });
    call.connect();
    call.responseCreated(); // opener running
    call.toolCall("record_first_name", { first_name: "Test" }); // queues bare
    call.toolCall("finish_job"); // description phase -> follow-ups -> instructed question
    call.feed({ type: "response_done", event: spokenResponse() });

    expect(call.sent).toHaveLength(2);
    expect(lastInstruction(call)).toContain(CUSTOMER_NAME_QUESTION);
  });

  it("a collision error puts the rejected request back, once", () => {
    const call = createFakeRealtime({ sow: EVERYTHING_BUT_THE_NAME });
    call.connect();
    call.motkoSays("Talk me through the job.");
    call.toolCall("finish_job");
    const askedBefore = call.sent.length;
    expect(askedBefore).toBe(2);

    call.feed({ type: "error", code: "conversation_already_has_active_response", message: "x" });
    call.feed({ type: "response_done", event: spokenResponse() });
    expect(call.sent).toHaveLength(askedBefore + 1);
    expect(lastInstruction(call)).toContain(CUSTOMER_NAME_QUESTION);

    // rejected AGAIN: not looped
    call.feed({ type: "error", code: "conversation_already_has_active_response", message: "x" });
    call.feed({ type: "response_done", event: spokenResponse() });
    expect(call.sent).toHaveLength(askedBefore + 1);
  });

  it("every error is reported up to the cap, then only logged", () => {
    const call = createFakeRealtime();
    for (let i = 0; i < MAX_REALTIME_ERROR_EVENTS + 3; i += 1) {
      call.feed({ type: "error", code: "rate_limit", message: "slow down" });
    }
    expect(call.errors).toHaveLength(MAX_REALTIME_ERROR_EVENTS + 3);
    expect(call.errors.filter((e) => e.report)).toHaveLength(MAX_REALTIME_ERROR_EVENTS);
  });
});

describe("the question cap counts what Motko said", () => {
  it("six cycles of a silent tool response and a spoken one stay under the cap", () => {
    const call = createFakeRealtime({ sow: WITH_THE_NAME });
    call.connect();
    for (let i = 0; i < 6; i += 1) {
      call.silentResponse();
      call.motkoSays("Got it.");
    }
    expect(call.state.questionsAsked).toBe(6);
    expect(call.state.responsesTotal).toBe(12);
    expect(call.finishes).toHaveLength(0);
  });

  it("twelve spoken responses end the call on cap_questions", () => {
    const call = createFakeRealtime({ sow: WITH_THE_NAME });
    call.connect();
    for (let i = 0; i < MAX_ASSISTANT_QUESTIONS; i += 1) call.motkoSays("Anything else?");
    call.contractorSays("No.");
    expect(call.finishes.map((f) => f.reason)).toEqual(["cap_questions"]);
  });

  it("the cap path reports that the response.done tail must be skipped", () => {
    const call = createFakeRealtime({ sow: WITH_THE_NAME });
    call.connect();
    for (let i = 0; i < MAX_ASSISTANT_QUESTIONS; i += 1) call.motkoSays("Done.");
    expect(call.uiTailSkipped[call.uiTailSkipped.length - 1]).toBe(true);
    expect(call.uiTailSkipped.slice(0, -1).every((skipped) => skipped === false)).toBe(true);
  });

  it("the session cap ends the call on cap_time", () => {
    const call = createFakeRealtime({ sow: WITH_THE_NAME });
    call.connect();
    call.advance(MAX_SESSION_MS);
    call.motkoSays("Anything else?");
    call.contractorSays("No.");
    expect(call.finishes.map((f) => f.reason)).toEqual(["cap_time"]);
  });
});

describe("the follow-up phase", () => {
  it("asks the name first when the description phase ends", () => {
    const call = createFakeRealtime({ sow: EVERYTHING_BUT_THE_NAME });
    call.connect();
    call.motkoSays("Talk me through the job.");
    call.toolCall("finish_job");
    expect(lastInstruction(call)).toContain(CUSTOMER_NAME_QUESTION);
  });

  it("the fifth update_sow ends the description phase", () => {
    const call = createFakeRealtime({ sow: EMPTY_SOW_STATE });
    call.connect();
    call.motkoSays("Talk me through the job.");
    for (let i = 0; i < MAX_TOOL_TURNS; i += 1) {
      call.updateSow({ job_type: "bathroom" });
      call.motkoSays("Got it.");
    }
    expect(call.state.phase).toBe("followup");
  });

  it("re-asks a question that did not land once, then moves on", () => {
    const call = createFakeRealtime({ sow: EMPTY_SOW_STATE });
    call.connect();
    call.motkoSays("Talk me through the job.");
    call.toolCall("finish_job");
    expect(call.state.activeQuestion).toBe("customer_name");

    call.motkoSays("Who's the quote for?");
    call.contractorSays("Cheers");
    call.updateSow({ job_type: "bathroom" }); // did not land
    const reAsk = call.sent.length;
    expect(lastInstruction(call)).toContain(CUSTOMER_NAME_QUESTION);

    call.motkoSays("And the customer's name?");
    call.contractorSays("Cheers");
    call.updateSow({ job_type: "bathroom" }); // still did not land: moves on
    expect(call.sent.length).toBeGreaterThan(reAsk);
    expect(call.state.activeQuestion).not.toBe("customer_name");
  });
});

// ---------------------------------------------------------------------------
// The incidents the controller's comments record. Each is the sequence of events
// that went wrong, scripted, and asserted on what the machine now does.
// ---------------------------------------------------------------------------

describe("incident, 12 Sep: the wrap detour spoke over the name question", () => {
  // Motko asked for the customer's name, asked the wrap-up question over the top
  // of it, and drafted -- without the contractor getting a word in. The detour's
  // turn bound was being spent on Motko's own speech.
  it("Motko speaking does not spend the contractor's turns", () => {
    const call = createFakeRealtime({ sow: EVERYTHING_BUT_THE_NAME });
    call.connect();
    call.motkoSays("Talk me through the job.");
    call.toolCall("wrap_up");
    expect(lastInstruction(call)).toContain(CUSTOMER_NAME_QUESTION);

    call.motkoSays("Who's the quote for?"); // the detour's ask, spoken
    call.motkoSays("Sorry, what was the customer's name?"); // Motko speaks AGAIN
    call.motkoSays("Just so I can put it on the quote?"); // and again

    expect(call.finishes).toHaveLength(0);
    expect(call.state.wrapDetourActive).toBe(true);
  });

  it("closes only after the contractor has had their turns", () => {
    const call = createFakeRealtime({ sow: EVERYTHING_BUT_THE_NAME });
    call.connect();
    call.motkoSays("Talk me through the job.");
    call.toolCall("wrap_up");
    call.motkoSays("Who's the quote for?");

    call.contractorSays("Er, hang on.");
    expect(call.finishes).toHaveLength(0);
    call.contractorSays("It's, um…");
    // two goes taken and still no name: the single name-only chase, not a draft
    expect(call.state.nameAskAttempts).toBeGreaterThanOrEqual(1);
  });
});

describe("incident, 21 Sep: the name was lost from the compact ask", () => {
  // "Has anything already been agreed on cost...? And who's this quote for?" The
  // cost was answered, the name was not, and nothing asked again.
  const noCostNoName = mergeSowToolDelta(EVERYTHING_BUT_THE_NAME, {});
  const needsCost: SowState = { ...noCostNoName, agreed_costs: null };

  it("the compact ask carries the name beside the open slot", () => {
    const call = createFakeRealtime({ sow: needsCost });
    call.connect();
    call.motkoSays("Talk me through the job.");
    call.toolCall("wrap_up");
    expect(lastInstruction(call)).toContain(CUSTOMER_NAME_QUESTION);
    expect(getUnansweredRequiredChecklistQuestions(needsCost)).toContain("agreed_costs");
  });

  it("answering only the cost earns ONE name-only follow-up, never a third ask", () => {
    const call = createFakeRealtime({ sow: needsCost });
    call.connect();
    call.motkoSays("Talk me through the job.");
    call.toolCall("wrap_up");
    call.motkoSays("Agreed anything on cost? And who's this quote for?");

    call.contractorSays("Nothing agreed yet.");
    call.updateSow({ agreed_costs: { nothing_agreed: true } }); // the name did not land

    expect(lastInstruction(call)).toBe(buildNameOnlyInstruction());
    expect(call.finishes).toHaveLength(0);

    call.motkoSays("Sorry, and the customer's name?");
    call.contractorSays("Still not sure.");
    call.updateSow({ job_type: "bathroom" });

    const nameAsks = call.sent.filter((r) => r.instructions?.includes(CUSTOMER_NAME_QUESTION)).length;
    expect(nameAsks).toBeLessThanOrEqual(MAX_NAME_ASKS);
    expect(call.finishes).toHaveLength(1);
  });
});

describe("incident, 22 Sep: the wrap talked over an unanswered question", () => {
  const needsName = EVERYTHING_BUT_THE_NAME;

  it("a wrap that arrives while Motko's question is hanging is held", () => {
    const call = createFakeRealtime({ sow: needsName });
    call.connect();
    call.motkoSays("Anything else you'd like to add?");
    call.toolCall("wrap_up");

    expect(call.state.deferredWrap).not.toBeNull();
    expect(call.sent.filter((r) => r.instructions?.includes(CUSTOMER_NAME_QUESTION))).toHaveLength(0);
  });

  it("the contractor's reply releases it", () => {
    const call = createFakeRealtime({ sow: needsName });
    call.connect();
    call.motkoSays("Anything else you'd like to add?");
    call.toolCall("wrap_up");
    call.contractorSays("No, that's it.");

    expect(call.state.deferredWrap).toBeNull();
    expect(lastInstruction(call)).toContain(CUSTOMER_NAME_QUESTION);
  });

  it("silence releases it after WRAP_DEFER_TIMEOUT_MS, not before", () => {
    const call = createFakeRealtime({ sow: needsName });
    call.connect();
    call.motkoSays("Anything else you'd like to add?");
    call.toolCall("wrap_up");

    call.advance(WRAP_DEFER_TIMEOUT_MS - 1);
    expect(call.state.deferredWrap).not.toBeNull();
    call.advance(1);
    expect(call.state.deferredWrap).toBeNull();
    expect(lastInstruction(call)).toContain(CUSTOMER_NAME_QUESTION);
  });

  it("a manual press is never held", () => {
    const call = createFakeRealtime({ sow: needsName });
    call.connect();
    call.motkoSays("Anything else you'd like to add?");
    call.feed({ type: "finish_pressed" });

    expect(call.state.deferredWrap).toBeNull();
    expect(lastInstruction(call)).toContain(CUSTOMER_NAME_QUESTION);
  });
});

describe("incident, session 776fcf56 (15 Dec): drafted 1.7 s after the last turn, name never asked", () => {
  // The deposit question was outstanding, so the wrap was held. The contractor's
  // reply released it, the detour began -- and the model's update_sow for the
  // DEPOSIT answer landed a moment later and was read as the answer to the detour.
  const run = () => {
    const call = createFakeRealtime({ sow: EVERYTHING_BUT_THE_NAME });
    call.connect();
    call.motkoSays("Talk me through the job.");
    call.motkoSays("Do you want to put a deposit in?"); // hanging question
    call.toolCall("wrap_up"); // wrap arrives: held
    call.contractorSays("Yeah, 20% deposit."); // releases the wrap: detour ask queued
    return call;
  };

  it("the update_sow for the previous answer does not end the detour", () => {
    const call = run();
    call.updateSow({ agreed_costs: { deposit_pct: 20 } }); // lands BEFORE the detour was spoken

    expect(call.finishes).toHaveLength(0);
    expect(call.state.wrapDetourActive).toBe(true);
  });

  it("the name is spoken before the call finishes, and is then reported as asked", () => {
    const call = run();
    call.updateSow({ agreed_costs: { deposit_pct: 20 } });
    expect(call.state.customerNameAsked).toBe(false);

    call.motkoSays("Last thing: who's the quote for?"); // the detour's ask, spoken
    expect(call.state.customerNameAsked).toBe(true);
    expect(call.finishes).toHaveLength(0);

    call.contractorSays("It's Test Customer.");
    call.updateSow({ customer_name: "Test Customer" });

    expect(call.finishes).toHaveLength(1);
    expect(call.finishes[0]?.customerNameAsked).toBe(true);
    expect(call.finishes[0]?.sow?.customer_name).toBe("Test Customer");
  });

  it("a request that was never spoken does not count as asked", () => {
    const call = createFakeRealtime({ sow: EVERYTHING_BUT_THE_NAME });
    call.connect();
    call.motkoSays("Talk me through the job.");
    call.toolCall("wrap_up");
    call.silentResponse(); // the detour's response produced only a tool call

    expect(call.state.customerNameAsked).toBe(false);
  });
});

describe("the wrap detour's backstops", () => {
  it("drafts from what landed if the contractor never answers the detour", () => {
    const call = createFakeRealtime({ sow: EVERYTHING_BUT_THE_NAME });
    call.connect();
    call.motkoSays("Talk me through the job.");
    call.toolCall("wrap_up");
    call.motkoSays("Who's the quote for?");
    expect(call.timerArmed("detour")).toBe(true);

    call.advance(WRAP_DETOUR_TIMEOUT_MS);

    expect(call.finishes).toHaveLength(1);
    expect(call.finishes[0]?.reason).toBe("slots");
  });

  it("with the channel gone there is no detour: it finishes straight away", () => {
    const call = createFakeRealtime({ sow: EVERYTHING_BUT_THE_NAME });
    call.connect();
    call.closeChannel();
    call.feed({ type: "finish_pressed" });
    expect(call.finishes).toHaveLength(1);
    expect(call.sent).toHaveLength(1); // only the opener
  });

  it("finishing reports which required slots the call ended without", () => {
    const call = createFakeRealtime({ sow: EMPTY_SOW_STATE });
    call.connect();
    call.closeChannel();
    call.feed({ type: "finish_pressed" });
    expect(call.finishes[0]?.unaskedRequired.length).toBeGreaterThan(0);
  });

  it("after the call is torn down nothing queued survives", () => {
    const call = createFakeRealtime({ sow: WITH_THE_NAME });
    call.connect();
    call.responseCreated();
    call.toolCall("record_first_name", { first_name: "Test" });
    call.feed({ type: "call_torn_down" });

    expect(call.state.responseQueue).toEqual([]);
    expect(call.state.toolCallsPending).toBe(0);
    expect(call.timerArmed("detour")).toBe(false);
  });
});
