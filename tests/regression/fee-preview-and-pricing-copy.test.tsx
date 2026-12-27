/**
 * @vitest-environment happy-dom
 *
 * What a trade is told about the fee must be what the function charges, and no
 * surface may still describe the cap, £9.90 or three free jobs.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { FeePreview } from "@/components/fee-preview";
import { previewFees } from "@/lib/fee-preview";
import { motkoFeePennies, FREE_JOB_ALLOWANCE } from "@/lib/motko-fee";
import {
  FEE_SCHEDULE_SENTENCE,
  FREE_CREDIT_SENTENCE,
  NO_MONTHLY_CHARGE_SENTENCE,
  REFERRAL_REWARD_SENTENCE,
} from "@/lib/pricing-facts";
import {
  REFERRAL_REWARD_EARLY_FREE_JOBS,
  REFERRAL_REWARD_ESTABLISHED_FREE_JOBS,
} from "@/lib/referral-reward";

afterEach(cleanup);

describe("the fee preview agrees with the function that charges", () => {
  it("a single payment: fee is motkoFeePennies on the net, and the trade receives the gross less it", () => {
    // £1,200 incl VAT on £1,000 net.
    const p = previewFees({ grossPennies: 120_000, netPennies: 100_000, freeCredits: 0 });
    expect(p.staged).toBe(false);
    expect(p.totalFeePennies).toBe(motkoFeePennies(100_000, 0));
    expect(p.totalFeePennies).toBe(1_030);
    expect(p.totalReceivePennies).toBe(120_000 - 1_030);
  });

  it("the fee base is the net, so two quotes that differ only by VAT carry one fee", () => {
    const a = previewFees({ grossPennies: 100_000, netPennies: 100_000, freeCredits: 0 });
    const b = previewFees({ grossPennies: 120_000, netPennies: 100_000, freeCredits: 0 });
    expect(a.totalFeePennies).toBe(b.totalFeePennies);
  });

  it("a staged job is charged on every stage, and the stages sum to the total", () => {
    const p = previewFees({
      grossPennies: 200_000,
      netPennies: 200_000,
      depositPennies: 50_000,
      freeCredits: 0,
    });
    expect(p.staged).toBe(true);
    expect(p.payments).toHaveLength(2);
    expect(p.payments.map((x) => x.netPennies)).toEqual([50_000, 150_000]);
    expect(p.totalFeePennies).toBe(motkoFeePennies(50_000, 0) + motkoFeePennies(150_000, 0));
    expect(p.totalGrossPennies).toBe(200_000);
  });

  it("one credit waives the first payment only", () => {
    const p = previewFees({
      grossPennies: 200_000,
      netPennies: 200_000,
      depositPennies: 50_000,
      freeCredits: 1,
    });
    expect(p.payments.map((x) => x.coveredByCredit)).toEqual([true, false]);
    expect(p.payments[0]!.feePennies).toBe(0);
    expect(p.totalFeePennies).toBe(motkoFeePennies(150_000, 0));
  });

  it("takes no fee on a payment too small to carry it", () => {
    const p = previewFees({ grossPennies: 30, netPennies: 30, freeCredits: 1 });
    expect(p.totalFeePennies).toBe(0);
    expect(p.payments[0]!.coveredByCredit).toBe(false);
  });
});

describe("what the trade sees", () => {
  it("states the fee and what they receive, and says it is for Pay by Bank only", () => {
    render(<FeePreview grossPennies={200_000} netPennies={200_000} freeCredits={0} />);
    expect(screen.getByText(/If your customer pays by Pay by Bank/)).toBeDefined();
    expect(screen.getByText(/Motko fee £20\.20, you receive £1,979\.80/)).toBeDefined();
    expect(screen.getByText(/Cash and ordinary bank transfer have no fee/)).toBeDefined();
  });

  it("shows the staged total", () => {
    render(
      <FeePreview grossPennies={200_000} netPennies={200_000} depositPennies={50_000} freeCredits={0} />,
    );
    const fee = motkoFeePennies(50_000, 0) + motkoFeePennies(150_000, 0);
    expect(
      screen.getByText(new RegExp(`Total Motko fee £${(fee / 100).toFixed(2)}`)),
    ).toBeDefined();
  });

  it("names the free credit where it covers the payment", () => {
    render(<FeePreview grossPennies={50_000} netPennies={50_000} freeCredits={1} />);
    expect(screen.getByText(/no Motko fee \(your free credit\), you receive £500\.00/)).toBeDefined();
  });

  it("renders nothing for an empty quote", () => {
    const { container } = render(<FeePreview grossPennies={0} netPennies={0} freeCredits={0} />);
    expect(container.textContent).toBe("");
  });
});

describe("published pricing copy", () => {
  const all = [
    FEE_SCHEDULE_SENTENCE,
    FREE_CREDIT_SENTENCE,
    NO_MONTHLY_CHARGE_SENTENCE,
    REFERRAL_REWARD_SENTENCE,
  ].join("\n");

  it("states the rate, the fixed part and that there is no maximum", () => {
    expect(FEE_SCHEDULE_SENTENCE).toContain("0.99%");
    expect(FEE_SCHEDULE_SENTENCE).toContain("39.6p");
    expect(FEE_SCHEDULE_SENTENCE).toMatch(/There is no maximum fee\./);
    expect(FEE_SCHEDULE_SENTENCE).toMatch(/excluding VAT/);
  });

  it("states one free credit, covering one payment, not used by cash", () => {
    expect(FREE_JOB_ALLOWANCE).toBe(1);
    expect(FREE_CREDIT_SENTENCE).toContain("Your first Pay by Bank payment has no Motko fee.");
    expect(FREE_CREDIT_SENTENCE).toContain("A credit covers one payment, not a whole job.");
    expect(FREE_CREDIT_SENTENCE).toContain("cash or by ordinary bank transfer have no fee and do not use a credit");
  });

  it("states the reward the code actually grants", () => {
    expect(REFERRAL_REWARD_SENTENCE).toContain(`${REFERRAL_REWARD_EARLY_FREE_JOBS} for each`);
    expect(REFERRAL_REWARD_SENTENCE).toContain(`${REFERRAL_REWARD_ESTABLISHED_FREE_JOBS} for each after`);
  });

  it("never mentions a cap, £9.90, three free jobs or a mark-up on Stripe", () => {
    expect(all).not.toMatch(/never more than|capped|£9\.90|three free|first three|3 free jobs/i);
    expect(all).not.toMatch(/stripe/i);
    expect(all).not.toMatch(/mark-?up|plus 65/i);
  });
});
