import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyPricingMode } from "@/lib/pricing-mode";
import { computeQuoteTotals } from "@/lib/quote-math";
import type { LineItem } from "@/lib/schemas/job";
import { EMPTY_SOW_STATE, type SowState } from "@/lib/schemas/sow";

// T2 (continued): a fixed price absorbs the materials. When the contractor gives
// one number for the job, the quote carries that number and nothing the drafting
// itemised underneath it: no material, no labour, no markup leaks into the total.
// Only the provisional sums, which price separately by design, add to it.

const RUNS = Number(process.env.PROP_RUNS ?? 10_000);
const SEED = process.env.PROP_SEED ? Number(process.env.PROP_SEED) : 20261216;
const params = { numRuns: RUNS, seed: SEED, verbose: 0 } as const;

const CATEGORIES = ["labour", "materials", "other"] as const;

const lineArb: fc.Arbitrary<LineItem> = fc
  .record({
    category: fc.constantFrom(...CATEGORIES),
    quantity: fc.integer({ min: 1, max: 200 }).map((n) => n / 10),
    pricePence: fc.integer({ min: 1, max: 500_000 }),
    people: fc.integer({ min: 1, max: 4 }),
    provisional: fc.boolean(),
  })
  .map(
    (r): LineItem => ({
      description: `Line ${r.category}`,
      category: r.category,
      quantity: r.quantity,
      unit: "each",
      unit_price: r.pricePence / 100,
      multiplier: 1,
      people_count: r.people,
      overtime: false,
      assumed: false,
      assumption_note: undefined,
      ...(r.provisional ? { provisional: true } : {}),
    }),
  );

const fixedSow = (fixedPence: number): Pick<SowState, "pricing" | "job_type"> => ({
  job_type: "Bathroom refit",
  pricing: { ...(EMPTY_SOW_STATE.pricing ?? {}), mode: "fixed", fixed_amount: fixedPence / 100 } as SowState["pricing"],
});

const pence = (pounds: number): number => Math.round(pounds * 100);

describe("a fixed price absorbs everything but the provisional sums", () => {
  it("the subtotal is the fixed amount plus the provisional lines, whatever was itemised", () => {
    fc.assert(
      fc.property(
        fc.array(lineArb, { minLength: 0, maxLength: 12 }),
        fc.integer({ min: 100, max: 5_000_000 }),
        (itemised, fixedPence) => {
          const lines = applyPricingMode(itemised, fixedSow(fixedPence));
          const provisional = lines.filter((l) => l.provisional === true);
          const works = lines.filter((l) => l.provisional !== true);

          // Exactly one works line, at exactly the stated price.
          expect(works).toHaveLength(1);
          expect(pence(works[0]!.unit_price * works[0]!.quantity)).toBe(fixedPence);

          // Every provisional sum survives untouched, and nothing else is added.
          expect(provisional).toEqual(itemised.filter((l) => l.provisional === true));

          const expected =
            fixedPence + provisional.reduce((sum, l) => sum + pence(computeQuoteTotals([l], false).subtotal), 0);
          expect(pence(computeQuoteTotals(lines, false).subtotal)).toBe(expected);
        },
      ),
      params,
    );
  });

  it("no itemised material or labour amount appears anywhere in the result", () => {
    fc.assert(
      fc.property(fc.array(lineArb, { minLength: 1, maxLength: 12 }), fc.integer({ min: 100, max: 5_000_000 }), (itemised, fixedPence) => {
        const lines = applyPricingMode(itemised, fixedSow(fixedPence));
        const defined = itemised.filter((l) => l.provisional !== true);
        for (const original of defined) {
          // A defined line is gone: it is not one of the lines the quote carries.
          expect(lines.some((l) => l === original)).toBe(false);
        }
      }),
      params,
    );
  });
});
