/**
 * @vitest-environment happy-dom
 */

// `customer_name_asked` reaches the server action, and so the event.
//
// VOICE-3's evidence was "session 776fcf56 drafted with customer_name_asked:
// false". That field was false on EVERY completed call in production: 157 events
// carried `false`, 10 carried null, and 22 of those calls had captured a name
// regardless. The controller tracked it, the adapter type carried it, the server
// action accepted and recorded it -- and the account adapter in new/page.tsx
// destructured everything around it and dropped it. `customerNameAsked ?? false`
// on the far side turned the missing value into a confident "no".
//
// This renders the REAL page, so the real adapter, and watches what reaches
// `completeSowConversation`. A fake adapter here would pass against the defect:
// the defect is in the adapter.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EMPTY_SOW_STATE, type SowState } from "@/lib/schemas/sow";

const hoisted = vi.hoisted(() => ({
  completeSowConversation: vi.fn<(input: Record<string, unknown>) => Promise<{ jobId: string }>>(
    async () => ({ jobId: "job_1" }),
  ),
  states: [] as unknown[],
  call: 0,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

vi.mock("@/app/jobs/actions", () => ({
  createRealtimeSession: vi.fn(async () => ({ jobId: "job_1", clientSecret: "ephemeral" })),
  saveSowDelta: vi.fn(async () => ({
    sowState: hoisted.states[Math.min(hoisted.call++, hoisted.states.length - 1)],
  })),
  completeSowConversation: hoisted.completeSowConversation,
  createManualJob: vi.fn(async () => ({ jobId: "job_1" })),
  saveVoiceTranscript: vi.fn(async () => {}),
  reportVoiceAbandoned: vi.fn(async () => {}),
  reportVoicePipelineFailure: vi.fn(async () => {}),
  saveContractorFirstName: vi.fn(async () => {}),
  recordTeamMember: vi.fn(async () => {}),
}));

vi.mock("@/app/actions", () => ({
  reportRealtimeConnectFailure: vi.fn<(input?: unknown) => Promise<void>>(async () => {}),
  reportRealtimeError: vi.fn<(input?: unknown) => Promise<void>>(async () => {}),
}));

import NewJobPage from "@/app/jobs/new/page";

afterEach(cleanup);

type FakeChannel = {
  readyState: string;
  send: ReturnType<typeof vi.fn>;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  close: () => void;
};

let channel: FakeChannel;

const COMPLETE_NO_NAME: SowState = {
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
  agreed_costs: {
    day_rate: null,
    fixed_price: null,
    deposit_amount: null,
    deposit_pct: 20,
    notes: undefined,
  },
};

const installWebrtcMocks = () => {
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

const callThroughTheWrap = async (states: SowState[]) => {
  hoisted.states = states;
  hoisted.call = 0;
  render(<NewJobPage />);
  fireEvent.click(screen.getByRole("button", { name: "Start talking" }));
  await settle();
  await act(async () => {
    channel.onopen?.();
  });
  await settle();

  await frame({
    type: "response.function_call_arguments.done",
    name: "update_sow",
    call_id: "call_a",
    arguments: JSON.stringify({ job_type: "plastering" }),
  });
  await frame({
    type: "response.function_call_arguments.done",
    name: "wrap_up",
    call_id: "call_b",
    arguments: "{}",
  });
};

describe("the account adapter forwards customerNameAsked", () => {
  beforeEach(() => {
    installWebrtcMocks();
    hoisted.completeSowConversation.mockClear();
  });

  it("reports true when the name was asked aloud and answered", async () => {
    await callThroughTheWrap([COMPLETE_NO_NAME, { ...COMPLETE_NO_NAME, customer_name: "Test Customer" }]);

    // The detour's ask is spoken, the contractor answers, the name is saved.
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "message" }] } });
    await frame({ type: "input_audio_buffer.speech_started" });
    await frame({
      type: "response.function_call_arguments.done",
      name: "update_sow",
      call_id: "call_c",
      arguments: JSON.stringify({ customer_name: "Test Customer" }),
    });

    expect(hoisted.completeSowConversation).toHaveBeenCalledTimes(1);
    expect(hoisted.completeSowConversation.mock.calls[0]?.[0]).toMatchObject({
      jobId: "job_1",
      customerNameAsked: true,
    });
  });

  it("reports false when the call ended without it being heard", async () => {
    vi.useFakeTimers();
    try {
      await callThroughTheWrap([COMPLETE_NO_NAME]);
      // Nothing is ever said: the detour's backstop ends it.
      await act(async () => {
        vi.advanceTimersByTime(16_000);
      });
      await settle();

      expect(hoisted.completeSowConversation).toHaveBeenCalledTimes(1);
      expect(hoisted.completeSowConversation.mock.calls[0]?.[0]).toMatchObject({
        customerNameAsked: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("also forwards the raw response count beside the question count", async () => {
    // VOICE-1: the two figures only mean something side by side.
    await callThroughTheWrap([COMPLETE_NO_NAME, { ...COMPLETE_NO_NAME, customer_name: "Test Customer" }]);
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "message" }] } });
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "function_call" }] } });
    await frame({ type: "input_audio_buffer.speech_started" });
    await frame({
      type: "response.function_call_arguments.done",
      name: "update_sow",
      call_id: "call_c",
      arguments: JSON.stringify({ customer_name: "Test Customer" }),
    });

    const sent = hoisted.completeSowConversation.mock.calls[0]?.[0];
    expect(sent).toMatchObject({ questionsAsked: 1, responsesTotal: 2 });
  });
});
