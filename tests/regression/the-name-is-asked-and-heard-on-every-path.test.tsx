/**
 * @vitest-environment happy-dom
 */

// The customer's name is asked, and heard, on every path.
//
// VOICE-3. Session 776fcf56 (15 Dec) was drafted without the name ever being put
// to the contractor. The brief's hypothesis was that the wrap detour's
// response.create collided with the server's auto-response. The production
// timeline says something more direct and does not need a collision at all:
//
//   12:39:10.426  the contractor's last turn ("...20% deposit")
//   12:39:12.157  drafting begins      <- 1.7 seconds later, no Motko speech between
//
// The cap had tripped while Motko's deposit question was hanging, the wrap was
// held until the contractor answered (#866), and their answer released it -- so
// the detour began in the same breath as the reply that released it. The model's
// update_sow for that reply landed a moment later, and the controller read "any
// update_sow while a detour is active" as "the contractor answered the detour".
// It was the tool call for the PREVIOUS answer. The detour ended before it had
// been spoken.
//
// So these tests pin the rule that closes it: a detour may only end on an answer
// to ITS ask, meaning the ask was spoken and the contractor spoke after it. Plus
// the two things the ticket adds around it: the name is asked early, in the
// follow-up queue, and `customer_name_asked` reports what was actually heard.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { JobIntake } from "@/components/voice/job-intake";
import type { JobIntakeAdapter, IntakeCompletion } from "@/components/voice/job-intake-adapter";
import { CUSTOMER_NAME_QUESTION, EMPTY_SOW_STATE, type SowState } from "@/lib/schemas/sow";

vi.mock("@/app/actions", () => ({
  reportRealtimeConnectFailure: vi.fn<(input?: unknown) => Promise<void>>(async () => {}),
  reportRealtimeError: vi.fn<(input?: unknown) => Promise<void>>(async () => {}),
}));

afterEach(cleanup);

type FakeChannel = {
  readyState: string;
  send: ReturnType<typeof vi.fn>;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  close: () => void;
};

let channel: FakeChannel;
let completions: IntakeCompletion[];

/** 776fcf56 at the moment of the cap: everything answered but the deposit, no name. */
const BEFORE_DEPOSIT: SowState = {
  ...EMPTY_SOW_STATE,
  job_type: "plastering",
  labour_plan: {
    people_count: 1,
    duration_days: 3,
    crew_description: "just me",
    working_dates: "26th to 29th December",
  },
  deadline: { quote_by: undefined, job_by: "end of the month" },
  materials_supply: { contractor_supplied: ["plaster"], customer_supplied: [] },
  pricing: { mode: "fixed", fixed_amount: 600 },
  agreed_costs: null,
};

const AFTER_DEPOSIT: SowState = {
  ...BEFORE_DEPOSIT,
  agreed_costs: {
    day_rate: null,
    fixed_price: null,
    deposit_amount: null,
    deposit_pct: 20,
    notes: undefined,
  },
};

const WITH_NAME: SowState = { ...AFTER_DEPOSIT, customer_name: "Test Customer" };

/** The same job with every slot answered, and no name. */
const COMPLETE_NO_NAME: SowState = AFTER_DEPOSIT;

const installWebrtcMocks = () => {
  completions = [];
  const track = { enabled: true, kind: "audio", stop: () => {} };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };

  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => stream) },
  });

  class FakePeerConnection {
    ontrack: ((event: { streams: unknown[] }) => void) | null = null;
    addTrack = vi.fn();
    close = vi.fn();
    createOffer = vi.fn(async () => ({ type: "offer", sdp: "v=0" }));
    setLocalDescription = vi.fn(async () => {});
    setRemoteDescription = vi.fn(async () => {});
    createDataChannel = vi.fn(() => {
      channel = {
        readyState: "open",
        send: vi.fn(),
        onopen: null,
        onmessage: null,
        close: vi.fn(),
      };
      return channel;
    });
  }
  vi.stubGlobal("RTCPeerConnection", FakePeerConnection);

  class FakeAudioContext {
    currentTime = 0;
    destination = {};
    createMediaStreamSource = () => ({ connect: () => {} });
    createAnalyser = () => ({
      fftSize: 512,
      getByteTimeDomainData: (data: Uint8Array) => data.fill(128),
      connect: () => {},
    });
    createOscillator = () => ({
      type: "sine",
      frequency: { value: 0 },
      connect: () => {},
      start: () => {},
      stop: () => {},
      onended: null,
    });
    createGain = () => ({
      gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
      connect: () => {},
    });
    close = async () => {};
  }
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("Audio", class { autoplay = false; srcObject: unknown = null; });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, text: async () => "v=0" })));
};

/** persistDelta hands back each state in turn, then the last one for ever. */
const adapterReturning = (states: SowState[]): JobIntakeAdapter => {
  let call = 0;
  return {
    mode: "guest",
    failureBody: "",
    startSession: async () => ({ sessionKey: null, clientSecret: "ephemeral" }),
    persistDelta: async () => states[Math.min(call++, states.length - 1)] ?? EMPTY_SOW_STATE,
    complete: async (input) => {
      completions.push(input);
    },
  };
};

const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const frame = async (payload: Record<string, unknown>) => {
  await act(async () => {
    channel.onmessage?.({ data: JSON.stringify(payload) });
  });
  await settle();
};

const startLiveCall = async (states: SowState[]) => {
  render(<JobIntake adapter={adapterReturning(states)} />);
  fireEvent.click(screen.getByRole("button", { name: "Start talking" }));
  await settle();
  await act(async () => {
    channel.onopen?.();
  });
  await settle();
};

const modelCalls = (name: string, args: Record<string, unknown> = {}) =>
  frame({
    type: "response.function_call_arguments.done",
    name,
    call_id: `call_${name}_${Math.random().toString(36).slice(2, 7)}`,
    arguments: JSON.stringify(args),
  });

/** The contractor begins to speak, and the turn is transcribed. */
const contractorSays = async (transcript: string) => {
  await frame({ type: "input_audio_buffer.speech_started" });
  await frame({ type: "input_audio_buffer.speech_stopped" });
  await frame({ type: "conversation.item.input_audio_transcription.completed", transcript });
};

/** Motko says something aloud: created, transcribed, done with a message. */
const motkoSays = async (text: string) => {
  await frame({ type: "response.created" });
  await frame({ type: "response.output_audio_transcript.done", transcript: text });
  await frame({ type: "response.done", response: { output: [{ type: "message" }] } });
};

/** Every response.create sent, parsed. */
const responseCreates = () =>
  channel.send.mock.calls
    .map((call) => JSON.parse(String(call[0])) as { type: string; response?: { instructions?: string } })
    .filter((message) => message.type === "response.create");

/** How many requests actually put the customer's name. */
const nameRequests = () =>
  responseCreates().filter((r) => r.response?.instructions?.includes(CUSTOMER_NAME_QUESTION)).length;

describe("the 776fcf56 sequence, replayed", () => {
  beforeEach(() => {
    installWebrtcMocks();
  });

  /**
   * Eleven spoken responses, then the twelfth: Motko's read-back and the deposit
   * question. That trips the cap while a question is hanging, so the wrap is
   * held. (Counted on SPOKEN turns since VOICE-1.)
   */
  const runToTheCap = async () => {
    await startLiveCall([BEFORE_DEPOSIT, AFTER_DEPOSIT, WITH_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    for (let i = 0; i < 11; i++) await motkoSays(`Right, noted, number ${i}.`);
    await motkoSays("Thanks, that's all noted. Now, do you want to set a deposit and what percentage?");
  };

  it("does not draft when the update_sow for the deposit answer lands", async () => {
    await runToTheCap();
    // The cap tripped, but a question is hanging: the wrap is held.
    expect(completions).toHaveLength(0);

    // The contractor answers it. That releases the held wrap, so the detour
    // begins in the same breath. The server's auto-response is already running.
    await frame({ type: "input_audio_buffer.speech_started" });
    await frame({ type: "response.created" });
    await frame({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "Yeah, 20% deposit.",
    });

    // ...and the model's save for THAT answer lands. This is what drafted the
    // quote 1.7 seconds after the contractor's last turn.
    await modelCalls("update_sow", { agreed_costs: { deposit_pct: 20 } });

    expect(completions).toHaveLength(0);
  });

  it("asks for the name, hears it asked, and only then drafts", async () => {
    await runToTheCap();
    await frame({ type: "input_audio_buffer.speech_started" });
    await frame({ type: "response.created" });
    await frame({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "Yeah, 20% deposit.",
    });
    await modelCalls("update_sow", { agreed_costs: { deposit_pct: 20 } });
    await frame({ type: "response.done", response: { output: [{ type: "function_call" }] } });

    // The detour's ask goes out once the running response is over, and is spoken.
    expect(nameRequests()).toBe(1);
    await motkoSays("Just one last thing. Who's this quote for, the customer's name?");
    expect(completions).toHaveLength(0);

    // They give it. That is the answer to the detour, and the call may end.
    await contractorSays("It's for Test Customer.");
    await modelCalls("update_sow", { customer_name: "Test Customer" });

    expect(completions).toHaveLength(1);
    expect(completions[0]?.customerNameAsked).toBe(true);
    expect(completions[0]?.sow?.customer_name).toBe("Test Customer");
    expect(completions[0]?.wrapReason).toBe("cap_questions");
  });
});

describe("a detour ends only on an answer to its own ask", () => {
  beforeEach(() => {
    installWebrtcMocks();
  });

  it("an update_sow before the ask has been spoken does not end it", async () => {
    await startLiveCall([COMPLETE_NO_NAME, COMPLETE_NO_NAME, WITH_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    await frame({ type: "response.created" });
    await modelCalls("wrap_up");
    await modelCalls("update_sow", { notes: "x" });

    expect(completions).toHaveLength(0);
  });

  it("an update_sow after the ask was spoken but before the contractor replied does not end it", async () => {
    await startLiveCall([COMPLETE_NO_NAME, COMPLETE_NO_NAME, WITH_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    await modelCalls("wrap_up");
    await motkoSays("Before I price this up, who's the customer?");
    await modelCalls("update_sow", { notes: "x" });

    expect(completions).toHaveLength(0);
  });

  it("an update_sow after the contractor has replied does", async () => {
    await startLiveCall([COMPLETE_NO_NAME, WITH_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    await modelCalls("wrap_up");
    await motkoSays("Before I price this up, who's the customer?");
    await contractorSays("Test Customer.");
    await modelCalls("update_sow", { customer_name: "Test Customer" });

    expect(completions).toHaveLength(1);
  });

  it("reads the contractor's reply from speech_started, not only the transcript", async () => {
    // A turn's transcript can arrive after the model's response to it has begun,
    // so the update_sow that answers the detour can land BEFORE the transcript.
    await startLiveCall([COMPLETE_NO_NAME, WITH_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    await modelCalls("wrap_up");
    await motkoSays("Before I price this up, who's the customer?");
    await frame({ type: "input_audio_buffer.speech_started" });
    await modelCalls("update_sow", { customer_name: "Test Customer" });

    expect(completions).toHaveLength(1);
  });
});

describe("the name is asked early, in the follow-up queue", () => {
  beforeEach(() => {
    installWebrtcMocks();
  });

  it("goes first when the description phase ends", async () => {
    await startLiveCall([COMPLETE_NO_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    channel.send.mockClear();

    await modelCalls("finish_job");

    expect(nameRequests()).toBe(1);
  });

  it("comes BEFORE a slot that is still open, not after it", async () => {
    // What tells an early follow-up ask from the wrap-up detour: with a slot
    // still unanswered the follow-ups run, and the name has to be first among
    // them. Without this the name waits for the very end, which is the one place
    // a cap, a collision or an early update_sow can cut it off.
    const materialsOpen: SowState = { ...COMPLETE_NO_NAME, materials_supply: null };
    const materialsAnswered: SowState = {
      ...COMPLETE_NO_NAME,
      materials_supply: { contractor_supplied: ["plaster"], customer_supplied: [] },
      customer_name: "Test Customer",
    };
    await startLiveCall([materialsOpen, materialsAnswered]);
    await modelCalls("update_sow", { job_type: "plastering" });
    channel.send.mockClear();

    await modelCalls("finish_job");

    const first = responseCreates()[0]?.response?.instructions ?? "";
    expect(first).toContain(CUSTOMER_NAME_QUESTION);
    expect(first).not.toContain("Who's supplying the materials");

    // The name lands, and the open slot is asked next.
    await motkoSays("Who's this quote for, the customer's name?");
    await contractorSays("Test Customer.");
    channel.send.mockClear();
    await modelCalls("update_sow", { customer_name: "Test Customer" });
    await frame({ type: "response.done", response: { output: [{ type: "function_call" }] } });

    const next = responseCreates()[0]?.response?.instructions ?? "";
    expect(next).toContain("Who's supplying the materials");
    expect(nameRequests()).toBe(0);
  });

  it("is asked once, then the call finishes when it lands", async () => {
    await startLiveCall([COMPLETE_NO_NAME, WITH_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    await modelCalls("finish_job");
    await motkoSays("Who's this quote for, the customer's name?");
    await contractorSays("Test Customer.");
    await modelCalls("update_sow", { customer_name: "Test Customer" });

    expect(nameRequests()).toBe(1);
    expect(completions).toHaveLength(1);
    expect(completions[0]?.customerNameAsked).toBe(true);
  });

  it("is not asked when the name is already known", async () => {
    await startLiveCall([WITH_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    channel.send.mockClear();

    await modelCalls("finish_job");

    expect(nameRequests()).toBe(0);
    expect(completions).toHaveLength(1);
  });
});

describe("a contractor who will not give the name is asked once more at most", () => {
  beforeEach(() => {
    installWebrtcMocks();
  });

  it("early ask, one repeat, then the call drafts", async () => {
    await startLiveCall([COMPLETE_NO_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    await modelCalls("finish_job");
    await motkoSays("Who's this quote for, the customer's name?");
    await contractorSays("I'd rather not say.");
    await modelCalls("update_sow", { notes: "declined" }); // saved, but no name
    await motkoSays("Sorry, I do need a name for the quote. Who is it for?");
    await contractorSays("Still no.");
    await modelCalls("update_sow", { notes: "declined again" });

    expect(nameRequests()).toBe(2);
    expect(completions).toHaveLength(1);
    expect(completions[0]?.sow?.customer_name).toBeFalsy();
  });

  it("wrap-up ask, one repeat on the turn bound, then the call drafts", async () => {
    await startLiveCall([COMPLETE_NO_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    await modelCalls("wrap_up");
    await motkoSays("Before I price this up, who's the customer?");
    await contractorSays("Can't say.");
    await contractorSays("Honestly, no.");
    // The turn bound: one more try for the name, which must itself be heard.
    await motkoSays("I do need a name to send it. Who is it for?");
    await contractorSays("No.");

    expect(nameRequests()).toBe(2);
    expect(completions).toHaveLength(1);
  });

  it("never asks a third time, whichever route the first two took", async () => {
    await startLiveCall([COMPLETE_NO_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    await modelCalls("finish_job");
    await motkoSays("Who's this quote for, the customer's name?");
    await contractorSays("No.");
    await modelCalls("update_sow", { notes: "a" });
    await motkoSays("I do need a name. Who is it for?");
    await contractorSays("No.");
    await modelCalls("update_sow", { notes: "b" });

    // Drafted; and nothing more was asked after the second.
    expect(nameRequests()).toBe(2);
    await motkoSays("Anything else?");
    await contractorSays("No.");
    expect(nameRequests()).toBe(2);
  });
});

describe("customer_name_asked reports what was heard", () => {
  beforeEach(() => {
    installWebrtcMocks();
  });

  it("is true once the ask has been spoken", async () => {
    await startLiveCall([COMPLETE_NO_NAME, WITH_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    await modelCalls("wrap_up");
    await motkoSays("Who's the customer?");
    await contractorSays("Test Customer.");
    await modelCalls("update_sow", { customer_name: "Test Customer" });

    expect(completions[0]?.customerNameAsked).toBe(true);
  });

  it("is false when the ask went out and nothing was ever said", async () => {
    // Sent is not heard. The ask goes out, no spoken response follows, and the
    // detour is ended by its backstop: the call must not claim it was asked.
    vi.useFakeTimers();
    try {
      await startLiveCall([COMPLETE_NO_NAME]);
      await modelCalls("update_sow", { job_type: "plastering" });
      await modelCalls("wrap_up");
      expect(nameRequests()).toBe(1);

      await act(async () => {
        vi.advanceTimersByTime(16_000);
      });
      await settle();

      expect(completions).toHaveLength(1);
      expect(completions[0]?.customerNameAsked).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a name request that loses a collision is not lost", () => {
  beforeEach(() => {
    installWebrtcMocks();
  });

  it("is put back and sent once the running response is over", async () => {
    await startLiveCall([COMPLETE_NO_NAME, WITH_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    await modelCalls("wrap_up"); // the detour's ask is sent...
    expect(nameRequests()).toBe(1);

    // ...but the server had already started its own response, and says so.
    await frame({
      type: "error",
      error: {
        code: "conversation_already_has_active_response",
        message: "Conversation already has an active response",
      },
    });
    await frame({ type: "response.created" }); // the auto-response, now visible
    expect(nameRequests()).toBe(1); // still waiting its turn

    await frame({ type: "response.done", response: { output: [{ type: "function_call" }] } });
    expect(nameRequests()).toBe(2); // sent again, once

    await motkoSays("Who's the customer?");
    await contractorSays("Test Customer.");
    await modelCalls("update_sow", { customer_name: "Test Customer" });

    expect(completions).toHaveLength(1);
    expect(completions[0]?.customerNameAsked).toBe(true);
  });

  it("is put back once, not looped", async () => {
    await startLiveCall([COMPLETE_NO_NAME]);
    await modelCalls("update_sow", { job_type: "plastering" });
    await modelCalls("wrap_up");
    const collision = {
      type: "error",
      error: { code: "conversation_already_has_active_response", message: "busy" },
    };

    await frame(collision);
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "function_call" }] } });
    expect(nameRequests()).toBe(2);

    await frame(collision); // rejected again
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "function_call" }] } });

    expect(nameRequests()).toBe(2);
  });
});
