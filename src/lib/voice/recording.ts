import {
  initialMachineState,
  step,
  type IntakeVariant,
  type MachineCommand,
  type MachineInput,
  type MachineState,
} from "@/lib/voice/intake-machine";

// STAGE 3: recording and replaying a call.
//
// The intake machine is pure: its whole behaviour is a function of the stream of
// inputs it was fed and the clock reading it was fed them at. So a call is fully
// described by that stream, and replaying it through ANY version of the machine
// reproduces what that version would have done: which questions it asks, when it
// wraps, what it saves. Replay one recording through the old and the new machine
// and diff the commands, and "did this change break any call we have?" becomes a
// question with an answer.
//
// What is NOT recorded, because it is derived: the machine's commands. What is
// recorded: every input, the clock, and whether the channel was open. That is the
// shape written to voice_session_recordings.events (migration 89).

export type RecordedEvent = { at: number; channelOpen: boolean; input: MachineInput };

export type Recording = {
  variant: IntakeVariant;
  startedAt: number;
  events: RecordedEvent[];
};

export type TraceStep = {
  index: number;
  inputType: string;
  commands: MachineCommand[];
};

export type ReplayTrace = {
  variant: IntakeVariant;
  steps: TraceStep[];
  finish: { reason: string; customerNameAsked: boolean; questionsAsked: number } | null;
  finalSow: MachineState["sow"];
};

export const replayRecording = (recording: Recording): ReplayTrace => {
  let state = initialMachineState(recording.variant);
  const steps: TraceStep[] = [];
  let finish: ReplayTrace["finish"] = null;
  recording.events.forEach((event, index) => {
    const result = step(state, event.input, { now: event.at, channelOpen: event.channelOpen });
    state = result.state;
    steps.push({ index, inputType: event.input.type, commands: result.commands });
    for (const cmd of result.commands) {
      if (cmd.type === "finish" && !finish) {
        finish = {
          reason: cmd.summary.reason,
          customerNameAsked: cmd.summary.customerNameAsked,
          questionsAsked: cmd.summary.questionsAsked,
        };
      }
    }
  });
  return { variant: recording.variant, steps, finish, finalSow: state.sow };
};

// ---------------------------------------------------------------------------
// Diffing two traces of the same recording.
// ---------------------------------------------------------------------------

export type DiffKind =
  | "same"
  | "ask_text" // the same command with different wording: expected when a prompt changes
  | "command_added"
  | "command_removed"
  | "command_changed" // same slot in the sequence, a different kind of thing
  | "finish_changed"; // the call ends differently, or not at all

export type TraceDifference = {
  kind: Exclude<DiffKind, "same">;
  index: number | null; // the input it happened at; null for the end of the call
  inputType: string | null;
  detail: string;
};

// The commands that matter for behaviour, with the volatile parts removed: free
// text an instruction carries is compared separately so a re-worded ask is
// reported as `ask_text`, not as a changed command.
const shape = (cmd: MachineCommand): string => {
  switch (cmd.type) {
    case "send_response_create":
      return `send_response_create:${cmd.toolChoice ?? "auto"}`;
    case "persist_delta":
      return `persist_delta:${cmd.attempt ?? 1}`;
    case "start_timer":
      return `start_timer:${cmd.id}:${cmd.ms}`;
    case "cancel_timer":
      return `cancel_timer:${cmd.id}`;
    case "finish":
      return `finish:${cmd.summary.reason}`;
    case "send_tool_ack":
      return "send_tool_ack";
    default:
      return cmd.type;
  }
};

const textOf = (cmd: MachineCommand): string | null =>
  cmd.type === "send_response_create" ? (cmd.instructions ?? null) : null;

// Commands that only drive the UI. A change in them is not a change in what the
// call does to the contractor, so it is not diffed.
const UI_ONLY = new Set(["set_sow", "set_phase", "set_active_question", "set_ask", "record_first_name", "record_person"]);

export const diffTraces = (before: ReplayTrace, after: ReplayTrace): TraceDifference[] => {
  const out: TraceDifference[] = [];
  const count = Math.max(before.steps.length, after.steps.length);
  for (let i = 0; i < count; i += 1) {
    const a = (before.steps[i]?.commands ?? []).filter((c) => !UI_ONLY.has(c.type));
    const b = (after.steps[i]?.commands ?? []).filter((c) => !UI_ONLY.has(c.type));
    const inputType = before.steps[i]?.inputType ?? after.steps[i]?.inputType ?? null;
    const sa = a.map(shape);
    const sb = b.map(shape);
    if (sa.join("|") !== sb.join("|")) {
      const removed = sa.filter((s) => !sb.includes(s));
      const added = sb.filter((s) => !sa.includes(s));
      if (removed.length > 0 && added.length === 0) {
        out.push({ kind: "command_removed", index: i, inputType, detail: `no longer: ${removed.join(", ")}` });
      } else if (added.length > 0 && removed.length === 0) {
        out.push({ kind: "command_added", index: i, inputType, detail: `now also: ${added.join(", ")}` });
      } else {
        out.push({
          kind: "command_changed",
          index: i,
          inputType,
          detail: `was [${sa.join(", ")}], now [${sb.join(", ")}]`,
        });
      }
      continue;
    }
    // Same commands: was the wording of an instruction changed?
    for (let k = 0; k < a.length; k += 1) {
      const ta = textOf(a[k]!);
      const tb = textOf(b[k]!);
      if (ta !== tb) {
        out.push({ kind: "ask_text", index: i, inputType, detail: "an instruction was re-worded" });
        break;
      }
    }
  }
  const fa = before.finish;
  const fb = after.finish;
  if ((fa?.reason ?? null) !== (fb?.reason ?? null) || (fa?.customerNameAsked ?? null) !== (fb?.customerNameAsked ?? null)) {
    out.push({
      kind: "finish_changed",
      index: null,
      inputType: null,
      detail:
        `ended ${fa ? `"${fa.reason}", name ${fa.customerNameAsked ? "asked" : "not asked"}` : "never"}` +
        ` -> ${fb ? `"${fb.reason}", name ${fb.customerNameAsked ? "asked" : "not asked"}` : "never"}`,
    });
  }
  return out;
};

// Differences a prompt or wording change is EXPECTED to cause, and so does not
// block a merge on its own. Everything else is "unexplained" until a person says
// otherwise (docs/rebuild/BRIEF.md, Stage 3.3).
export const EXPECTED_KINDS: ReadonlySet<TraceDifference["kind"]> = new Set(["ask_text"]);

export const unexplained = (diffs: TraceDifference[]): TraceDifference[] =>
  diffs.filter((d) => !EXPECTED_KINDS.has(d.kind));

// What the adapter holds while a call runs: every input it feeds the machine,
// stamped with the clock and the channel state at that moment.
export class RecordingBuffer {
  private events: RecordedEvent[] = [];

  push(at: number, channelOpen: boolean, input: MachineInput): void {
    this.events.push({ at, channelOpen, input });
  }

  toRecording(variant: IntakeVariant): Recording {
    return { variant, startedAt: this.events[0]?.at ?? 0, events: [...this.events] };
  }
}
