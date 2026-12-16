import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EMPTY_SOW_STATE, mergeSowToolDelta } from "@/lib/schemas/sow";
import { parseScenario, type VoiceEvalScenario } from "./scenario";
import { scoreRun, slotsAskedBy, summarise, type EvalRunRecord } from "./score";

const dir = path.resolve(__dirname, "../../../tests/voice-evals/scenarios");
const scenarios = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => parseScenario(JSON.parse(readFileSync(path.join(dir, f), "utf8"))));

const base: VoiceEvalScenario = parseScenario({
  id: "t",
  title: "t",
  basis: "t",
  opening: "hello",
});

const record = (over: Partial<EvalRunRecord> = {}): EvalRunRecord => ({
  scenarioId: "t",
  turns: [],
  finalSow: EMPTY_SOW_STATE,
  endedReason: "slots",
  customerNameAsked: false,
  spokenQuestions: 4,
  requiredSlotsAsked: [],
  ...over,
});

describe("the scenario set", () => {
  it("has at least twelve scenarios, with unique ids", () => {
    expect(scenarios.length).toBeGreaterThanOrEqual(12);
    expect(new Set(scenarios.map((s) => s.id)).size).toBe(scenarios.length);
  });

  it("covers the cases the brief names", () => {
    const ids = scenarios.map((s) => s.id).join(" ");
    for (const wanted of [
      "bathroom-fixed",
      "dayrate",
      "customer-supplies",
      "volunteers-every",
      "declines",
      "correction",
      "thats-it",
      "goodwill",
      "unknown-helper",
      "first-job",
      "name-in-first",
      "filler",
    ]) {
      expect(ids).toContain(wanted);
    }
  });

  it("every reply pattern is a valid regex", () => {
    for (const s of scenarios) {
      for (const r of s.replies) expect(() => new RegExp(r.when, "i")).not.toThrow();
    }
  });
});

describe("scoring", () => {
  it("an empty SoW leaves the scope slots open", () => {
    const metrics = scoreRun(base, record());
    expect(metrics.requiredSlotCompletion).toBeLessThan(0.5);
    expect(metrics.requiredSlotsOpen).toEqual(expect.arrayContaining(["crew", "working_dates"]));
  });

  it("a declined slot counts as answered, not as a gap", () => {
    const declining = { ...base, declines: ["dates" as const] };
    const open = scoreRun(base, record());
    const declined = scoreRun(declining, record());
    expect(declined.requiredSlotCompletion).toBeGreaterThan(open.requiredSlotCompletion);
  });

  it("a cap ending is reported", () => {
    expect(scoreRun(base, record({ endedReason: "cap_questions" })).endedOnCap).toBe(true);
    expect(scoreRun(base, record({ endedReason: "user" })).endedOnCap).toBe(false);
  });

  it("asking for the name once it is on the SoW counts as a wasted question", () => {
    const withName = mergeSowToolDelta(EMPTY_SOW_STATE, { customer_name: "Test Customer" });
    const metrics = scoreRun(
      base,
      record({
        turns: [
          { speaker: "assistant", text: "Who's this quote for?", sowAtTurn: withName },
          { speaker: "assistant", text: "Who's this quote for?", sowAtTurn: EMPTY_SOW_STATE },
        ],
      }),
    );
    expect(metrics.questionsForAnsweredSlots).toBe(1);
  });

  it("recognises the slot a question is about, and needs a question mark", () => {
    expect(slotsAskedBy("Is it a fixed price or a day rate?")).toContain("pricing");
    expect(slotsAskedBy("Who's supplying the materials?")).toContain("materials");
    expect(slotsAskedBy("It's a fixed price job.")).toEqual([]);
  });

  it("the name rate is taken over runs where the name was not volunteered", () => {
    const volunteering = { ...base, volunteers: ["name" as const] };
    const m1 = scoreRun(volunteering, record({ customerNameAsked: false }));
    const m2 = scoreRun(base, record({ customerNameAsked: true }));
    expect(summarise([m1, m2]).customerNameAskedRate).toBe(1);
  });
});
