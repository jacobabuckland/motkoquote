// Fixed-price jobs get no invented material lines and no contradictory warnings.
//
// QUOTE-1. Session 776fcf56 (15 Dec): a contractor said "It's a fixed price of
// GBP 600" for a bathroom refit. The quote was right -- one works line at GBP 600,
// GBP 720 with VAT -- and carried twelve "before you send" warnings, several of
// them wrong:
//
//   "Not on any line: you said GBP 600"      the only line on the quote
//   "Not priced: Shower unit ... guessed 500" there is no shower line
//   "Shower unit: No shower unit specified"   ditto
//
// THE CAUSE, confirmed: the compiler builds the quote ITEMISED and raises its
// warnings against those lines; applyPricingMode then collapses a fixed-price job
// into one works line, and nothing re-derived the warnings afterwards.
// UNATTACHED_STATED_PRICE_PREFIX and UNCONFIRMED_ESTIMATE_PREFIX are not in the
// reconciliation list withStatedPriceFlag strips, so they survived the collapse.
//
// THE SUBTLETY, and the reason this is not "silence everything on a fixed job":
// one of the twelve was RIGHT. The contractor's own day rate gives GBP 1,200 for
// three days and they fixed the job at GBP 600. That warning must survive.
//
// This file runs the fixture (fixtures/pipeline/scenario-4.ts, reconstructed from
// the real quote row, NOT recorded) through the deterministic stages, and asserts
// the REPRODUCTION before the fix: a fixture that did not reproduce the incident
// would pass against any code.

import { describe, expect, it } from "vitest";
import * as scenario from "../../fixtures/pipeline/scenario-4";
import { runDeterministicStages } from "../helpers/pipeline-deterministic";
import {
  UNATTACHED_STATED_PRICE_PREFIX,
  UNCONFIRMED_ESTIMATE_PREFIX,
  UNSOURCED_PRICE_FLAG,
  unattachedStatedPriceAmount,
  unattachedStatedPriceFlag,
  unconfirmedEstimateFlag,
  unconfirmedEstimateSubject,
} from "@/lib/compile-draft";
import {
  absorbedLineDescriptions,
  reportablePricingMismatches,
  withoutFlagsForAbsorbedLines,
} from "@/lib/fixed-price-flags";
import { withStatedPriceFlag } from "@/lib/stated-price-guard";
import { applyPricingMode } from "@/lib/pricing-mode";
import { EMPTY_SOW_STATE, type SowState } from "@/lib/schemas/sow";
import type { LineItem } from "@/lib/schemas/job";

const run = runDeterministicStages(scenario);

const matching = (flags: string[], pattern: RegExp) => flags.filter((flag) => pattern.test(flag));

describe("the fixture reproduces session 776fcf56", () => {
  it("extracts the one stated price", () => {
    expect(run.statedPrices.map((price) => price.amount)).toEqual(scenario.expectedStatedAmounts);
  });

  it("compiles to the production lines: labour at the day rate, three unpriced materials, an unpriced provisional", () => {
    const labour = run.compiledLines.find((line) => line.category === "labour")!;
    expect(labour.quantity).toBe(3);
    expect(labour.unit_price).toBe(400);

    const unpricedMaterials = run.compiledLines.filter(
      (line) => line.category === "materials" && line.unpriced === true,
    );
    expect(unpricedMaterials.map((line) => line.description)).toEqual([
      "Shower unit – contractor supplied",
      "Sink – contractor supplied",
      "Toilet – contractor supplied",
    ]);
  });

  it("raises the three pricing_mismatch events production recorded: 250, 100, 150", () => {
    expect(run.mismatches.map((mismatch) => mismatch.llm_value)).toEqual([250, 100, 150]);
  });

  it("raises production's flags 1 to 10, in order", () => {
    const raw = run.rawCompilerFlags;
    expect(raw).toHaveLength(10);
    expect(raw[0]).toMatch(/^Not on any line: you said £600\.00/);
    expect(raw.slice(1, 4).map((flag) => /^Not priced: "(Shower unit|Sink|Toilet) – contractor supplied"/.test(flag))).toEqual([true, true, true]);
    // The guessed figures, which only come out right with the test account's markup.
    expect(raw[1]).toContain("We would have guessed £500.00");
    expect(raw[2]).toContain("We would have guessed £200.00");
    expect(raw[3]).toContain("We would have guessed £300.00");
    expect(raw[4]).toMatch(/^Shower unit – contractor supplied: No shower unit specified/);
    expect(raw[5]).toMatch(/^Sink – contractor supplied: No sink specified/);
    expect(raw[6]).toMatch(/^Toilet – contractor supplied: No toilet specified/);
    expect(raw[9]).toBe(UNSOURCED_PRICE_FLAG);
  });

  it("showed the contractor twelve warnings before the fix", () => {
    expect(run.flagsBefore).toHaveLength(scenario.productionFlagCount);
  });

  it("charges GBP 600 + GBP 120 VAT = GBP 720, which is what production did", () => {
    expect(run.totals).toEqual(scenario.expectedTotals);
  });
});

describe("after the fix: a fixed-price quote warns only about what is true of it", () => {
  it("has exactly one priced line, at GBP 600", () => {
    const priced = run.activeLines.filter((line) => line.quantity * line.unit_price > 0);

    expect(priced).toHaveLength(1);
    expect(priced[0]?.unit_price).toBe(600);
  });

  it("totals GBP 720 including VAT", () => {
    expect(run.totals.total).toBe(720);
  });

  it('has no "Not on any line" warning: GBP 600 IS the line', () => {
    expect(matching(run.flags, /^Not on any line/)).toEqual([]);
  });

  it('has no "We would have guessed" and no "Not priced" for the shower, sink or toilet', () => {
    expect(matching(run.flags, /We would have guessed/)).toEqual([]);
    expect(matching(run.flags, /^Not priced/)).toEqual([]);
    expect(matching(run.flags, /Shower unit|Sink –|Toilet –/).filter((flag) => /^(Shower unit|Sink|Toilet)/.test(flag))).toEqual([]);
  });

  it("drops the model's per-line notes on the lines that were collapsed away", () => {
    expect(matching(run.flags, /No (shower unit|sink|toilet) specified in intake/)).toEqual([]);
  });

  it("emits no pricing_mismatch for them", () => {
    expect(run.reportableMismatches).toEqual([]);
  });

  // The warning that was RIGHT. Dropping it is what a blanket "no warnings on a
  // fixed job" would have done, and the contractor would have sent a quote half
  // what their own day rate gives for the same three days.
  it("KEEPS the warning that the fixed price is under the priced work", () => {
    const under = matching(run.flags, /^Fixed price is under the priced work/);

    expect(under).toHaveLength(1);
    expect(under[0]).toContain("£600.00");
    expect(under[0]).toContain("£1200.00");
  });

  it("keeps the missing customer details warning, which was also right", () => {
    expect(matching(run.flags, /^Missing customer details/)).toHaveLength(1);
  });

  it("keeps the unpriced provisional sum's blocking flag, since that line does survive", () => {
    // The collapse keeps provisional sums, and this one is unpriced.
    expect(run.flags).toContain(UNSOURCED_PRICE_FLAG);
  });

  it("keeps the model's free-text job-level notes, which have no subject to match", () => {
    expect(run.flags).toEqual(expect.arrayContaining(scenario.jobFlags));
  });

  it("went from twelve warnings to five", () => {
    expect(run.flags).toHaveLength(5);
  });
});

describe("the parsers read back exactly what their producers write", () => {
  // They live beside the producers so the two cannot drift; this is what makes a
  // reworded flag fail HERE instead of silently reappearing on every fixed quote.
  it.each([600, 0.5, 1234.56, 99999.99])("unattachedStatedPriceAmount(%d)", (amount) => {
    expect(unattachedStatedPriceAmount(unattachedStatedPriceFlag(amount, "it's a fixed price"))).toBe(amount);
  });

  it("unconfirmedEstimateSubject", () => {
    const flag = unconfirmedEstimateFlag("Shower unit – contractor supplied", 500, "item");
    expect(unconfirmedEstimateSubject(flag)).toBe("Shower unit – contractor supplied");
  });

  it("unconfirmedEstimateSubject survives a description that contains a quote mark", () => {
    const flag = unconfirmedEstimateFlag('14" soil pipe', 12, "length");
    expect(unconfirmedEstimateSubject(flag)).toBe('14" soil pipe');
  });

  it("are null for a flag of any other kind", () => {
    expect(unattachedStatedPriceAmount("Missing customer details: name")).toBeNull();
    expect(unconfirmedEstimateSubject("Missing customer details: name")).toBeNull();
    expect(unattachedStatedPriceAmount(`${UNATTACHED_STATED_PRICE_PREFIX}something else entirely`)).toBeNull();
    expect(unconfirmedEstimateSubject(`${UNCONFIRMED_ESTIMATE_PREFIX}no quote mark`)).toBeNull();
  });
});

const fixedSow = (amount: number | null, mode: "fixed" | "days" = "fixed"): SowState => ({
  ...EMPTY_SOW_STATE,
  pricing: { mode, fixed_amount: amount },
});

const line = (over: Partial<LineItem>): LineItem =>
  ({
    description: "Line",
    category: "materials",
    quantity: 1,
    unit: "item",
    unit_price: 0,
    multiplier: 1,
    people_count: 1,
    overtime: false,
    assumed: true,
    ...over,
  }) as LineItem;

describe("what the fix must leave alone", () => {
  const breakdown: LineItem[] = [
    line({ description: "Skim walls", category: "labour", unit_price: 300, unpriced: false, assumed: false }),
    line({ description: "Bags of finish", unpriced: true }),
    line({ description: "Allowance", category: "other", provisional: true, unpriced: true }),
  ];

  it("changes nothing on an itemised job", () => {
    const flags = [
      unattachedStatedPriceFlag(600, "six hundred"),
      unconfirmedEstimateFlag("Bags of finish", 40, "bag"),
      "Bags of finish: confirm the brand",
    ];
    const itemised = fixedSow(null, "days");

    expect(withoutFlagsForAbsorbedLines(flags, itemised, breakdown, breakdown)).toEqual(flags);
    expect(absorbedLineDescriptions(itemised, breakdown).size).toBe(0);
  });

  it("changes nothing when the mode is fixed but no amount was set", () => {
    expect(absorbedLineDescriptions(fixedSow(null), breakdown).size).toBe(0);
    expect(absorbedLineDescriptions(fixedSow(0), breakdown).size).toBe(0);
  });

  it("keeps a stated figure that is NOT the fixed price: it really did reach nothing", () => {
    const flags = [unattachedStatedPriceFlag(140, "and a hundred and forty for the radiator")];
    const sow = fixedSow(600);
    const lines = applyPricingMode(breakdown, sow, true);

    // Contains, not equals: the blocking flag is re-derived from the lines that
    // are left, and the unpriced provisional sum survives to earn it.
    expect(withoutFlagsForAbsorbedLines(flags, sow, lines, breakdown)).toContain(flags[0]);
  });

  it("keeps flags about a provisional sum, which survives the collapse", () => {
    const flags = [unconfirmedEstimateFlag("Allowance", 50, "sum"), "Allowance: check this"];
    const sow = fixedSow(600);
    const lines = applyPricingMode(breakdown, sow, true);

    expect(withoutFlagsForAbsorbedLines(flags, sow, lines, breakdown)).toEqual(
      expect.arrayContaining(flags),
    );
  });

  it("keeps a flag that merely starts with a collapsed line's name but has no colon", () => {
    const flags = ["Bags of finish are a wholesale item"];
    const sow = fixedSow(600);
    const lines = applyPricingMode(breakdown, sow, true);

    expect(withoutFlagsForAbsorbedLines(flags, sow, lines, breakdown)).toContain(flags[0]);
  });

  it("copes with a typed quote that has no SoW at all", () => {
    // withStatedPriceFlag is reached with a null SoW from the save path, and an
    // earlier version of its neighbour threw on exactly that (Sentry
    // JAVASCRIPT-NEXTJS-F, 13 Sep: HTTP 500 on every save of a typed quote).
    expect(() => withStatedPriceFlag(["x"], null, breakdown, breakdown)).not.toThrow();
    expect(withStatedPriceFlag(["x"], null, breakdown, breakdown)).toEqual(["x"]);
    expect(reportablePricingMismatches([{ description: "Bags of finish" }], null, breakdown)).toHaveLength(1);
  });

  it("does nothing without the breakdown, since the replaced lines exist only there", () => {
    const sow = fixedSow(600);
    const lines = applyPricingMode(breakdown, sow, true);
    const flags = [unattachedStatedPriceFlag(600, "six hundred")];

    expect(withStatedPriceFlag(flags, sow, lines)).toEqual(flags);
  });
});

describe("the send-blocking flag follows the lines that are left", () => {
  it("goes when nothing unpriced survives the collapse, and the quote can be sent", () => {
    const breakdown: LineItem[] = [
      line({ description: "Labour", category: "labour", unit_price: 200, unpriced: false, assumed: false }),
      line({ description: "Bags of finish", unpriced: true }),
    ];
    const sow = fixedSow(600);
    const lines = applyPricingMode(breakdown, sow, true);

    const flags = withStatedPriceFlag([UNSOURCED_PRICE_FLAG], sow, lines, breakdown);

    expect(flags).not.toContain(UNSOURCED_PRICE_FLAG);
  });

  it("stays when an unpriced provisional sum survives", () => {
    const breakdown: LineItem[] = [
      line({ description: "Labour", category: "labour", unit_price: 200, unpriced: false, assumed: false }),
      line({ description: "Allowance", category: "other", provisional: true, unpriced: true }),
    ];
    const sow = fixedSow(600);
    const lines = applyPricingMode(breakdown, sow, true);

    expect(withStatedPriceFlag([UNSOURCED_PRICE_FLAG], sow, lines, breakdown)).toContain(
      UNSOURCED_PRICE_FLAG,
    );
  });
});
