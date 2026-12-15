/**
 * @vitest-environment happy-dom
 */

// The question cap counts what Motko SAID, not every response the server emits.
//
// VOICE-1. Session 776fcf56 (15 Dec) ended on `cap_questions` after six spoken
// questions, before the customer's name was asked. The Realtime API emits a
// `response.done` for EVERY response, including the ones whose only output is an
// `update_sow` function call, and each contractor answer produces both a silent
// tool-call response and a spoken one -- so each answer cost two of the twelve.
//
// Production bears it out across all of history: 130 calls where both figures
// are known, 18 of which ended on this cap, and every one of the 18 had fewer
// than twelve spoken turns (3 to 9). The cap has never fired on twelve real
// questions.
//
// These drive the real controller with fake Realtime frames, because the helper
// being right (is-spoken-response.test.ts) says nothing about whether the
// controller USES it. They read the count off the completion payload, which is
// what `voice_session_completed` is built from.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { JobIntake } from "@/components/voice/job-intake";
import type { JobIntakeAdapter, IntakeCompletion } from "@/components/voice/job-intake-adapter";
import { EMPTY_SOW_STATE, type SowState } from "@/lib/schemas/sow";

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

/**
 * Every required slot answered AND a customer name, so nothing is left for a
 * wrap detour to ask: when the call ends, it ends, and the payload is readable.
 */
const NOTHING_LEFT_TO_ASK: SowState = {
  ...EMPTY_SOW_STATE,
  job_type: "plastering",
  customer_name: "Test Customer",
  labour_plan: {
    people_count: 1,
    duration_days: 2,
    crew_description: "just me",
    working_dates: "starting Monday",
  },
  deadline: { quote_by: undefined, job_by: "end of the month" },
  materials_supply: { contractor_supplied: ["plaster"], customer_supplied: [] },
  agreed_costs: {
    day_rate: null,
    fixed_price: 350,
    deposit_amount: null,
    deposit_pct: null,
    notes: undefined,
  },
  pricing: { mode: "fixed", fixed_amount: 350 },
};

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

const adapter: JobIntakeAdapter = {
  mode: "guest",
  failureBody: "",
  startSession: async () => ({ sessionKey: null, clientSecret: "ephemeral" }),
  persistDelta: async () => NOTHING_LEFT_TO_ASK,
  complete: async (input) => {
    completions.push(input);
  },
};

const settle = async () => {
  for (let i = 0; i < 8; i++) {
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

/** A response.done whose only output is the silent update_sow tool call. */
const toolCallResponseDone = () =>
  frame({
    type: "response.done",
    response: { status: "completed", output: [{ type: "function_call", name: "update_sow" }] },
  });

/** A response.done in which Motko spoke. No transcript frame, so nothing is "asked". */
const spokenResponseDone = () =>
  frame({
    type: "response.done",
    response: { status: "completed", output: [{ type: "message", role: "assistant" }] },
  });

const startCallWithEverythingAnswered = async () => {
  render(<JobIntake adapter={adapter} />);
  fireEvent.click(screen.getByRole("button", { name: "Start talking" }));
  await settle();
  await act(async () => {
    channel.onopen?.();
  });
  // One real update_sow, so the controller's SoW holds a complete state. It is
  // the only tool call the controller acts on; the response.done frames below
  // are bare, which is the point -- they exercise the COUNTER, not the tools.
  await frame({
    type: "response.function_call_arguments.done",
    name: "update_sow",
    call_id: "call_1",
    arguments: JSON.stringify({ job_type: "plastering" }),
  });
};

const tapFinish = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Finish/i }));
  });
  await settle();
};

describe("the question cap counts what Motko said", () => {
  beforeEach(() => {
    installWebrtcMocks();
  });

  it("six answers, each a silent tool call and a spoken reply, is six questions not twelve", async () => {
    await startCallWithEverythingAnswered();

    for (let i = 0; i < 6; i++) {
      await toolCallResponseDone();
      await spokenResponseDone();
    }

    // Twelve response.done frames, six of them speech. Under the old counter
    // the twelfth tripped the cap and the call ended right here.
    expect(completions).toHaveLength(0);

    await tapFinish();

    expect(completions).toHaveLength(1);
    expect(completions[0]?.questionsAsked).toBe(6);
    expect(completions[0]?.responsesTotal).toBe(12);
    expect(completions[0]?.wrapReason).not.toBe("cap_questions");
  });

  it("twelve spoken responses still end the call on the cap", async () => {
    await startCallWithEverythingAnswered();

    for (let i = 0; i < 11; i++) await spokenResponseDone();
    expect(completions).toHaveLength(0);

    await spokenResponseDone();

    expect(completions).toHaveLength(1);
    expect(completions[0]?.wrapReason).toBe("cap_questions");
    expect(completions[0]?.questionsAsked).toBe(12);
  });

  it("a long run of silent tool calls alone never trips it", async () => {
    await startCallWithEverythingAnswered();

    for (let i = 0; i < 30; i++) await toolCallResponseDone();

    expect(completions).toHaveLength(0);

    await tapFinish();

    expect(completions[0]?.questionsAsked).toBe(0);
    expect(completions[0]?.responsesTotal).toBe(30);
  });

  it("a bare response.done with no payload is not speech", async () => {
    // What older fixtures send. It must not count, and it must not throw.
    await startCallWithEverythingAnswered();

    for (let i = 0; i < 15; i++) await frame({ type: "response.done" });

    expect(completions).toHaveLength(0);

    await tapFinish();

    expect(completions[0]?.questionsAsked).toBe(0);
    expect(completions[0]?.responsesTotal).toBe(15);
  });

  it("keeps the call going at eleven spoken turns, whatever else arrives between them", async () => {
    await startCallWithEverythingAnswered();

    for (let i = 0; i < 11; i++) {
      await toolCallResponseDone();
      await spokenResponseDone();
    }

    // 22 raw response.done frames. Under the old counter the call ended on the
    // sixth cycle; the cap is for a model that never stops talking, not for one
    // that is working through its slots.
    expect(completions).toHaveLength(0);
  });
});
