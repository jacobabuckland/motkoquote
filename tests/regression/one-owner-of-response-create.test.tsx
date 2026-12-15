/**
 * @vitest-environment happy-dom
 */

// One owner of response.create, and Realtime errors are heard.
//
// VOICE-2. The Realtime API allows ONE active response. The server auto-creates
// one after every contractor turn (turn_detection.create_response is not set),
// and the controller sends its own response.create too: after a tool ack, for a
// follow-up question, for a wrap detour. Whichever arrived second was rejected
// with an `error` event. The handler had no branch for `error`, so the rejection
// was silent, and `sendResponse` reported success regardless -- the question
// just never spoke. It is the leading suspect for session 776fcf56's missing
// customer-name ask.
//
// Two properties are tested, and the second is the one that matters:
//   1. a request made while a response runs waits, and goes out once, after it;
//   2. against a fake server that REJECTS a second concurrent response.create
//      exactly as the real one does, a ten-turn call is never rejected.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { JobIntake } from "@/components/voice/job-intake";
import type { JobIntakeAdapter } from "@/components/voice/job-intake-adapter";
import { reportRealtimeError } from "@/app/actions";
import { EMPTY_SOW_STATE } from "@/lib/schemas/sow";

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

// When set, persistDelta waits on it: a network write that has not come back.
let persistGate: Promise<void> | null = null;

const adapter = (mode: "guest" | "account" = "guest"): JobIntakeAdapter => ({
  mode,
  failureBody: "",
  startSession: async () => ({
    sessionKey: mode === "account" ? "job_test_1" : null,
    clientSecret: "ephemeral",
  }),
  persistDelta: async () => {
    if (persistGate) await persistGate;
    return EMPTY_SOW_STATE;
  },
  complete: async () => {},
});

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

const startLiveCall = async (mode: "guest" | "account" = "guest") => {
  render(<JobIntake adapter={adapter(mode)} />);
  fireEvent.click(screen.getByRole("button", { name: "Start talking" }));
  await settle();
  await act(async () => {
    channel.onopen?.();
  });
  await settle();
};

const updateSow = () =>
  frame({
    type: "response.function_call_arguments.done",
    name: "update_sow",
    call_id: "call_x",
    arguments: JSON.stringify({ job_type: "plastering" }),
  });

/** The response.create frames sent so far, as parsed objects. */
const responseCreates = () =>
  channel.send.mock.calls
    .map((call) => JSON.parse(String(call[0])) as { type: string; response?: { instructions?: string } })
    .filter((message) => message.type === "response.create");

describe("a request made while a response is running waits for it", () => {
  beforeEach(() => {
    installWebrtcMocks();
  });

  it("sends nothing while the response is active", async () => {
    await startLiveCall();
    // The opening response.create went out on connect; start counting after it.
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "message" }] } });
    channel.send.mockClear();

    await frame({ type: "response.created" });
    await updateSow(); // acks the tool and asks for the next response

    expect(responseCreates()).toHaveLength(0);
  });

  it("sends the queued request exactly once, after response.done", async () => {
    await startLiveCall();
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "message" }] } });
    channel.send.mockClear();

    await frame({ type: "response.created" });
    await updateSow();
    expect(responseCreates()).toHaveLength(0);

    await frame({ type: "response.done", response: { output: [{ type: "function_call" }] } });
    expect(responseCreates()).toHaveLength(1);

    // A later response.done with nothing queued must not send it again.
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "message" }] } });
    expect(responseCreates()).toHaveLength(1);
  });

  it("sends at once when nothing is running, as it always did", async () => {
    await startLiveCall();
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "message" }] } });
    channel.send.mockClear();

    await updateSow();

    expect(responseCreates()).toHaveLength(1);
  });
});

describe("a queued request waits for the tool call it follows to be acknowledged", () => {
  beforeEach(() => {
    installWebrtcMocks();
    persistGate = null;
  });

  afterEach(() => {
    persistGate = null;
  });

  it("goes out after the function_call_output, not before it", async () => {
    // One response carrying TWO tool calls: update_sow, whose save has not come
    // back, and finish_job, which asks the controller to put the first follow-up
    // question. The question is queued behind the running response. When that
    // response ends it is released at once -- but the ack for update_sow is only
    // sent after the save returns, so without the hold the question goes out
    // first: a new response made against a function call with no output.
    await startLiveCall();
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "message" }] } });
    channel.send.mockClear();

    let release: () => void = () => {};
    persistGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await frame({ type: "response.created" });
    await frame({
      type: "response.function_call_arguments.done",
      name: "update_sow",
      call_id: "call_update",
      arguments: JSON.stringify({ job_type: "plastering" }),
    });
    await frame({
      type: "response.function_call_arguments.done",
      name: "finish_job",
      call_id: "call_finish",
      arguments: "{}",
    });
    expect(responseCreates()).toHaveLength(0);

    await frame({ type: "response.done", response: { output: [{ type: "function_call" }] } });
    // The response is over and a question is waiting, but update_sow is unanswered.
    expect(responseCreates()).toHaveLength(0);

    release();
    await settle();

    const sentInOrder = channel.send.mock.calls.map((call) => {
      const message = JSON.parse(String(call[0])) as {
        type: string;
        item?: { type?: string; call_id?: string };
      };
      return message.type === "conversation.item.create"
        ? `ack:${message.item?.call_id}`
        : message.type;
    });
    const updateAckedAt = sentInOrder.indexOf("ack:call_update");
    const firstResponseAt = sentInOrder.indexOf("response.create");

    expect(updateAckedAt).toBeGreaterThanOrEqual(0);
    expect(firstResponseAt).toBeGreaterThan(updateAckedAt);
  });

  it("is released even when the handler throws", async () => {
    // A hold that survives a failed save would stop the call ever speaking again.
    await startLiveCall();
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "message" }] } });
    channel.send.mockClear();

    await frame({
      type: "response.function_call_arguments.done",
      name: "update_sow",
      call_id: "call_bad",
      arguments: "{ not json",
    });
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "message" }] } });
    channel.send.mockClear();

    await updateSow();

    expect(responseCreates()).toHaveLength(1);
  });
});

describe("two requests in one tick become one", () => {
  beforeEach(() => {
    installWebrtcMocks();
  });

  it("the fifth tool call sends the follow-up question, not a bare 'carry on' first", async () => {
    // On the fifth update_sow the controller sends a bare response.create and
    // then, in the same tick, an instructed one for the first follow-up
    // question. Sent immediately, the SECOND is the one a busy server rejects,
    // and it is the one carrying the question.
    await startLiveCall();
    await frame({ type: "response.created" });
    await frame({ type: "response.done", response: { output: [{ type: "message" }] } });

    for (let i = 0; i < 4; i++) {
      await updateSow();
      await frame({ type: "response.created" });
      await frame({ type: "response.done", response: { output: [{ type: "function_call" }] } });
    }
    channel.send.mockClear();

    await updateSow();

    const sent = responseCreates();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.response?.instructions).toBeTruthy();
  });
});

describe("a Realtime error is heard", () => {
  beforeEach(() => {
    installWebrtcMocks();
    vi.mocked(reportRealtimeError).mockClear();
  });

  it("records exactly one voice_realtime_error with the code", async () => {
    await startLiveCall("account");

    await frame({
      type: "error",
      error: {
        type: "invalid_request_error",
        code: "conversation_already_has_active_response",
        message: "Conversation already has an active response",
      },
    });

    expect(reportRealtimeError).toHaveBeenCalledTimes(1);
    expect(reportRealtimeError).toHaveBeenCalledWith({
      run_id: "job_test_1",
      code: "conversation_already_has_active_response",
      message: "Conversation already has an active response",
      phase: "description",
      wrap_detour_active: false,
    });
  });

  it("falls back to the error type when there is no code", async () => {
    await startLiveCall("account");

    await frame({ type: "error", error: { type: "server_error", message: "boom" } });

    expect(vi.mocked(reportRealtimeError).mock.calls[0]?.[0]).toMatchObject({ code: "server_error" });
  });

  it("survives an error with no body at all", async () => {
    await startLiveCall("account");

    await frame({ type: "error" });

    expect(vi.mocked(reportRealtimeError).mock.calls[0]?.[0]).toMatchObject({
      code: "unknown",
      message: "",
    });
  });

  it("writes it to the console too, which is what the client-log ring buffer wraps", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await startLiveCall("account");

    await frame({ type: "error", error: { code: "some_code", message: "some message" } });

    expect(warn).toHaveBeenCalledWith("[realtime] error", "some_code", "some message");
    warn.mockRestore();
  });

  it("caps the rows one call can write, however many errors arrive", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await startLiveCall("account");

    for (let i = 0; i < 25; i++) await frame({ type: "error", error: { code: "flood" } });

    expect(reportRealtimeError).toHaveBeenCalledTimes(10);
  });

  it("does not let a failed report take the call down", async () => {
    vi.mocked(reportRealtimeError).mockRejectedValueOnce(new Error("events table down"));
    await startLiveCall("account");

    await frame({ type: "error", error: { code: "x" } });
    // The call carries on: a later frame is still handled.
    await frame({ type: "response.created" });

    expect(reportRealtimeError).toHaveBeenCalledTimes(1);
  });
});

describe("a ten-turn call against a server that rejects a second concurrent response", () => {
  beforeEach(() => {
    installWebrtcMocks();
  });

  it("is never rejected", async () => {
    // A fake server with the one rule that matters: a response.create while a
    // response is active is refused with the same error the real API sends.
    let serverActive = false;
    let rejections = 0;
    let accepted = 0;
    const outbox: Record<string, unknown>[] = [];

    await startLiveCall();
    channel.send.mockImplementation((raw: unknown) => {
      const message = JSON.parse(String(raw)) as { type: string };
      if (message.type !== "response.create") return;
      if (serverActive) {
        rejections += 1;
        outbox.push({
          type: "error",
          error: {
            code: "conversation_already_has_active_response",
            message: "Conversation already has an active response in progress",
          },
        });
      } else {
        serverActive = true;
        accepted += 1;
        outbox.push({ type: "response.created" });
      }
    });

    const deliver = async () => {
      while (outbox.length > 0) await frame(outbox.shift()!);
    };
    const serverStartsResponse = async () => {
      if (!serverActive) {
        serverActive = true;
        await frame({ type: "response.created" });
      }
    };
    const serverFinishesResponse = async (output: Record<string, unknown>[]) => {
      serverActive = false;
      await frame({ type: "response.done", response: { output } });
      await deliver(); // anything the controller sent as a consequence
    };

    // The opening response the controller asked for on connect (sent before the
    // fake server was attached), then finished.
    serverActive = true;
    await frame({ type: "response.created" });
    await serverFinishesResponse([{ type: "message" }]);

    for (let turn = 1; turn <= 10; turn++) {
      // The contractor finishes a turn; the server auto-creates a response.
      await frame({
        type: "conversation.item.input_audio_transcription.completed",
        transcript: `Answer number ${turn}.`,
      });
      await serverStartsResponse();

      // That response is a silent update_sow call. The controller handles it
      // while the response is STILL running -- response.done follows -- which
      // is the collision.
      await updateSow();
      await deliver();
      await serverFinishesResponse([{ type: "function_call" }]);

      // Whatever the controller queued has now gone out and been accepted, so a
      // spoken reply is under way; it finishes.
      await frame({ type: "response.output_audio_transcript.done", transcript: "Right, noted." });
      await serverFinishesResponse([{ type: "message" }]);
    }

    expect(rejections).toBe(0);
    // Not vacuous: the controller really did send responses through all this.
    expect(accepted).toBeGreaterThanOrEqual(10);
  });
});
