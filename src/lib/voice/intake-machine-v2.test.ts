import { describe, expect, it } from "vitest";
import { EMPTY_SOW_STATE, CUSTOMER_NAME_QUESTION } from "@/lib/schemas/sow";
import {
  MAX_PERSIST_ATTEMPTS,
  V2_EXTRACT_INSTRUCTION,
  V2_MAX_ASSISTANT_QUESTIONS,
  V2_READ_BACK_INSTRUCTION,
} from "./intake-machine";
import {
  createFakeRealtime,
  silentToolResponse,
  type FakeRealtime,
} from "../../../tests/helpers/fake-realtime";

// One contractor turn the way the v2 controller sees it: they speak, the
// extraction response records it, and then the controller speaks once.
const turn = (call: FakeRealtime, text: string, delta?: unknown) => {
  call.contractorSays(text);
  call.responseCreated();
  if (delta) call.toolCall("update_sow", delta);
  call.feed({ type: "response_done", event: silentToolResponse() });
};
const speak = (call: FakeRealtime, text = "Ok.") => call.motkoSays(text);
const lastInstr = (call: FakeRealtime) => call.sent[call.sent.length - 1]?.instructions ?? "";

const OPEN = { job_type: "bathroom", rooms: [{ name: "Bathroom", work_items: ["Replace suite"] }] };

const start = () => {
  const call = createFakeRealtime({ variant: "v2" });
  call.connect();
  speak(call, "Talk me through the job.");
  return call;
};

describe("v2: the controller owns the ask", () => {
  it("answers a contractor turn with an extraction response, then ONE spoken ask", () => {
    const call = start();
    call.contractorSays("Bathroom refit.");
    expect(lastInstr(call)).toBe(V2_EXTRACT_INSTRUCTION);
    const before = call.sent.length;
    call.responseCreated();
    call.toolCall("update_sow", OPEN);
    call.feed({ type: "response_done", event: silentToolResponse() });
    // exactly one more response.create, and it carries the name question
    expect(call.sent.length).toBe(before + 1);
    expect(lastInstr(call)).toContain(CUSTOMER_NAME_QUESTION);
  });

  it("asks the pricing mode out loud once the scope is clear, and never infers it", () => {
    const call = start();
    turn(call, "Bathroom refit.", OPEN);
    speak(call);
    turn(call, "Test Customer.", { customer_name: "Test Customer" });
    expect(lastInstr(call)).toMatch(/price it/i);
    expect(call.state.sow?.pricing?.mode ?? null).toBeNull();
  });

  it("the ack and the next ask go out before the save resolves", () => {
    const call = start();
    call.contractorSays("Bathroom refit.");
    call.responseCreated();
    call.toolCall("update_sow", OPEN); // save NOT settled
    expect(call.acks).toHaveLength(1);
    call.feed({ type: "response_done", event: silentToolResponse() });
    expect(lastInstr(call)).toContain(CUSTOMER_NAME_QUESTION);
    expect(call.log.filter((c) => c.type === "persist_delta")).toHaveLength(1);
  });

  it("a failed save is retried in the background and never ends the call", () => {
    const call = start();
    turn(call, "Bathroom refit.", OPEN);
    for (let i = 0; i < MAX_PERSIST_ATTEMPTS; i += 1) call.settle({ fail: true });
    expect(call.log.filter((c) => c.type === "persist_delta")).toHaveLength(MAX_PERSIST_ATTEMPTS);
    expect(call.finishes).toHaveLength(0);
    expect(call.state.sow?.rooms).toHaveLength(1); // the local SoW still holds it
  });

  it("asks every group out loud, reads back once, and finishes without a detour", () => {
    const call = start();
    const answers: Array<[string, unknown]> = [
      ["Bathroom refit.", OPEN],
      ["Test Customer.", { customer_name: "Test Customer" }],
      ["Fixed, six hundred.", { pricing: { mode: "fixed", fixed_amount: 600 } }],
      ["Just me.", { labour_plan: { people_count: 1, crew_description: "just me" } }],
      ["I'm supplying.", { materials_supply: { responsibility: "contractor", contractor_supplied: ["suite"] }, materials_mentioned: ["suite"] }],
      ["26 January.", { labour_plan: { working_dates: "26 January" } }],
      ["Nothing agreed, no deadline, add address later.", { agreed_costs: { nothing_agreed: true }, deadline: { job_by: "none" }, site_address: "later" }],
    ];
    for (const [say, delta] of answers) {
      turn(call, say, delta);
      speak(call);
    }
    expect(lastInstr(call)).toBe(V2_READ_BACK_INSTRUCTION);
    turn(call, "Yes that's right.");
    expect(call.finishes).toHaveLength(1);
    expect(call.finishes[0]?.customerNameAsked).toBe(true);
    expect(call.finishes[0]?.unaskedRequired).toEqual([]);
    const spokenAsks = call.sent.filter((r) => r.instructions && r.instructions !== V2_EXTRACT_INSTRUCTION);
    expect(spokenAsks.length).toBeGreaterThanOrEqual(7);
  });

  it("a declined slot is recorded and not chased", () => {
    const call = start();
    turn(call, "Bathroom refit.", OPEN);
    speak(call);
    turn(call, "No name.", { declined_slots: ["working_dates"] });
    speak(call);
    expect(call.state.askHistory.attempts.dates ?? 0).toBe(0);
  });

  it("the safety-net question cap ends the call", () => {
    const call = start();
    for (let i = 0; i < V2_MAX_ASSISTANT_QUESTIONS; i += 1) speak(call, "Anything else?");
    turn(call, "Er.");
    expect(call.finishes.map((f) => f.reason)).toEqual(["cap_questions"]);
  });

  it("ignores the model's own wrap_up: the controller ends the call", () => {
    const call = createFakeRealtime({ variant: "v2", sow: EMPTY_SOW_STATE });
    call.connect();
    speak(call);
    call.toolCall("wrap_up");
    expect(call.finishes).toHaveLength(0);
    expect(call.acks).toHaveLength(1);
  });
});

describe("v2: each turn is constrained to its job", () => {
  it("the extraction turn is tool-only and the ask turn is speech-only", () => {
    const call = start();
    call.contractorSays("Bathroom refit.");
    expect(call.sent[call.sent.length - 1]?.toolChoice).toBe("required");
    call.responseCreated();
    call.toolCall("update_sow", OPEN);
    call.feed({ type: "response_done", event: silentToolResponse() });
    expect(call.sent[call.sent.length - 1]?.toolChoice).toBe("none");
  });
});
