import { describe, expect, it } from "vitest";
import { markPaidFeeLine, paidJobFeeLine, projectedFeeLine } from "@/lib/fee-copy";
import { poundsFromPennies } from "@/lib/pricing-facts";
import { motkoFeePennies } from "@/lib/motko-fee";
import { formatGBP } from "@/lib/format";

describe("markPaidFeeLine", () => {
  it("says a payment recorded this way does not use the free credit", () => {
    expect(markPaidFeeLine({ freeJobsRemaining: 1, netSubtotalPounds: 500 })).toBe(
      "No service fee on a payment recorded this way, and it does not use your free credit. Your credit covers the fee on a Pay by Bank payment.",
    );
  });

  // The figure comes from motkoFeePennies, so these move with the ladder rather
  // than restating it. Before FEE-6 this file asserted a hardcoded £2/£4 band,
  // which is exactly how the sheet came to promise £4 on a job that settlement
  // charged £43 for.
  it("states the scheduled fee on a small job", () => {
    expect(markPaidFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: 500 })).toBe(
      "A £5.35 Motko service fee applies when a customer pays through motko. Recorded as paid another way, nothing is taken from this one.",
    );
  });

  it("states the fee on a £1,000 net job", () => {
    expect(markPaidFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: 1000 })).toBe(
      "A £10.30 Motko service fee applies when a customer pays through motko. Recorded as paid another way, nothing is taken from this one.",
    );
  });

  it("states the uncapped fee on a large job", () => {
    expect(markPaidFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: 22_000 })).toBe(
      "A £218.20 Motko service fee applies when a customer pays through motko. Recorded as paid another way, nothing is taken from this one.",
    );
  });

  // The regression this exists to prevent: the sheet and settlement must agree.
  it("states exactly what settlement will charge", () => {
    for (const net of [500, 1000, 2500, 5000, 10_000, 22_000]) {
      const line = markPaidFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: net });
      const charged = motkoFeePennies(net * 100, 0);
      expect(line).toBe(
        `A ${formatGBP(charged / 100)} Motko service fee applies when a customer pays ` +
          `through motko. Recorded as paid another way, nothing is taken from this one.`,
      );
    }
  });

  // This sheet marks an OFF-RAILS payment (cash, bank transfer). Nothing is
  // deducted from it, so the copy must not claim the fee comes out of the
  // payment — that wording belongs to the Stripe path only.
  it("never claims the fee is taken out of the payment", () => {
    const line = markPaidFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: 500 });
    expect(line).not.toContain("taken out of the payment");
    expect(line).not.toContain("taken at payment");
  });

  it("is always shown — there is no flag that hides it", () => {
    expect(markPaidFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: 500 })).toBeTruthy();
    expect(markPaidFeeLine({ freeJobsRemaining: 3, netSubtotalPounds: 500 })).toBeTruthy();
  });
});

describe("paidJobFeeLine — waived by the free allowance", () => {
  it("names the free job and the balance left", () => {
    expect(
      paidJobFeeLine({
        feeStatus: "not_applicable",
        feeAmountPennies: 0,
        feeWaivedReason: "free_allowance",
        freeJobsRemaining: 3,
      }),
    ).toBe("Paid in full. This was one of your free jobs — 3 left.");
  });

  it("reads the balance through to zero on the last free job", () => {
    expect(
      paidJobFeeLine({
        feeStatus: "not_applicable",
        feeAmountPennies: 0,
        feeWaivedReason: "free_allowance",
        freeJobsRemaining: 0,
      }),
    ).toBe("Paid in full. This was one of your free jobs — 0 left.");
  });

  it("never reports a negative balance if the cache has drifted below zero", () => {
    expect(
      paidJobFeeLine({
        feeStatus: "not_applicable",
        feeAmountPennies: 0,
        feeWaivedReason: "free_allowance",
        freeJobsRemaining: -2,
      }),
    ).toBe("Paid in full. This was one of your free jobs — 0 left.");
  });
});

describe("paidJobFeeLine — collected at source", () => {
  it("states the stored £2 fee, not a recomputation", () => {
    expect(
      paidJobFeeLine({
        feeStatus: "collected",
        feeAmountPennies: 200,
        feeWaivedReason: null,
        freeJobsRemaining: 0,
      }),
    ).toBe("Paid in full. Motko service fee £2.00 taken at payment.");
  });

  it("states the stored £4 fee", () => {
    expect(
      paidJobFeeLine({
        feeStatus: "collected",
        feeAmountPennies: 400,
        feeWaivedReason: null,
        freeJobsRemaining: 0,
      }),
    ).toBe("Paid in full. Motko service fee £4.00 taken at payment.");
  });

  // The bands can change. A job's line must reflect what was actually taken
  // from that payment, so an amount matching no current band still renders.
  it("renders a stored amount that matches no current band", () => {
    expect(
      paidJobFeeLine({
        feeStatus: "collected",
        feeAmountPennies: 300,
        feeWaivedReason: null,
        freeJobsRemaining: 0,
      }),
    ).toBe("Paid in full. Motko service fee £3.00 taken at payment.");
  });

  it("says nothing when 'collected' carries a zero amount", () => {
    expect(
      paidJobFeeLine({
        feeStatus: "collected",
        feeAmountPennies: 0,
        feeWaivedReason: null,
        freeJobsRemaining: 0,
      }),
    ).toBeNull();
  });
});

describe("paidJobFeeLine — accrued (manual mark-paid) reports, never promises", () => {
  // The load-bearing case. An accrued fee was NOT taken out of the payment
  // (there was no payment to take it from), and no rail currently collects it.
  // The line states the amount and its status — the same wording the fees
  // statement uses — so the trade sees on the job the fee the mark-as-paid
  // sheet already told them about. It must not promise a collection.
  const accrued = {
    feeStatus: "accrued",
    feeAmountPennies: 200,
    feeWaivedReason: null,
    freeJobsRemaining: 0,
  };

  it("states the stored amount and that nothing was charged for it", () => {
    // Was "outstanding, not taken from this payment" until 2026-08-25. The
    // amount is still stated — the trade was told about this fee on the
    // mark-as-paid sheet and going silent would contradict that — but the
    // status no longer reads as a debt, because nothing collects it.
    expect(paidJobFeeLine(accrued)).toBe("Motko service fee £2.00 — recorded, not charged.");
  });

  it("makes no claim that anything was deducted from this payment", () => {
    const line = paidJobFeeLine(accrued) ?? "";
    // "not charged" carries the same claim the old "not taken from this
    // payment" did. The two negatives below are the substance either way: this
    // line must never be mistaken for the collected one.
    expect(line).toContain("not charged");
    expect(line).not.toContain("taken at payment");
    expect(line).not.toContain("taken out of the payment");
  });

  it("promises no collection — no future tense, no schedule, no date", () => {
    const line = paidJobFeeLine(accrued) ?? "";
    for (const promise of ["we'll", "we will", "collect", "scheduled", "next month", "due"]) {
      expect(line.toLowerCase()).not.toContain(promise);
    }
  });

  // The three surfaces that mention this one fee must agree: the mark-as-paid
  // sheet says a fee applies, the job says it is recorded but not charged, and
  // Settings lists it under "Recorded, not charged". Same fee, same status.
  it("agrees with the mark-as-paid sheet that a fee applies to this job", () => {
    // Both lines describe the SAME job, so both must quote the same number.
    // Derived rather than typed: SUB-3 repriced the schedule and a hardcoded
    // pair would have gone on agreeing with each other while disagreeing with
    // what is charged, which is the drift this test exists to catch.
    const netSubtotalPounds = 500;
    const expected = poundsFromPennies(
      motkoFeePennies(netSubtotalPounds * 100, 0),
    );

    const sheet = markPaidFeeLine({ freeJobsRemaining: 0, netSubtotalPounds });

    expect(sheet).toContain(expected);
    expect(paidJobFeeLine({ ...accrued, feeAmountPennies: motkoFeePennies(netSubtotalPounds * 100, 0) })).toContain(
      expected,
    );
  });

  it("uses the same framing as the fees statement, and never the old one", () => {
    // The literal changed on 2026-08-25; what this test is for did not. It
    // binds the job line to the Settings heading so one cannot be relabelled
    // without the other, which is how a trade ends up told two different
    // things about a single fee.
    expect(paidJobFeeLine(accrued)).toContain("recorded, not charged");
    expect(
      paidJobFeeLine(accrued)?.toLowerCase(),
      "'outstanding' reads to a contractor as a debt, and nothing collects this",
    ).not.toContain("outstanding");
  });

  it("carries the £4 band through unchanged", () => {
    expect(paidJobFeeLine({ ...accrued, feeAmountPennies: 400 })).toBe(
      "Motko service fee £4.00 — recorded, not charged.",
    );
  });

  it("says nothing when an accrued row carries no amount", () => {
    expect(paidJobFeeLine({ ...accrued, feeAmountPennies: 0 })).toBeNull();
    expect(paidJobFeeLine({ ...accrued, feeAmountPennies: null })).toBeNull();
  });
});

describe("paidJobFeeLine — nothing to say", () => {
  it("renders nothing for a legacy job with no fee columns written", () => {
    expect(
      paidJobFeeLine({
        feeStatus: null,
        feeAmountPennies: null,
        feeWaivedReason: null,
        freeJobsRemaining: 4,
      }),
    ).toBeNull();
  });

  it("renders nothing for a refund-waived job", () => {
    expect(
      paidJobFeeLine({
        feeStatus: "waived_refund",
        feeAmountPennies: 200,
        feeWaivedReason: null,
        freeJobsRemaining: 0,
      }),
    ).toBeNull();
  });
});

describe("projectedFeeLine — forward-looking fee on sent quotes and unpaid invoices", () => {
  it("states the scheduled fee on a small job", () => {
    expect(projectedFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: 500 })).toBe(
      "A £5.35 Motko service fee will apply if they pay through motko. Paid another way, there is no fee.",
    );
  });

  it("states the fee on a £1,000 net job", () => {
    expect(projectedFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: 1000 })).toBe(
      "A £10.30 Motko service fee will apply if they pay through motko. Paid another way, there is no fee.",
    );
  });

  it("states the uncapped fee on a large job", () => {
    expect(projectedFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: 22_000 })).toBe(
      "A £218.20 Motko service fee will apply if they pay through motko. Paid another way, there is no fee.",
    );
  });

  it("states exactly what settlement will charge", () => {
    for (const net of [500, 1000, 2500, 5000, 10_000, 22_000]) {
      const line = projectedFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: net });
      const charged = motkoFeePennies(net * 100, 0);
      expect(line).toBe(
        `A ${formatGBP(charged / 100)} Motko service fee will apply if they pay through ` +
          `motko. Paid another way, there is no fee.`,
      );
    }
  });

  it("uses forward-looking tense, not present", () => {
    const line = projectedFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: 500 });
    expect(line).toContain("will apply");
    expect(line).not.toContain("applies");
  });

  it("says the credit covers the first payment, not the whole job", () => {
    expect(projectedFeeLine({ freeJobsRemaining: 1, netSubtotalPounds: 500 })).toBe(
      "Your free credit covers it: no service fee on the first payment if they pay through motko. Paid another way, there is no fee.",
    );
  });

  it("agrees with markPaidFeeLine on the charged amount", () => {
    for (const net of [500, 1000, 5000, 22_000]) {
      const projected = projectedFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: net });
      const markPaid = markPaidFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: net });

      const fee = motkoFeePennies(net * 100, 0);
      const feeStr = formatGBP(fee / 100);

      expect(projected).toContain(feeStr);
      expect(markPaid).toContain(feeStr);
    }
  });

  it("never uses past tense", () => {
    const line = projectedFeeLine({ freeJobsRemaining: 0, netSubtotalPounds: 1000 });
    expect(line).not.toContain("taken");
    expect(line).not.toContain("was");
  });
});
