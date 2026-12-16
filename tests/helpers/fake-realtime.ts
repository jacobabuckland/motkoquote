import {
  initialMachineState,
  step,
  type IntakeVariant,
  type MachineCommand,
  type MachineInput,
  type MachineState,
  type TimerId,
} from "@/lib/voice/intake-machine";
import { mergeSowToolDelta, type SowState } from "@/lib/schemas/sow";
import { RecordingBuffer } from "@/lib/voice/recording";

// VOICE-4: scripts a whole intake call against the pure machine, with no WebRTC,
// no React and no model. It plays BOTH ends: it feeds the machine what the
// Realtime server would send (response.created, transcripts, tool calls,
// response.done) and executes what the machine asks for (a response.create, a
// tool ack, a timer, a save), recording all of it so a test can assert on what
// was said and when.
//
//   const call = createFakeRealtime();
//   call.connect();
//   call.motkoSays("Alright, talk me through the job.");
//   call.contractorSays("Bathroom refit, fixed price six hundred.");
//   call.toolCall("update_sow", { pricing: { mode: "fixed", fixed_amount: 600 } });
//   call.settle();            // the save lands; the ack and the next ask follow
//
// The clock is virtual: `advance(ms)` moves it and fires any timer the machine
// has armed, in order, exactly as setTimeout would.

export type SpokenResponseEvent = { type: "response.done"; response: { output: unknown[] } };

export const spokenResponse = (): SpokenResponseEvent => ({
  type: "response.done",
  response: { output: [{ type: "message" }] },
});

export const silentToolResponse = (): SpokenResponseEvent => ({
  type: "response.done",
  response: { output: [{ type: "function_call" }] },
});

type PendingSave = { callId: string; current: SowState | null; delta: unknown };

export type FakeRealtime = ReturnType<typeof createFakeRealtime>;

export const createFakeRealtime = (
  options: { variant?: IntakeVariant; startAt?: number; sow?: SowState | null } = {},
) => {
  let state: MachineState = initialMachineState(options.variant ?? "v1");
  if (options.sow) state = { ...state, sow: options.sow };
  let now = options.startAt ?? 1_000_000;
  let channelOpen = true;
  let callSeq = 0;

  const log: MachineCommand[] = [];
  /** Every response.create the machine wrote, in order. */
  const sent: Array<{ instructions?: string; toolChoice?: "required" | "none" }> = [];
  const acks: Array<{ callId: string; output: unknown }> = [];
  const finishes: Array<Extract<MachineCommand, { type: "finish" }>["summary"]> = [];
  const errors: Array<Extract<MachineCommand, { type: "realtime_error" }>> = [];
  const pendingSaves: PendingSave[] = [];
  const timers = new Map<TimerId, number>();
  const uiTailSkipped: boolean[] = [];

  const run = (command: MachineCommand) => {
    log.push(command);
    switch (command.type) {
      case "send_response_create":
        sent.push({
          ...(command.instructions ? { instructions: command.instructions } : {}),
          ...(command.toolChoice ? { toolChoice: command.toolChoice } : {}),
        });
        break;
      case "send_tool_ack":
        acks.push({ callId: command.callId, output: command.output });
        break;
      case "persist_delta":
        pendingSaves.push({ callId: command.callId, current: command.current, delta: command.delta });
        break;
      case "start_timer":
        timers.set(command.id, now + command.ms);
        break;
      case "cancel_timer":
        timers.delete(command.id);
        break;
      case "finish":
        finishes.push(command.summary);
        break;
      case "realtime_error":
        errors.push(command);
        break;
      default:
        break;
    }
  };

  // Every input is also written down, so a scripted call can be saved as a
  // recording and replayed through another version of the machine.
  const recorder = new RecordingBuffer();

  const feed = (input: MachineInput) => {
    recorder.push(now, channelOpen, input);
    const result = step(state, input, { now, channelOpen });
    state = result.state;
    if (input.type === "response_done") uiTailSkipped.push(result.skipUiTail);
    for (const command of result.commands) run(command);
    return result;
  };

  return {
    feed,
    /** The call so far, as a Recording (src/lib/voice/recording.ts). */
    toRecording: (variant: IntakeVariant = options.variant ?? "v1") => recorder.toRecording(variant),
    get state() {
      return state;
    },
    get now() {
      return now;
    },
    sent,
    acks,
    finishes,
    errors,
    log,
    uiTailSkipped,

    /** The data channel opens: the machine starts the clock and asks for the opener. */
    connect() {
      feed({ type: "channel_opened" });
    },

    closeChannel() {
      channelOpen = false;
    },

    /** The server begins a response (its own auto-response or ours). */
    responseCreated() {
      feed({ type: "response_created" });
    },

    /** A spoken response, start to finish, with its transcript. */
    motkoSays(text: string) {
      feed({ type: "response_created" });
      feed({ type: "transcript", speaker: "assistant", text });
      feed({ type: "response_done", event: spokenResponse() });
    },

    /** A response that only made a tool call: response.done with no spoken item. */
    silentResponse() {
      feed({ type: "response_created" });
      feed({ type: "response_done", event: silentToolResponse() });
    },

    contractorSays(text: string) {
      feed({ type: "speech_started" });
      feed({ type: "transcript", speaker: "contractor", text });
    },

    /** The model calls a tool. For update_sow the save is pending until settle(). */
    toolCall(name: string, args: unknown = {}, callId = `call-${++callSeq}`) {
      feed({ type: "tool_call", name, callId, args: JSON.stringify(args) });
      return callId;
    },

    /** Lands every pending save with the real merge, as adapter.persistDelta would. */
    settle(options: { fail?: boolean } = {}) {
      while (pendingSaves.length > 0) {
        const save = pendingSaves.shift() as PendingSave;
        const sow = options.fail ? null : mergeSowToolDelta(state.sow ?? save.current, save.delta);
        feed({ type: "delta_persisted", callId: save.callId, sow });
      }
    },

    /** An update_sow, end to end: the call, then the save landing. */
    updateSow(delta: unknown) {
      const callId = this.toolCall("update_sow", delta);
      this.settle();
      return callId;
    },

    /** Moves the virtual clock and fires every timer that falls due, in order. */
    advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, at]) => at <= target)
          .sort((a, b) => a[1] - b[1])[0];
        if (!due) break;
        const [id, at] = due;
        timers.delete(id);
        now = at;
        feed({ type: "timer", id });
      }
      now = target;
    },

    timerArmed: (id: TimerId) => timers.has(id),

    instructionsSent: () => sent.map((request) => request.instructions ?? null),
  };
};
