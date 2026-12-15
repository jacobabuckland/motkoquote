import { EMPTY_SOW_STATE, type SowState } from "@/lib/schemas/sow";
import type { CompileContext } from "@/lib/compile-draft";
import type { DraftLineItem } from "@/lib/schemas/job";

/**
 * Scenario 4: a fixed-price bathroom refit, reproduced from production session
 * 776fcf56 (15 Dec 2026).
 *
 * WHAT THIS IS, AND IS NOT. This fixture is RECONSTRUCTED, NOT RECORDED. It has
 * no entry in fixtures/pipeline/recordings and makes no model call, because
 * recording needs a live ANTHROPIC_API_KEY. It exercises the DETERMINISTIC
 * stages only -- stated-price extraction, the compiler, the fixed-price collapse,
 * the flag guard and the totals -- fed with the drafting model's output, which it
 * supplies by hand.
 *
 * That hand-supplied draft is rebuilt from the real quote row (its compiled lines
 * and its twelve flags), not from the brief's summary of it, and it is checked,
 * not assumed: run through the real compiler it yields the production flags 1-10
 * in the production order, `pricing_mismatch` values of 250 / 100 / 150, and
 * GBP 600 + GBP 120 VAT = GBP 720 -- see scenario-4.test.ts, which asserts the
 * reproduction BEFORE it asserts the fix.
 *
 * WHAT IT CANNOT SHOW. How often a live drafting model writes a priced material
 * on a fixed-price job, or free-text notes like flag 9 below. That needs a
 * recording, which needs a key: the staleness gate
 * (scripts/check-pipeline-fixtures.sh) also means the drafting prompt cannot be
 * changed without one.
 *
 * The customer is invented. The contractor's words are the facts of the call,
 * re-typed, not copied.
 */

export const transcript = `
Bathroom refit. A new shower unit, a new sink and a new toilet.
I'm supplying all the materials.
It's a fixed price of £600.
Just me, three days.
The twenty sixth to the twenty ninth of December.
Yeah, 20% deposit.
`;

export const sowState: SowState = {
  ...EMPTY_SOW_STATE,
  job_type: "plumbing",
  rooms: [
    {
      name: "Bathroom",
      dimensions: undefined,
      work_items: ["Refit with a new shower unit, sink and toilet"],
    },
  ],
  materials_mentioned: ["Shower unit", "Sink", "Toilet"],
  labour_plan: {
    people_count: 1,
    duration_days: 3,
    crew_description: "just me",
    working_dates: "26th to 29th December",
  },
  materials_supply: {
    contractor_supplied: ["Shower unit", "Sink", "Toilet"],
    customer_supplied: [],
    responsibility: "contractor",
  },
  agreed_costs: {
    day_rate: null,
    fixed_price: null,
    deposit_amount: null,
    deposit_pct: 20,
    notes: undefined,
  },
  pricing: { mode: "fixed", fixed_amount: 600 },
  // No customer details: the call ended before anyone asked (that is VOICE-3),
  // and the "missing customer details" warning is one of the twelve that was
  // RIGHT. Left unset so this fixture keeps reproducing it.
  complete: true,
};

/**
 * The drafting model's output, as the compiler received it.
 *
 * The estimates are pence the model proposed (250 / 100 / 150 pounds); with the
 * test account's 100% markup the compiler's "would have guessed" figures come to
 * 500 / 200 / 300, which is what the production flags say. The per-line
 * `contractor_flag` notes and the two job-level notes are the model's own words,
 * verbatim from the quote row: they are the free text the compiler passes
 * through.
 */
export const drafts: DraftLineItem[] = [
  {
    kind: "labour",
    description: "Plumber labour – bathroom refit (shower, sink, toilet)",
    people: [{ ref: "owner", days: 3 }],
    overtime: false,
    includes_tasks: [],
  },
  {
    kind: "material",
    description: "Shower unit – contractor supplied",
    quantity: 1,
    unit: "item",
    estimated_unit_cost_pence: 25000,
    supplied_by: "contractor",
    contractor_flag:
      "No shower unit specified in intake — confirm make, model and actual cost before issuing quote so the material line reflects the correct price.",
  },
  {
    kind: "material",
    description: "Sink – contractor supplied",
    quantity: 1,
    unit: "item",
    estimated_unit_cost_pence: 10000,
    supplied_by: "contractor",
    contractor_flag:
      "No sink specified in intake — confirm make, model and actual cost before issuing quote.",
  },
  {
    kind: "material",
    description: "Toilet – contractor supplied",
    quantity: 1,
    unit: "item",
    estimated_unit_cost_pence: 15000,
    supplied_by: "contractor",
    contractor_flag:
      "No toilet specified in intake — confirm make, model and actual cost before issuing quote.",
  },
  {
    kind: "provisional",
    description:
      "Miscellaneous fixings, fittings and consumables (pipe fittings, sealant, waste connectors, fixings etc.)",
    suggested_amount_pence: 5000,
    reason: "An allowance for small fittings not itemised.",
  },
];

/** The model's job-level notes (`draft.contractor_flags`): free text, no subject. */
export const jobFlags: string[] = [
  "Quote notes a 20% deposit — ensure your invoice template or quoting app applies this deposit term on issue.",
  "Material costs for shower, sink and toilet are placeholder estimates only. Confirm actual supply costs for all three items before sending this quote to the customer.",
];

export const compileContext: CompileContext = {
  day_rate: 400,
  overtime_rate: null,
  markup_pct: 100,
  team_members: [],
  rate_cards: [],
  known_material_prices: [],
  owner_label: "Owner",
  has_pricing_history: false,
  labour_plan: sowState.labour_plan ?? null,
  contractor_said: transcript,
};

/** The one stated price, and what the extractor makes of it. */
export const expectedStatedAmounts = [60000];

/**
 * The quote as it should read: one priced works line, and the provisional sum the
 * contractor did not price. Net GBP 600, VAT GBP 120, total GBP 720.
 */
export const expectedTotals = { subtotal: 600, vat: 120, total: 720 };

/**
 * What the contractor was shown, the twelve of them, as production recorded it.
 * Flags 11 and 12 are added after the compiler (the fixed-price guard and the
 * customer-details check), so the compiler's own output is 1-10.
 */
export const productionFlagCount = 12;
