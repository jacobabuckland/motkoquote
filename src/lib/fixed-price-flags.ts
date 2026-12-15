import { definedWorksLines } from "@/lib/quote-lines";
import { samePrice } from "@/lib/money-compare";
import { reconcileUnpricedFlags } from "@/lib/unpriced-flags";
import { unattachedStatedPriceAmount, unconfirmedEstimateSubject } from "@/lib/compile-draft";
import type { LineItem } from "@/lib/schemas/job";
import { resolvePricingMode, type SowState } from "@/lib/schemas/sow";

/**
 * Flags about lines that a fixed price has collapsed away go with the lines.
 *
 * WHY THIS EXISTS. The compiler builds the quote ITEMISED and raises its
 * warnings against those lines; `applyPricingMode` then collapses a fixed-price
 * job into one works line. Nothing re-derived the warnings afterwards, so the
 * contractor was shown twelve of them about a quote that has one priced line:
 *
 *   "Not on any line: you said £600"            -- £600 is the only line
 *   "Not priced: "Shower unit..." ... guessed £500"  -- there is no shower line
 *   "Shower unit: No shower unit specified..."  -- ditto
 *
 * Session 776fcf56, 15 Dec. A contractor learns to stop reading a list like
 * that, and one of the twelve was a real one (the fixed price is half what their
 * own day rate gives for three days).
 *
 * The principle is not new: the pricing-mode switch has said since 3 Sep that "a
 * blocking flag raised against a line that no longer exists must go with it".
 * The first draft never applied it, because it did not go through the switch.
 *
 * WHAT GOES, AND WHAT DELIBERATELY STAYS. Only flags whose SUBJECT is a line the
 * collapse replaced, or a stated figure that IS the fixed price:
 *   - "Not on any line" for an amount equal to the fixed price (it is on the
 *     works line);
 *   - "Not priced: <line>" for a replaced line;
 *   - a per-line note, "<line>: ...", for a replaced line.
 * Everything else stays: the fixed-price-is-under-the-priced-work flag (the one
 * that was RIGHT on 776fcf56), customer details, a stated figure that really
 * reached nothing, and model-authored job-level notes, which are free text with
 * no subject to match. Provisional sums survive the collapse and so do their
 * flags.
 *
 * The two send-blocking flags are then re-derived from the lines that are left,
 * which is what the switch path already does.
 */

/**
 * Descriptions of the lines a fixed price replaces: every line that is not a
 * provisional sum. Empty unless the job is priced as one fixed amount.
 *
 * Uses the same partition as the collapse itself (definedWorksLines) rather than
 * restating it, so this and applyPricingMode cannot disagree about which lines
 * are gone.
 */
export const absorbedLineDescriptions = (
  sow: Partial<Pick<SowState, "pricing">> | null | undefined,
  calculatedLineItems: LineItem[],
): Set<string> => {
  // Nullish-tolerant: a typed quote has no SoW at all, and this is reached from
  // the save path (see absorbedByFixedPrice for the 500 that taught that).
  if (resolvePricingMode(sow) !== "fixed") return new Set();
  const fixed = sow?.pricing?.fixed_amount ?? null;
  if (fixed == null || fixed <= 0) return new Set();
  return new Set(definedWorksLines(calculatedLineItems).map((line) => line.description));
};

export const withoutFlagsForAbsorbedLines = (
  flags: string[],
  sow: Partial<Pick<SowState, "pricing">> | null | undefined,
  lineItems: LineItem[],
  calculatedLineItems: LineItem[],
): string[] => {
  const absorbed = absorbedLineDescriptions(sow, calculatedLineItems);
  if (absorbed.size === 0) return flags;

  const fixed = sow?.pricing?.fixed_amount ?? 0;

  const kept = flags.filter((flag) => {
    // A stated figure that equals the fixed price is attached: to the works line.
    const stated = unattachedStatedPriceAmount(flag);
    if (stated !== null) return !samePrice(stated, fixed);

    const subject = unconfirmedEstimateSubject(flag);
    if (subject !== null) return !absorbed.has(subject);

    // A per-line note is written "<description>: <note>" by the compiler.
    for (const description of absorbed) {
      if (flag.startsWith(`${description}: `)) return false;
    }
    return true;
  });

  return reconcileUnpricedFlags(kept, lineItems);
};

/**
 * The pricing mismatches worth reporting.
 *
 * A mismatch records a place the model's proposed figure could not be honoured:
 * a material it priced with nothing behind it, a person who is not on the team.
 * On a fixed-price job every line but the provisional sums is replaced by the one
 * works line, so a price the model proposed for one of THOSE is not a pricing
 * error: nothing is charged from it and nothing on the quote shows it.
 *
 * Session 776fcf56 raised three (a shower at 250, a sink at 100, a toilet at 150)
 * for a job the contractor priced at a flat GBP 600. Reported only for lines that
 * survive: provisional sums, and every line of an itemised job (for which this
 * returns its input untouched).
 */
export const reportablePricingMismatches = <T extends { description: string }>(
  mismatches: T[],
  sow: Partial<Pick<SowState, "pricing">> | null | undefined,
  calculatedLineItems: LineItem[],
): T[] => {
  const absorbed = absorbedLineDescriptions(sow, calculatedLineItems);
  return absorbed.size === 0
    ? mismatches
    : mismatches.filter((mismatch) => !absorbed.has(mismatch.description));
};
