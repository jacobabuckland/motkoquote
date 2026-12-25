import { describe, expect, it } from "vitest";
import {
  initialMachineState,
  step,
  UNCONFIRMED_GRACE_MS,
  type MachineCommand,
  type MachineInput,
  type MachineState,
} from "@/lib/voice/intake-machine";

// Counterexamples the event-ordering search (tests/properties) found, each pinned
// as the shortest ordering that reproduces it.

const creates = (commands: MachineCommand[]) =>
  commands.filter((c) => c.type === "send_response_create");

const drive = (inputs: Array<{ at: number; input: MachineInput }>) => {
  let state: MachineState = initialMachineState("v2");
  const sent: Array<{ at: number; toolChoice?: string }> = [];
  for (const { at, input } of inputs) {
    const result = step(state, input, { now: at, channelOpen: true });
    state = result.state;
    for (const c of creates(result.commands)) {
      sent.push({ at, ...("toolChoice" in c && c.toolChoice ? { toolChoice: c.toolChoice } : {}) });
    }
  }
  return { state, sent };
};

const spoken = { type: "response.done", response: { output: [{ type: "message" }] } };

describe("v2: the contractor speaks before the opening response is confirmed", () => {
  const openingThenSpeech = [
    { at: 1000, input: { type: "channel_opened" } as MachineInput },
    { at: 1400, input: { type: "speech_started" } as MachineInput },
    {
      at: 1500,
      input: { type: "transcript", speaker: "contractor", text: "Bathroom refit, fixed price six hundred." } as MachineInput,
    },
  ];

  it("sends no second response.create beside the unconfirmed opening", () => {
    const { sent } = drive(openingThenSpeech);
    expect(sent).toHaveLength(1); // the opening only
  });

  it("sends the extraction once the opening has been confirmed and has finished", () => {
    const { sent } = drive([
      ...openingThenSpeech,
      { at: 1700, input: { type: "response_created" } },
      { at: 3000, input: { type: "response_done", event: spoken } },
    ]);
    expect(sent.map((s) => s.toolChoice ?? "opening")).toEqual(["opening", "required"]);
  });

  it("does not wait for ever on a create that was lost", () => {
    const { sent } = drive([
      ...openingThenSpeech,
      // The opening is never confirmed. A later contractor turn, after the grace
      // period, lets the queued extraction through rather than stalling the call.
      { at: 1000 + UNCONFIRMED_GRACE_MS + 500, input: { type: "speech_started" } },
      {
        at: 1000 + UNCONFIRMED_GRACE_MS + 600,
        input: { type: "transcript", speaker: "contractor", text: "Hello?" },
      },
    ]);
    expect(sent.length).toBeGreaterThanOrEqual(2);
  });
});
