import { describe, expect, it } from "vitest";
import { planPaidJobSettlement, type PaidJobFacts } from "@/lib/paid-job-settlement";

const facts = (over: Partial<PaidJobFacts> = {}): PaidJobFacts => ({
  jobId: "job-1",
  contractorId: "trade-1",
  jobValuePennies: 50_000,
  freeJobsRemaining: 5,
  isFirstPaidJob: false,
  pendingReferral: null,
  ...over,
});

describe("planPaidJobSettlement — fee outcome", () => {
  it("waives the fee and burns a free job while allowance remains", () => {
    const plan = planPaidJobSettlement(facts({ freeJobsRemaining: 5 }));
    expect(plan.fee).toEqual({
      feeAmountPennies: 0,
      feeNetPennies: 0,
      feeVatPennies: 0,
      feeWaivedAmountPennies: 535,
      feeWaivedReason: "free_allowance",
      feeStatus: "not_applicable",
    });
    expect(plan.ledger).toEqual([
      {
        contractorId: "trade-1",
        delta: -1,
        reason: "job_consumed",
        relatedJobId: "job-1",
        relatedReferralId: null,
      },
    ]);
  });

  it("accrues the fee for a £1,000 job once the allowance is exhausted", () => {
    const plan = planPaidJobSettlement(facts({ freeJobsRemaining: 0, jobValuePennies: 100_000 }));
    expect(plan.fee).toEqual({
      // 0.99% of £1,000 is £9.90, plus 39.6p.
      feeAmountPennies: 1030,
      feeNetPennies: 858,
      feeVatPennies: 172,
      feeWaivedAmountPennies: 0,
      feeWaivedReason: null,
      feeStatus: "accrued",
    });
    // The VAT-inclusive split never inflates the amount owed.
    expect(plan.fee.feeNetPennies + plan.fee.feeVatPennies).toBe(plan.fee.feeAmountPennies);
    // No free job to burn once the allowance is gone.
    expect(plan.ledger).toEqual([]);
  });

  it("accrues the uncapped fee, however large the job", () => {
    const plan = planPaidJobSettlement(facts({ freeJobsRemaining: 0, jobValuePennies: 5_000_000 }));
    // £50,000. Under the retired ladder this was £85 and rising without limit;
    // there is no cap now, so it is 0.99% plus 39.6p: £495.40.
    expect(plan.fee.feeAmountPennies).toBe(49540);
    expect(plan.fee.feeNetPennies).toBe(41283);
    expect(plan.fee.feeVatPennies).toBe(8257);
    expect(plan.fee.feeStatus).toBe("accrued");
  });
});

describe("planPaidJobSettlement — referral activation", () => {
  it("activates the referral and credits the referrer on the first paid job", () => {
    const plan = planPaidJobSettlement(
      facts({
        freeJobsRemaining: 5,
        isFirstPaidJob: true,
        pendingReferral: { referralId: "ref-1", referrerContractorId: "trade-2" },
        activatedReferralCount: 5,
      }),
    );
    expect(plan.referralActivation).toEqual({
      referralId: "ref-1",
      referrerContractorId: "trade-2",
    });
    // Referee burns their own free job; referrer gets +5 (champion tier) — two distinct trades.
    expect(plan.ledger).toEqual([
      {
        contractorId: "trade-1",
        delta: -1,
        reason: "job_consumed",
        relatedJobId: "job-1",
        relatedReferralId: null,
      },
      {
        contractorId: "trade-2",
        delta: 5,
        reason: "referral_unlock",
        relatedJobId: null,
        relatedReferralId: "ref-1",
      },
    ]);
  });

  it("still unlocks the referral when the first paid job accrued a fee (no free credit)", () => {
    const plan = planPaidJobSettlement(
      facts({
        freeJobsRemaining: 0,
        isFirstPaidJob: true,
        pendingReferral: { referralId: "ref-1", referrerContractorId: "trade-2" },
        activatedReferralCount: 5,
      }),
    );
    expect(plan.fee.feeStatus).toBe("accrued");
    expect(plan.referralActivation?.referrerContractorId).toBe("trade-2");
    // Only the referrer's unlock (+5, champion tier) — no job_consumed since no allowance was used.
    expect(plan.ledger).toEqual([
      {
        contractorId: "trade-2",
        delta: 5,
        reason: "referral_unlock",
        relatedJobId: null,
        relatedReferralId: "ref-1",
      },
    ]);
  });

  it("does not activate when there is no pending referral", () => {
    const plan = planPaidJobSettlement(facts({ isFirstPaidJob: true, pendingReferral: null }));
    expect(plan.referralActivation).toBeNull();
  });

  it("does not activate on a later paid job even if a referral is pending", () => {
    const plan = planPaidJobSettlement(
      facts({
        isFirstPaidJob: false,
        pendingReferral: { referralId: "ref-1", referrerContractorId: "trade-2" },
      }),
    );
    expect(plan.referralActivation).toBeNull();
    expect(plan.ledger.every((e) => e.reason !== "referral_unlock")).toBe(true);
  });
});
