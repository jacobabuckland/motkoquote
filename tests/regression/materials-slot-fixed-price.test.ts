// Eval finding (stage1-v2, 16 of 32 misses): "I'm supplying all the materials,
// it's in the six hundred" was extracted but the slot stayed open, because the
// slot also wanted a quantity — which a fixed price makes moot.
import { describe, expect, it } from "vitest";
import { getUnansweredChecklistQuestions, mergeSowDelta } from "@/lib/schemas/sow";

const materials = {
  contractor_supplied: [] as string[],
  customer_supplied: [] as string[],
  responsibility: "contractor" as const,
};

describe("materials supply slot under a fixed price", () => {
  it("is answered once responsibility is given on a fixed-price job", () => {
    const sow = mergeSowDelta(null, {
      pricing: { mode: "fixed", fixed_amount: 600 },
      materials_supply: materials,
    });
    expect(getUnansweredChecklistQuestions(sow)).not.toContain("materials_supply");
  });

  it("stays open on a day-rate job with no quantity", () => {
    const sow = mergeSowDelta(null, {
      pricing: { mode: "days", fixed_amount: null },
      materials_supply: materials,
    });
    expect(getUnansweredChecklistQuestions(sow)).toContain("materials_supply");
  });

  it("stays open when nobody said who supplies, even on a fixed price", () => {
    const sow = mergeSowDelta(null, {
      pricing: { mode: "fixed", fixed_amount: 600 },
    });
    expect(getUnansweredChecklistQuestions(sow)).toContain("materials_supply");
  });
});

describe("materials supply slot when the customer supplies", () => {
  it("is answered without a quantity", () => {
    const sow = mergeSowDelta(null, {
      pricing: { mode: "days", fixed_amount: null },
      materials_supply: { ...materials, responsibility: "customer" as const },
    });
    expect(getUnansweredChecklistQuestions(sow)).not.toContain("materials_supply");
  });
});
