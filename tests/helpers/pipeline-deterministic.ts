import { compileDraftToLineItems } from "@/lib/compile-draft";
import { applyPricingMode, absorbedByFixedPrice } from "@/lib/pricing-mode";
import { withStatedPriceFlag } from "@/lib/stated-price-guard";
import { withCustomerDetailsFlag } from "@/lib/customer-details-guard";
import { reportablePricingMismatches } from "@/lib/fixed-price-flags";
import { computeQuoteTotals } from "@/lib/quote-math";
import { extractStatedPrices } from "@/lib/voice/stated-prices";
import { extractStatedQuantities } from "@/lib/voice/stated-quantities";
import type { CompileContext } from "@/lib/compile-draft";
import type { DraftLineItem } from "@/lib/schemas/job";
import type { SowState } from "@/lib/schemas/sow";

/**
 * The deterministic middle of the quote pipeline, in the order draftQuote runs
 * it, with no model call.
 *
 * A fixture with no recordings (see fixtures/pipeline/scenario-4.ts) cannot go
 * through the replay harness, which keys on recorded model responses. Everything
 * AFTER the model, though, is code -- and that is where the contractor's
 * warnings come from -- so this runs it directly from a hand-supplied draft.
 *
 * Mirrors src/app/jobs/actions.ts draftQuote: extract, compile, collapse to the
 * pricing mode, then derive the flags. Two outputs are kept apart on purpose:
 * `flagsBefore` is what the contractor was shown before the fix (the compiler's
 * flags, the fixed-price guard, the customer-details check), rebuilt by hand so
 * the REPRODUCTION is still checkable once the fix is in; `flags` is what the
 * real chain produces now.
 */
export type DeterministicScenario = {
  transcript: string;
  sowState: SowState;
  drafts: DraftLineItem[];
  jobFlags: string[];
  compileContext: CompileContext;
};

export const runDeterministicStages = (scenario: DeterministicScenario) => {
  const { transcript, sowState, drafts, jobFlags, compileContext } = scenario;

  const statedPrices = extractStatedPrices(transcript);
  const statedQuantities = extractStatedQuantities(transcript);

  const compiled = compileDraftToLineItems(
    drafts,
    compileContext,
    jobFlags,
    statedPrices,
    statedQuantities,
  );

  const activeLines = applyPricingMode(compiled.lineItems, sowState, true);

  const absorbed = absorbedByFixedPrice(sowState, compiled.lineItems);
  const flagsBefore = withCustomerDetailsFlag(
    [...compiled.contractorFlags, ...(absorbed ? [absorbed] : [])],
    sowState,
  );

  const flags = withCustomerDetailsFlag(
    withStatedPriceFlag(compiled.contractorFlags, sowState, activeLines, compiled.lineItems),
    sowState,
  );

  return {
    statedPrices,
    compiledLines: compiled.lineItems,
    rawCompilerFlags: compiled.contractorFlags,
    mismatches: compiled.mismatches,
    reportableMismatches: reportablePricingMismatches(
      compiled.mismatches,
      sowState,
      compiled.lineItems,
    ),
    activeLines,
    flagsBefore,
    flags,
    totals: computeQuoteTotals(activeLines, true),
  };
};
