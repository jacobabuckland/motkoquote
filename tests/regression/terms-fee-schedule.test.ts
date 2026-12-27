/**
 * The contractor terms must state the fee the app actually charges.
 *
 * This is the check whose absence let `src/app/terms/page.tsx` publish the
 * retired marginal ladder — "0.3% of the first £5,000, 0.2% of the next
 * £5,000, and 0.15% above £10,000, with a £2.00 minimum and no maximum" — with
 * every clause of it false. The page already rendered `REVERSAL_CLAUSE` from a
 * constant so the reversal RULES could not drift from `planSettlementReversal`.
 * The PRICE was typed into the JSX by hand and held to nothing at all, which is
 * the one number in the document a contractor would dispute.
 *
 * FEE-9 exists because /pricing published a price the code did not charge. The
 * same defect in the contractual document is worse, not equivalent, because
 * marketing copy is a claim and this is a term.
 *
 * So: the sentence is derived from `motkoFeePennies`, and this holds the
 * derivation to the function rather than to the words. It fails on a reprice
 * that does not carry the terms with it.
 */

import { describe, expect, it } from "vitest";

import { FEE_FIXED_TENTHS, motkoFeePennies } from "@/lib/motko-fee";
import {
  FEE_FIXED_EXACT,
  FEE_SCHEDULE_SENTENCE,
  NO_MONTHLY_CHARGE_SENTENCE,
} from "@/lib/pricing-facts";

describe("the terms state the fee the app charges", () => {
  it("says there is no maximum, and the function really has none", () => {
    expect(FEE_SCHEDULE_SENTENCE).toMatch(/no maximum/i);
    expect(FEE_SCHEDULE_SENTENCE).not.toMatch(/never more than/i);
    expect(FEE_SCHEDULE_SENTENCE).not.toContain("£9.90");

    // Not merely that the words appear — that they are true. Each step up in
    // the payment costs more, all the way out past anything a trade will take.
    let previous = 0;
    for (const pennies of [96_000, 100_000, 1_000_000, 100_000_000]) {
      const fee = motkoFeePennies(pennies, 0);
      expect(fee).toBeGreaterThan(previous);
      previous = fee;
    }
  });

  it("says the fee is on the payment excluding VAT", () => {
    expect(FEE_SCHEDULE_SENTENCE).toMatch(/excluding VAT/i);
  });

  it("states the fixed component EXACTLY, not the rounded marketing figure", () => {
    // Decided 7 Sep 2026 (Jacob): exact in the terms, rounded on the site. The
    // terms are what a contractor quotes back in a dispute, and "you said 40p"
    // is a worse conversation than an ugly number.
    expect(FEE_FIXED_EXACT).toBe("39.6p");
    expect(FEE_SCHEDULE_SENTENCE).toContain("39.6p");
    expect(FEE_SCHEDULE_SENTENCE).not.toContain("40p");
    expect(FEE_FIXED_TENTHS).toBe(396);
  });

  it("states a rate that produces the fee the function produces ", () => {
    expect(FEE_SCHEDULE_SENTENCE).toContain("0.99%");

    // Read the sentence as arithmetic and check it against the function, at a
    // value. This is what a contractor
    // would do to verify a charge, so it is what the test does.
    const jobPennies = 50_000; // £500
    const stated = Math.round((jobPennies * 0.99) / 100 + FEE_FIXED_TENTHS / 10);

    expect(stated).toBe(motkoFeePennies(jobPennies, 0));
  });

  it("does not describe the retired ladder in any form", () => {
    // Each of these was in the sentence this replaces, and each is now false.
    //
    // Not the bare word "band": the replacement says "no banding", and matching
    // a substring of the copy that DENIES the retired claim is the over-match
    // AGENTS.md warns about — it would fail precisely when the wording is right.
    // So the retired phrase is matched whole.
    for (const retired of [
      "0.3%",
      "0.2%",
      "0.15%",
      "£2.00 minimum",
      "falls inside its band",
    ]) {
      expect(FEE_SCHEDULE_SENTENCE).not.toContain(retired);
    }
  });

  it("calls it the transaction fee, not the service fee", () => {
    expect(FEE_SCHEDULE_SENTENCE).toContain("transaction fee");
    expect(FEE_SCHEDULE_SENTENCE.toLowerCase()).not.toContain("service fee");
  });
});

describe("the terms say there is no subscription", () => {
  it("says there is no monthly charge and that the transaction fee is the only one", () => {
    expect(NO_MONTHLY_CHARGE_SENTENCE).toMatch(/no monthly charge/i);
    expect(NO_MONTHLY_CHARGE_SENTENCE).toMatch(/transaction fee/i);
  });

  it("names no subscription price", () => {
    expect(NO_MONTHLY_CHARGE_SENTENCE).not.toMatch(/£\s?\d/);
  });
});
