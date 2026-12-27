// The published pricing facts — one source for the app, the marketing site and
// the tests that keep them in step.
//
// FEE-9 exists because /pricing published "£2 a job. Never more than £10. Never
// a percentage." while the code charged a marginal percentage ladder with no
// cap. Three claims, all wrong, two of them the exact opposite of the model.
// The governing constraint from that ticket, inherited from FEE-3, is:
//
//   The site must never state a price the app does not display, and vice versa.
//
// A constant nobody can diverge from is the only version of that which survives
// contact with a third reprice. Every number below is DERIVED from
// `motko-fee.ts` rather than restated, and `feeTableRows` computes its fees by
// calling `motkoFeePennies` — so a published figure cannot drift from the
// function that charges it without the table changing too.
//
// SUB-3, 7 Sep 2026: the marketing copy is published from the live website
// rather than from `site/` in this repo, so there is no longer a published page
// here for a test to hold in step. `tests/regression/pricing-copy.test.ts` now
// covers the in-app half only — `markPaidFeeLine` against `motkoFeePennies`.
// Keeping the marketing wording true to the schedule is a human step outside
// this repository. This module still exists to make that step easy: every
// figure below is derived, so the correct numbers can be read off rather than
// worked out by hand.

import {
  FEE_FIXED_TENTHS,
  FEE_RATE_BPS,
  FREE_JOB_ALLOWANCE,
  MAX_BANKED_FREE_JOBS,
  motkoFeePennies,
} from "@/lib/motko-fee";

import {
  REFERRAL_CREDIT_EVERY,
  REFERRAL_REWARD_EARLY_FREE_JOBS,
  REFERRAL_REWARD_ESTABLISHED_FREE_JOBS,
} from "@/lib/referral-reward";

/** Basis points as a percentage string: 30 → "0.3%". */
export const bpsToPercent = (bps: number): string => `${bps / 100}%`;

/** Pennies as a plain pounds string, trailing ".00" kept: 2000 → "£20.00". */
export const poundsFromPennies = (pennies: number): string =>
  `£${(pennies / 100).toFixed(2)}`;

/** Pennies as whole pounds, for thresholds: 500_000 → "£5,000". */
export const wholePoundsFromPennies = (pennies: number): string =>
  `£${(pennies / 100).toLocaleString("en-GB")}`;

// There is deliberately NO processing pass-through here. FEE-7 would have
// charged Stripe's cost through to the contractor and was DROPPED on 31 Aug
// (#475), so motko absorbs it. An earlier draft of this file published a £5.00
// cap; publishing a charge nobody makes is the same defect as publishing a
// retired band, which is the whole reason this module exists.

/**
 * Whether motko is registered for VAT.
 *
 * `false`, and the reason this is a named constant rather than a sentence in a
 * template: /pricing described fees as "VAT-inclusive" for a week while motko
 * was not registered, so there was no VAT in them to be inclusive of. The claim
 * was not merely imprecise, it was inaccurate, and it was repeated in four
 * places because nothing tied them together.
 *
 * Note what does NOT change on registration: `splitFeeVat` still records a
 * net/VAT split against each settlement. That split is a stored description of
 * an amount, not an addition to it, and FEE-9 is explicitly copy-only —
 * "the calculation" is out of its scope.
 */
export const VAT_REGISTERED = false;

export interface FeeTableRow {
  jobValuePennies: number;
  serviceFeePennies: number;
  /** The service fee as a percentage of the job, for the "it falls" column. */
  effectiveRate: string;
}

/**
 * The worked table published on /pricing.
 *
 * FEE-9: "Include a worked table. This pricing falls as a proportion as jobs
 * get bigger, and a table shows that better than prose. It must extend high
 * enough that a large job's fee is visible rather than implied."
 *
 * So the rows straddle both breakpoints and run to £25,000 — a fee of £47.50
 * stated plainly, rather than a reader being left to infer that "no maximum"
 * means something alarming.
 *
 * The fees are COMPUTED, never typed. That is the ticket's acceptance criterion
 * verbatim: "Every number on /pricing matches what motkoFeePennies actually
 * returns for that job value. Verify against the function, not against this
 * ticket."
 */
export const FEE_TABLE_JOB_VALUES_PENNIES = [
  10_000, // £100
  50_000, // £500
  96_000, // £960 — where the old £9.90 cap used to start biting
  100_000, // £1,000
  200_000, // £2,000
  500_000, // £5,000
  1_000_000, // £10,000 — no maximum, so a large payment's fee is stated, not implied
] as const;

export const feeTableRows = (): FeeTableRow[] =>
  FEE_TABLE_JOB_VALUES_PENNIES.map((jobValuePennies) => {
    const serviceFeePennies = motkoFeePennies(jobValuePennies, 0);
    return {
      jobValuePennies,
      serviceFeePennies,
      effectiveRate: `${((serviceFeePennies / jobValuePennies) * 100).toFixed(2)}%`,
    };
  });

/**
 * The service fee as published, in the words the spec mandates.
 *
 * SUB-3 replaced the marginal ladder with a single rate plus a fixed component,
 * capped — so there are no bands left to explain, and the "marginal" trap the
 * old wording existed to defuse is gone with them.
 *
 * TWO THINGS THE SPEC IS EXPLICIT ABOUT.
 *
 * The fixed component is described as 40p while 39.6p is charged. That is
 * deliberate: it is derived here by rounding the charged constant rather than
 * typed, so it cannot drift, and it errs in the trade's favour — every fee is
 * fractionally below what the headline implies, never above. The worked table
 * remains exact, because its rows call `motkoFeePennies`.
 *
 * And never describe it as "Stripe's fee plus 65%". The 1.65 multiple is how
 * the schedule was derived, not a runtime factor: motko's cost drops when it
 * registers for VAT and the charged fee will not follow. A trade can check the
 * claim, and it would stop being true.
 */
export const FEE_RATE = bpsToPercent(FEE_RATE_BPS);
export const FEE_FIXED = poundsFromPennies(Math.round(FEE_FIXED_TENTHS / 10));

/**
 * The rule for a quote sent before the reprice and paid after it.
 *
 * Decided 31 Aug 2026 (Jacob): the fee in force on the PAYMENT date applies.
 * FEE-9's card already records "applies to all contractors immediately — no
 * grandfathering", and this is that rule carried through to the one case where
 * it is ambiguous. It is also what the code does: the fee is computed at
 * settlement from the job value, and nothing stores the fee that was in force
 * when the quote was sent.
 *
 * Published rather than left implicit, because the alternative reading is the
 * one a contractor would naturally assume.
 */
export const REPRICE_RULE =
  "The fee is worked out when your customer pays, not when you send the quote. " +
  "A quote you sent before a price change is charged at the price in force on " +
  "the day it is paid.";

/**
 * The fixed component EXACTLY as charged — "39.6p", not the rounded "40p".
 *
 * `FEE_FIXED` rounds up so the headline is never below the real fee, which is
 * right for marketing. It is the wrong trade in the contractor terms, which is
 * the document a trade quotes back at you in a dispute: "you said 40p" is a
 * worse conversation than an ugly number, and the difference is only ugly.
 * Decided 7 Sep 2026 (Jacob) — exact in the terms, rounded on the site.
 */
export const FEE_FIXED_EXACT = `${FEE_FIXED_TENTHS / 10}p`;

/**
 * The fee schedule as the contractor terms state it.
 *
 * Rendered by `src/app/terms/page.tsx` rather than typed into it, for the same
 * reason that page already renders `REVERSAL_CLAUSE` from a constant: the
 * document and the code that charges cannot state different things if there is
 * only one of them. That discipline was applied to the reversal CLAUSE and not
 * to the PRICE, which is how the page came to publish the retired marginal
 * ladder — every clause of it false — for the whole life of the ladder's
 * replacement, with no test anywhere holding it to `motkoFeePennies`.
 *
 * Every figure is derived. Nothing here is typed twice.
 */
export const FEE_SCHEDULE_SENTENCE =
  `When a customer pays you through Motko by Pay by Bank, we take a transaction ` +
  `fee of ${FEE_RATE} of the payment, excluding VAT, plus ${FEE_FIXED_EXACT}, ` +
  `rounded to the nearest penny. There is no maximum fee. There is no minimum ` +
  `and no banding: one rate applies to every payment.`;

/**
 * The referral reward as the terms, Settings and the join page state it.
 * Derived from the same constants `planReferralReward` grants from.
 */
export const REFERRAL_REWARD_SENTENCE =
  `Referring another tradesperson earns you free credits when they send their ` +
  `first quote with Motko: ${REFERRAL_REWARD_EARLY_FREE_JOBS} for each of your ` +
  `first ${REFERRAL_CREDIT_EVERY - 1} referrals and ${REFERRAL_REWARD_ESTABLISHED_FREE_JOBS} ` +
  `for each after that. Each credit covers the Motko fee on one Pay by Bank ` +
  `payment. Credits do not expire, and you can hold up to ${MAX_BANKED_FREE_JOBS} ` +
  `at a time; a reward that would take you above that is reduced to the room ` +
  `you have left.`;

/**
 * What a free credit is, as the terms state it. Derived from the allowance, so
 * the sentence cannot say "first payment" while the grant is two.
 */
export const FREE_CREDIT_SENTENCE =
  (FREE_JOB_ALLOWANCE === 1
    ? "Your first Pay by Bank payment has no Motko fee. "
    : `Your first ${FREE_JOB_ALLOWANCE} Pay by Bank payments have no Motko fee. `) +
  "A credit covers one payment, not a whole job. Payments you take in cash or " +
  "by ordinary bank transfer have no fee and do not use a credit.";

/**
 * There is no subscription. Stated once, here, so the terms and any other
 * surface say the same thing. The transaction fee is the only charge.
 */
export const NO_MONTHLY_CHARGE_SENTENCE =
  "Motko has no monthly charge. The only thing we charge is the transaction " +
  "fee below, and only when a customer pays you through Motko.";
