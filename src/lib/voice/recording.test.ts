import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createFakeRealtime } from "../../../tests/helpers/fake-realtime";
import {
  diffTraces,
  RecordingBuffer,
  replayRecording,
  unexplained,
  type Recording,
  type ReplayTrace,
} from "./recording";

const spokenDone = { type: "response.done", response: { output: [{ type: "message" }] } };

const sampleDir = path.resolve(__dirname, "../../../tests/replay/recordings");
const samples = readdirSync(sampleDir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => ({ name: f, recording: JSON.parse(readFileSync(path.join(sampleDir, f), "utf8")) as Recording }));

describe("recording and replaying a call", () => {
  it("a replay reproduces what the live machine did, command for command", () => {
    const call = createFakeRealtime({ variant: "v2" });
    call.connect();
    call.motkoSays("Alright, tell me about the job.");
    call.contractorSays("Bathroom refit, fixed price six hundred.");
    call.silentResponse();
    call.updateSow({ job_type: "Bathroom refit" });
    const live = call.log.map((c) => c.type);
    const replayed = replayRecording(call.toRecording()).steps.flatMap((s) => s.commands.map((c) => c.type));
    expect(replayed).toEqual(live);
  });

  it("survives a round trip through JSON, which is how it is stored", () => {
    const buffer = new RecordingBuffer();
    buffer.push(1000, true, { type: "channel_opened" });
    buffer.push(1400, true, { type: "response_created" });
    buffer.push(2000, true, { type: "response_done", event: spokenDone });
    const stored = JSON.parse(JSON.stringify(buffer.toRecording("v2"))) as Recording;
    expect(replayRecording(stored)).toEqual(replayRecording(buffer.toRecording("v2")));
  });

  it("the same recording through the same machine is identical", () => {
    for (const { recording } of samples) {
      expect(diffTraces(replayRecording(recording), replayRecording(recording))).toEqual([]);
    }
  });

  it("every committed sample replays", () => {
    expect(samples.length).toBeGreaterThanOrEqual(3);
    for (const { name, recording } of samples) {
      const trace = replayRecording(recording);
      expect(trace.steps.length, name).toBe(recording.events.length);
    }
  });
});

describe("diffing two traces", () => {
  const trace = (steps: ReplayTrace["steps"], finish: ReplayTrace["finish"] = null): ReplayTrace => ({
    variant: "v2",
    steps,
    finish,
    finalSow: null,
  });
  const create = (instructions?: string, toolChoice?: "required" | "none") =>
    ({ type: "send_response_create", ...(instructions ? { instructions } : {}), ...(toolChoice ? { toolChoice } : {}) }) as const;

  it("a re-worded ask is expected, not a regression", () => {
    const a = trace([{ index: 0, inputType: "transcript", commands: [create("Who is this for?", "none")] }]);
    const b = trace([{ index: 0, inputType: "transcript", commands: [create("What is the customer's name?", "none")] }]);
    const diffs = diffTraces(a, b);
    expect(diffs.map((d) => d.kind)).toEqual(["ask_text"]);
    expect(unexplained(diffs)).toEqual([]);
  });

  it("a command that disappears, appears or changes is unexplained", () => {
    const base = trace([{ index: 0, inputType: "transcript", commands: [create(undefined, "required")] }]);
    const gone = trace([{ index: 0, inputType: "transcript", commands: [] }]);
    const added = trace([
      { index: 0, inputType: "transcript", commands: [create(undefined, "required"), { type: "persist_delta", callId: "c", current: null, delta: {} }] },
    ]);
    const changed = trace([{ index: 0, inputType: "transcript", commands: [create(undefined, "none")] }]);
    expect(diffTraces(base, gone)[0]?.kind).toBe("command_removed");
    expect(diffTraces(base, added)[0]?.kind).toBe("command_added");
    expect(diffTraces(base, changed)[0]?.kind).toBe("command_changed");
    for (const other of [gone, added, changed]) expect(unexplained(diffTraces(base, other)).length).toBe(1);
  });

  it("a call that now ends differently, or without the name, is reported at the end", () => {
    const ends = (reason: string, asked: boolean) =>
      trace([], { reason, customerNameAsked: asked, questionsAsked: 5 });
    expect(diffTraces(ends("slots", true), ends("slots", true))).toEqual([]);
    expect(diffTraces(ends("slots", true), ends("slots", false))[0]?.kind).toBe("finish_changed");
    expect(diffTraces(ends("slots", true), trace([]))[0]?.kind).toBe("finish_changed");
  });

  it("v1 and v2 replaying the same events differ, and the difference is found", () => {
    const { recording } = samples.find((s) => s.name === "v2-whole-call.json")!;
    const asV1 = replayRecording({ ...recording, variant: "v1" });
    const asV2 = replayRecording(recording);
    expect(unexplained(diffTraces(asV1, asV2)).length).toBeGreaterThan(0);
  });
});
