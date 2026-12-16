import { describe, expect, it } from "vitest";
import { buildJobIntakeInstructions, buildJobIntakeInstructionsV2 } from "./job-intake-prompt";

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

const cases = [
  {},
  { firstName: "Sam", trade: "Plumber", includeAccountTools: true },
  {
    firstName: "Sam",
    trade: "Electrician",
    includeAccountTools: true,
    isFirstJob: true,
    hasDayRate: false,
    teamMembers: [
      { name: "Dev", role: "Labourer", day_rate: 150 },
      { name: "Alex", role: "Apprentice", day_rate: 90 },
      { name: "Kim", role: "Plasterer", day_rate: 180 },
    ],
  },
];

describe("buildJobIntakeInstructionsV2", () => {
  it("is under 1,000 words for every personalisation", () => {
    for (const c of cases) expect(words(buildJobIntakeInstructionsV2(c))).toBeLessThan(1000);
  });

  it("is far shorter than the v1 prompt", () => {
    const v1 = words(buildJobIntakeInstructions(cases[1]));
    const v2 = words(buildJobIntakeInstructionsV2(cases[1]));
    expect(v2).toBeLessThan(v1 / 2);
  });

  it("keeps the rules that protect the quote", () => {
    const text = buildJobIntakeInstructionsV2(cases[1]);
    expect(text).toMatch(/Never invent a price/);
    expect(text).toMatch(/not an answer/);
    expect(text).toMatch(/declined_slots/);
    expect(text).toMatch(/removed_work_items/);
    expect(text).toMatch(/cannot subtract/);
    expect(text).toMatch(/not your decision|never end the call/i);
  });

  it("greets by name when known and never asks the contractor's own name", () => {
    expect(buildJobIntakeInstructionsV2(cases[1])).toContain("Sam");
    expect(buildJobIntakeInstructionsV2(cases[0])).toMatch(/Never ask the contractor their own name/);
  });

  it("asks for the day rate only when none is saved", () => {
    expect(buildJobIntakeInstructionsV2(cases[2])).toMatch(/what they charge for a day/);
    expect(buildJobIntakeInstructionsV2({ ...cases[2], hasDayRate: true })).not.toMatch(/charge for a day/);
  });
});
