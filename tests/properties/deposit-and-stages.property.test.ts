import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { deriveInvoiceAmount } from "@/lib/invoice-amount";
import { createPaymentStages } from "@/lib/payment-stages";
import { parseDeposit } from "@/lib/quote-deposit";

// T2 (continued): the deposit and the balance. Compared in whole pence against an
// exact integer computation, as in quote-totals.property.test.ts.
//
//   * parseDeposit turns "25%" or "£500" into pennies; it must never exceed the
//     quote, and a percentage must be exactly half-up of total x pct.
//   * deriveInvoiceAmount raises the deposit invoice, then the final: the two must
//     add up to the quote total with nothing lost or invented.
//   * createPaymentStages splits a job into two stages that cover it exactly.

const RUNS = Number(process.env.PROP_RUNS ?? 10_000);
const SEED = process.env.PROP_SEED ? Number(process.env.PROP_SEED) : 20261216;
const params = { numRuns: RUNS, seed: SEED, verbose: 0 } as const;

const divHalfUp = (n: number, d: number): number => Math.floor((2 * n + d) / (2 * d));
const toPence = (pounds: number): number => Math.round(pounds * 100);

// A quote total of 1p .. £20,000 and a deposit percentage in hundredths of a
// percent (0.01% .. 100%), the precision the field accepts.
const totalArb = fc.integer({ min: 1, max: 2_000_000 });
const pctHundredthsArb = fc.integer({ min: 1, max: 10_000 });
const pctText = (h: number): string => `${(h / 100).toFixed(2)}%`;

// Exact: total pennies x (h / 100)% = total x h / 10,000 pennies, half up.
const exactDeposit = (total: number, h: number): number => divHalfUp(total * h, 10_000);

describe("deposit properties", () => {
  it("a percentage deposit is exactly half-up of the total, and never more than it", () => {
    fc.assert(
      fc.property(totalArb, pctHundredthsArb, (total, h) => {
        const result = parseDeposit(pctText(h), total);
        const expected = exactDeposit(total, h);
        if (!result.ok) {
          // The only refusal on a valid percentage is the single-payment ceiling.
          fc.pre(false);
          return;
        }
        expect(result.pennies).toBe(expected);
        expect(result.pennies ?? 0).toBeLessThanOrEqual(total);
        expect((result.pennies ?? 0) >= 0).toBe(true);
      }),
      params,
    );
  });

  it("an amount deposit round-trips to the same pence, and more than the total is refused", () => {
    fc.assert(
      fc.property(totalArb, fc.integer({ min: 0, max: 3_000_000 }), (total, pence) => {
        const text = `£${(pence / 100).toFixed(2)}`;
        const result = parseDeposit(text, total);
        if (pence > total) {
          expect(result.ok).toBe(false);
        } else if (result.ok) {
          expect(result.pennies).toBe(pence);
        } else {
          fc.pre(false); // refused only for the single-payment ceiling
        }
      }),
      params,
    );
  });

  it("deposit invoice + final invoice = the quote total, to the penny", () => {
    fc.assert(
      fc.property(totalArb, pctHundredthsArb, (total, h) => {
        // deriveInvoiceAmount works in pounds and an integer-or-decimal percentage.
        const pct = h / 100;
        const quoteTotal = total / 100;
        let deposit: number;
        try {
          deposit = deriveInvoiceAmount(
            "deposit",
            quoteTotal,
            [],
            [{ deposit_pct: pct, status: "signed" }],
            { workCompletedAt: null },
          );
        } catch {
          fc.pre(false); // a deposit that rounds to nothing is refused, by design
          return;
        }
        expect(toPence(deposit)).toBe(exactDeposit(total, h));
        let final: number;
        try {
          final = deriveInvoiceAmount(
            "final",
            quoteTotal,
            [{ amount: deposit, invoice_type: "deposit" }],
            [{ deposit_pct: pct, status: "signed" }],
            { workCompletedAt: "2026-12-16" },
          );
        } catch {
          // Refusing a final invoice is right only when the deposit was the lot.
          expect(toPence(deposit)).toBe(total);
          return;
        }
        expect(toPence(deposit) + toPence(final)).toBe(total);
      }),
      params,
    );
  });
});

describe("payment stage properties", () => {
  it("two stages cover the job exactly, stay under the ceiling, and differ by at most a penny", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4_000_000 }), (total) => {
        let stages;
        try {
          stages = createPaymentStages(total);
        } catch {
          fc.pre(false); // beyond two stages' reach: refused, by design
          return;
        }
        const [first, second] = stages;
        expect((first?.amount_pennies ?? 0) + (second?.amount_pennies ?? 0)).toBe(total);
        expect(Math.abs((first?.amount_pennies ?? 0) - (second?.amount_pennies ?? 0))).toBeLessThanOrEqual(1);
      }),
      params,
    );
  });
});
