import { describe, expect, it } from "vitest";
import * as scenario from "../../fixtures/pipeline/scenario-4";
import { runDeterministicStages } from "../helpers/pipeline-deterministic";

/**
 * Scenario 4: a fixed-price bathroom refit (production session 776fcf56).
 *
 * RECONSTRUCTED, NOT RECORDED -- see fixtures/pipeline/scenario-4.ts. This runs
 * the deterministic stages only and makes no model call, so unlike scenario 1 it
 * needs no recordings and cannot go stale when a prompt changes. What it cannot
 * show is how a live drafting model behaves on a fixed-price job.
 *
 * The full set of assertions, and the mutation-probed edge cases, are in
 * tests/regression/a-fixed-price-collapses-its-warnings.test.ts, which runs in
 * `npm test` (this project is not part of CI's gate). These are QUOTE-1's four
 * acceptance criteria, as written.
 */
describe("Scenario 4: fixed-price job (776fcf56)", () => {
  const run = runDeterministicStages(scenario);

  it("reproduces the incident: twelve warnings and three pricing mismatches before the fix", () => {
    expect(run.flagsBefore).toHaveLength(12);
    expect(run.mismatches.map((m) => m.llm_value)).toEqual([250, 100, 150]);
  });

  it("drafts exactly one priced line at GBP 600", () => {
    const priced = run.activeLines.filter((line) => line.quantity * line.unit_price > 0);
    expect(priced).toHaveLength(1);
    expect(priced[0]?.unit_price).toBe(600);
  });

  it("totals GBP 720 including VAT", () => {
    expect(run.totals.total).toBe(720);
  });

  it("carries no 'Not on any line', 'We would have guessed' or 'Not priced' warning", () => {
    expect(run.flags.filter((f) => /^Not on any line|We would have guessed|^Not priced/.test(f))).toEqual([]);
  });

  it("emits no pricing_mismatch", () => {
    expect(run.reportableMismatches).toEqual([]);
  });
});
