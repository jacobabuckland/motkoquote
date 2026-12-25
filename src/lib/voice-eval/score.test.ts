import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EMPTY_SOW_STATE, mergeSowToolDelta } from "@/lib/schemas/sow";
import { parseScenario, type VoiceEvalScenario } from "./scenario";
import { classifyMisses, scoreRun, slotsAskedBy, summarise, type EvalRunRecord } from "./score";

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
  it("has the 12 originals and one style variant of each, with unique ids", () => {
    expect(scenarios.length).toBe(24);
    expect(scenarios.filter((s) => s.id.includes("--")).length).toBe(12);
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

  it("every scenario carries a job sheet, and a variant differs from its base only in style", () => {
    for (const s of scenarios) expect(s.sheet?.facts.length ?? 0).toBeGreaterThan(0);
    for (const v of scenarios.filter((x) => x.id.includes("--"))) {
      const base = scenarios.find((x) => x.id === v.id.split("--")[0]);
      expect(base).toBeDefined();
      expect(v.sheet).toEqual(base?.sheet);
      expect(v.style).not.toBe(base?.style);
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

describe("measurement faults (Stage 1 item 2)", () => {
  const sheeted = (lacks: string[]): VoiceEvalScenario =>
    parseScenario({
      id: "t",
      title: "t",
      basis: "t",
      opening: "hello",
      sheet: { facts: ["x"], lacks },
    });

  it("a slot the job sheet never held is not counted as missed", () => {
    const strict = scoreRun(sheeted([]), record());
    const lenient = scoreRun(sheeted(["agreed_costs"]), record());
    expect(strict.requiredSlotsOpen).toContain("agreed_costs");
    expect(lenient.requiredSlotsOpen).not.toContain("agreed_costs");
    // One fewer thing to miss, and one fewer thing to be asked: 1 of 5, not 1 of 6.
    expect(lenient.requiredSlotCompletion).toBeCloseTo(1 / 5, 5);
    expect(strict.requiredSlotCompletion).toBeCloseTo(1 / 6, 5);
  });

  it("is sendable only when nothing answerable is open, the name is held and the call was not cut off", () => {
    const full = mergeSowToolDelta(EMPTY_SOW_STATE, { customer_name: "Test Customer" });
    const everything = sheeted([
      "crew",
      "duration",
      "materials_supply",
      "material_prices",
      "working_dates",
      "agreed_costs",
    ]);
    expect(scoreRun(everything, record({ finalSow: full })).sendable).toBe(true);
    expect(scoreRun(everything, record({ finalSow: full, endedReason: "cap_questions" })).sendable).toBe(false);
    expect(scoreRun(everything, record()).sendable).toBe(false); // no name
    expect(scoreRun(sheeted([]), record({ finalSow: full })).sendable).toBe(false); // slots open
  });

  it("the name counts as volunteered only if said before Motko asked for it", () => {
    const s = parseScenario({
      id: "t",
      title: "t",
      basis: "t",
      opening: "hello",
      sheet: { facts: ["x"], customerName: "Test Customer" },
    });
    const early = record({
      turns: [
        { speaker: "contractor", text: "Quote for Test Customer please.", sowAtTurn: null },
        { speaker: "assistant", text: "Who's this quote for?", sowAtTurn: EMPTY_SOW_STATE },
      ],
    });
    const late = record({
      turns: [
        { speaker: "assistant", text: "Who's this quote for?", sowAtTurn: EMPTY_SOW_STATE },
        { speaker: "contractor", text: "Test Customer.", sowAtTurn: null },
      ],
    });
    expect(scoreRun(s, early).customerNameVolunteered).toBe(true);
    expect(scoreRun(s, late).customerNameVolunteered).toBe(false);
  });
});

describe("miss classification (Stage 1 item 3)", () => {
  const sc = parseScenario({
    id: "t",
    title: "t",
    basis: "t",
    opening: "hello",
    sheet: { facts: ["x"], lacks: ["material_prices", "agreed_costs"] },
  });
  const asked = (text: string): EvalRunRecord["turns"] => [
    { speaker: "assistant", text, sowAtTurn: EMPTY_SOW_STATE },
  ];

  it("names the first cause that applies, in the order the brief fixes", () => {
    const run = record({
      turns: asked("Who's on the job with you, just you?"),
      toolCalls: [{ name: "update_sow", rejectedKeys: ["labour_plan"] }],
    });
    const result = Object.fromEntries(
      classifyMisses(sc, run, ["material_prices", "materials_supply", "crew", "working_dates"]).map((m) => [
        m.slot,
        m.cause,
      ]),
    );
    expect(result).toEqual({
      material_prices: "persona_never_gave", // the sheet never held it
      materials_supply: "never_asked", // nobody asked
      crew: "extracted_but_rejected", // asked, and the field was refused
      working_dates: "never_asked",
    });
  });

  it("a slot asked with nothing refused is asked-but-not-extracted", () => {
    const run = record({ turns: asked("Who's supplying the materials?") });
    expect(classifyMisses(sc, run, ["materials_supply"])).toEqual([
      { slot: "materials_supply", cause: "asked_not_extracted" },
    ]);
  });

  it("a rejected declined_slots field costs the slot it was meant to close", () => {
    const run = record({
      requiredSlotsAsked: ["working_dates"],
      toolCalls: [{ name: "update_sow", rejectedKeys: ["declined_slots"] }],
    });
    expect(classifyMisses(sc, run, ["working_dates"])[0]?.cause).toBe("extracted_but_rejected");
  });

  it("the summary counts causes", () => {
    const run = record({ turns: asked("Who's supplying the materials?") });
    const summary = summarise([scoreRun(sc, run)]);
    expect(summary.missCauses.persona_never_gave).toBe(1);
    expect(summary.missCauses.asked_not_extracted).toBeGreaterThanOrEqual(1);
  });
});
