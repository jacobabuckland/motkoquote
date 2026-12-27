import { describe, expect, it } from "vitest";
import {
  feeWouldSwallowPayment,
  splitFeeVat,
  motkoFeePennies,
  waiverSplit,
} from "@/lib/motko-fee";

describe("motkoFeePennies — 0.99% + 39.6p, no cap", () => {
  it("waives the fee entirely while free jobs remain — whatever the job value", () => {
    expect(motkoFeePennies(50_000, 5)).toBe(0);
    expect(motkoFeePennies(500_000, 1)).toBe(0);
  });

  // The five values SUB-3's acceptance criterion names, worked by hand from the
  // schedule rather than from the implementation.
  it("charges 41p on a £1 job", () => {
    // 0.99% of 100p = 0.99p, + 39.6p = 40.59p
    expect(motkoFeePennies(100, 0)).toBe(41);
  });

  it("charges 89p on a £50 job", () => {
    // 0.99% of 5,000p = 49.5p, + 39.6p = 89.1p
    expect(motkoFeePennies(5_000, 0)).toBe(89);
  });

  it("charges £1.39 on a £100 job — the spec's own worked example", () => {
    // 0.99% of 10,000p = 99p, + 39.6p = 138.6p. Rounding half up gives 139.
    // Truncating gives 138 and makes every fee a penny light, which is the
    // reason the rounding is pinned here rather than left to taste.
    expect(motkoFeePennies(10_000, 0)).toBe(139);
  });

  // The table from the 26 Dec 2026 decision, worked by hand.
  it.each([
    [10_000, 139], // £100 → £1.39
    [50_000, 535], // £500 → £5.35
    [96_000, 990], // £960 → £9.90 (where the old cap began; nothing bends here now)
    [100_000, 1_030], // £1,000 → £10.30
    [200_000, 2_020], // £2,000 → £20.20
    [500_000, 4_990], // £5,000 → £49.90
    [1_000_000, 9_940], // £10,000 → £99.40
  ])("charges the scheduled fee on %i pennies", (value, fee) => {
    expect(motkoFeePennies(value, 0)).toBe(fee);
  });

  it("rounds half up rather than truncating", () => {
    // £100 is the case that separates them, and it is the spec's table value.
    expect(motkoFeePennies(10_000, 0)).not.toBe(138);
  });

  describe("there is no cap", () => {
    it("grows with the payment however large it is", () => {
      let previous = motkoFeePennies(96_000, 0);
      for (const value of [100_000, 1_000_000, 10_000_000, 100_000_000]) {
        const fee = motkoFeePennies(value, 0);
        expect(fee).toBeGreaterThan(previous);
        previous = fee;
      }
      // 0.99% of £1,000,000 is £9,900, plus 39.6p
      expect(motkoFeePennies(100_000_000, 0)).toBe(990_040);
    });
  });

  it("charges nothing on a zero or negative job value", () => {
    // There is no percentage component to charge. Returning the fixed component
    // alone would bill 40p against nothing.
    expect(motkoFeePennies(0, 0)).toBe(0);
    expect(motkoFeePennies(-10_000, 0)).toBe(0);
  });

  it("starts charging the moment the allowance is exhausted", () => {
    expect(motkoFeePennies(80_000, 1)).toBe(0);
    // 0.99% of 80,000p = 792p, + 39.6p = 831.6p
    expect(motkoFeePennies(80_000, 0)).toBe(832);
  });
});

describe("feeWouldSwallowPayment", () => {
  it("is true when the fee meets or exceeds the payment", () => {
    expect(feeWouldSwallowPayment(41, 41)).toBe(true);
    expect(feeWouldSwallowPayment(41, 40)).toBe(true);
  });

  it("is false when the payment is larger", () => {
    expect(feeWouldSwallowPayment(41, 42)).toBe(false);
  });

  it("catches the small jobs the schedule cannot serve", () => {
    // A 40p job costs 40p in fee — the guard is what stops motko taking all of
    // it and the trade receiving nothing.
    expect(feeWouldSwallowPayment(motkoFeePennies(40, 0), 40)).toBe(true);
    // A £5 job pays 44p and keeps the rest.
    expect(feeWouldSwallowPayment(motkoFeePennies(500, 0), 500)).toBe(false);
  });
});

describe("waiverSplit under the new schedule", () => {
  it("waives a free job in full, at any value", () => {
    // The £2 ceiling is gone, so a free job is free whatever it is worth. Until
    // SUB-3 the Stripe call site waived only £2 of this while settlement waived
    // it all, so a "free" job over £666.67 was charged the difference at source.
    expect(waiverSplit(motkoFeePennies(200_000, 0))).toEqual({
      waivedPennies: 2_020,
      payablePennies: 0,
    });
  });
});

describe("splitFeeVat — describing a fee, never altering it", () => {
  it("splits £9.90 into net £8.25 + VAT £1.65", () => {
    expect(splitFeeVat(990)).toEqual({
      grossPennies: 990,
      netPennies: 825,
      vatPennies: 165,
    });
  });

  it("splits a schedule-derived fee correctly", () => {
    // £1.39 on a £100 job
    expect(splitFeeVat(139)).toEqual({
      grossPennies: 139,
      netPennies: 116,
      vatPennies: 23,
    });
  });

  it("never alters the amount collected — net + vat always equals gross", () => {
    for (const gross of [0, 1, 41, 89, 139, 200, 990, 1234, 99_999]) {
      const split = splitFeeVat(gross);
      expect(split.netPennies + split.vatPennies).toBe(gross);
      expect(split.grossPennies).toBe(gross);
    }
  });

  it("splits a £0 (waived) fee into all zeros", () => {
    expect(splitFeeVat(0)).toEqual({ grossPennies: 0, netPennies: 0, vatPennies: 0 });
  });
});
