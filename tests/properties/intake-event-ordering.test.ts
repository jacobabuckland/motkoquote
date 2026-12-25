import { describe, expect, it } from "vitest";
import { randomWalks, searchOrderings, type SearchResult, type Violation } from "../helpers/intake-search";

// Stage 1 item 5. Every ordering of the Realtime server's frames, the contractor,
// saves, timers and the Finish button, searched breadth-first with the machine's
// properties checked after every step. Per PR it runs to DEPTH 12 or MAX_STATES,
// whichever comes first; the nightly run raises both:
//
//   ORDERING_DEPTH=16 ORDERING_MAX_STATES=5000000 npx vitest run tests/properties
//
// A violation prints the SHORTEST ordering that reaches it (breadth-first finds
// that one first). Each one fixed becomes a pinned regression test in
// tests/regression/intake-ordering.test.ts.
const DEPTH = Number(process.env.ORDERING_DEPTH ?? "12");
const MAX_STATES = Number(process.env.ORDERING_MAX_STATES ?? "150000");

const WALKS = Number(process.env.ORDERING_WALKS ?? "4000");
const WALK_DEPTH = Number(process.env.ORDERING_WALK_DEPTH ?? "60");
const SEED = Number(process.env.ORDERING_SEED ?? "20261216");

const show = (r: { violations: Violation[] }): string =>
  r.violations
    .map((v) => `[${v.property}] ${v.detail}\n    ${v.trail.join("\n    ")}`)
    .join("\n\n");

const report = (r: SearchResult) =>
  console.log(
    `${r.variant}: ${r.statesExplored} states, depth ${r.depthCompleted} fully searched of ${r.depth}` +
      `${r.truncated ? " (stopped at the state cap)" : ""}, ${r.endedStates} ended, ${r.violations.length} violation(s)`,
  );

describe(`intake machine, every event ordering`, () => {
  it("v2 holds every property on every ordering searched", () => {
    const result = searchOrderings("v2", { depth: DEPTH, maxStates: MAX_STATES });
    report(result);
    expect(show(result)).toBe("");
  }, 600_000);

  it("v2 holds every property on seeded random walks far deeper than the search reaches", () => {
    const result = randomWalks("v2", { walks: WALKS, depth: WALK_DEPTH, seed: SEED });
    console.log(`v2 walks: ${result.walks} x up to ${result.depth} events, ${result.endedWalks} ended, seed ${SEED}`);
    expect(show(result)).toBe("");
  }, 600_000);

  it("v1 is searched too, and reported, but is not the target: it is the code in production until v2 clears its bar", () => {
    const result = searchOrderings("v1", { depth: DEPTH, maxStates: MAX_STATES });
    report(result);
    if (result.violations.length > 0) console.log(show(result));
    expect(result.statesExplored).toBeGreaterThan(1000);
  }, 600_000);
});
