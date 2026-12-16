import { describe, expect, it } from "vitest";
import { EMPTY_SOW_STATE, mergeSowDelta, type SowState } from "@/lib/schemas/sow";
import { deltaForAnswer, openGaps, type GapAnswer, type GapId } from "./gaps";

const scoped = (extra: Parameters<typeof mergeSowDelta>[1] = {}): SowState =>
  mergeSowDelta(EMPTY_SOW_STATE, {
    job_type: "bathroom",
    rooms: [{ name: "Bathroom", work_items: ["Replace shower, sink and toilet"] }],
    materials_mentioned: ["shower unit", "sink", "toilet"],
    ...extra,
  });

const apply = (sow: SowState, answer: GapAnswer): SowState =>
  mergeSowDelta(sow, deltaForAnswer(answer, sow));

describe("openGaps", () => {
  it("lists every required card, name first, for a call that said only the scope", () => {
    expect(openGaps(scoped())).toEqual<GapId[]>([
      "customer_name",
      "duration",
      "crew",
      "materials_supply",
      "material_prices",
      "working_dates",
    ]);
  });

  it("shows nothing for slots the contractor already answered out loud", () => {
    const sow = scoped({
      customer_name: "Test Customer",
      pricing: { mode: "fixed", fixed_amount: 600 },
      labour_plan: { people_count: 1, crew_description: "just me", working_dates: "26th to 29th" },
      materials_supply: { responsibility: "contractor", contractor_supplied: ["shower unit"] },
    });
    expect(openGaps(sow)).toEqual([]);
  });

  it("does not offer optional slots (deadline, deposit) as cards", () => {
    expect(openGaps(scoped())).not.toContain("deadline");
    expect(openGaps(scoped())).not.toContain("agreed_costs");
  });

  it("hides the material-prices card when the job is fixed price", () => {
    expect(openGaps(scoped({ pricing: { mode: "fixed", fixed_amount: 600 } }))).not.toContain(
      "material_prices",
    );
  });
});

describe("every answer closes exactly its own card", () => {
  const cases: Array<[string, GapAnswer, GapId]> = [
    ["a name", { gap: "customer_name", name: "  Test Customer " }, "customer_name"],
    ["day rate with days", { gap: "duration", mode: "days", days: 3 }, "duration"],
    ["a fixed price", { gap: "duration", mode: "fixed", amount: 600 }, "duration"],
    ["work it out", { gap: "duration", mode: "calculated" }, "duration"],
    ["just me", { gap: "crew", people: 1 }, "crew"],
    [
      "more people",
      { gap: "crew", people: 2, description: "me and a labourer" },
      "crew",
    ],
    ["materials: me", { gap: "materials_supply", responsibility: "contractor" }, "materials_supply"],
    ["materials: customer", { gap: "materials_supply", responsibility: "customer" }, "materials_supply"],
    ["materials: split", { gap: "materials_supply", responsibility: "split" }, "materials_supply"],
    ["dates", { gap: "working_dates", dates: "26th to 29th December" }, "working_dates"],
    ["prices later", { gap: "material_prices" }, "material_prices"],
  ];

  for (const [label, answer, closes] of cases) {
    it(label, () => {
      const before = scoped();
      const after = apply(before, answer);
      const wasOpen = openGaps(before);
      const nowOpen = openGaps(after);
      expect(wasOpen).toContain(closes);
      expect(nowOpen).not.toContain(closes);
      // and it opens no card that was not already open
      expect(nowOpen).toEqual(wasOpen.filter((id) => id !== closes && nowOpen.includes(id)));
    });
  }
});

describe("what a tap writes", () => {
  it("trims the customer name", () => {
    expect(apply(scoped(), { gap: "customer_name", name: "  Test Customer " }).customer_name).toBe(
      "Test Customer",
    );
  });

  it("a fixed price lands as fixed_amount in fixed mode, the contractor's own figure", () => {
    const sow = apply(scoped(), { gap: "duration", mode: "fixed", amount: 600 });
    expect(sow.pricing).toEqual({ mode: "fixed", fixed_amount: 600 });
  });

  it("'Just me' records one person", () => {
    const sow = apply(scoped(), { gap: "crew", people: 1 });
    expect(sow.labour_plan?.people_count).toBe(1);
    expect(sow.labour_plan?.crew_description).toBe("just me");
  });

  it("materials: customer files the named materials under the customer", () => {
    const sow = apply(scoped(), { gap: "materials_supply", responsibility: "customer" });
    expect(sow.materials_supply?.responsibility).toBe("customer");
    expect(sow.materials_supply?.customer_supplied).toEqual(["shower unit", "sink", "toilet"]);
    expect(sow.materials_supply?.contractor_supplied).toEqual([]);
  });

  it("'later' is recorded as declined, not as an answer", () => {
    const sow = apply(scoped(), { gap: "working_dates", later: true });
    expect(sow.declined_slots).toContain("working_dates");
    expect(sow.labour_plan?.working_dates ?? null).toBeNull();
  });

  it("never invents a figure: 'work it out' sets no fixed amount or day count", () => {
    const sow = apply(scoped(), { gap: "duration", mode: "calculated" });
    expect(sow.pricing?.fixed_amount ?? null).toBeNull();
    expect(sow.labour_plan?.duration_days ?? null).toBeNull();
  });
});
