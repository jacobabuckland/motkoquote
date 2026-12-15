import { describe, expect, it } from "vitest";
import {
  EMPTY_SOW_STATE,
  REQUIRED_CHECKLIST_QUESTIONS,
  getUnansweredRequiredChecklistQuestions,
  type SowState,
} from "@/lib/schemas/sow";

/**
 * `wrap_incomplete: false` has to mean the call captured the required slots.
 *
 * It didn't. The client accumulated the flag in whichever branch remembered —
 * the channel-already-gone path and the detour timeout — and both computed it
 * from the set FILTERED by askedRequiredSlotsRef. So a slot that was asked and
 * never answered dropped out of the flag as well as out of the detour, and the
 * call reported a clean wrap having captured nothing.
 *
 * Production, since the flag shipped on 1 Sep: seven calls, of which THREE
 * ended `wrap_incomplete: false` with `unasked_required: []` while missing three
 * or four required slots each — 30faef2a (3 Sep) and 0662f78c (1 Sep) both
 * without a crew answer and without materials. `declined_slots` is empty on all
 * 24 SoWs in the table, so not one of those was a refusal.
 *
 * Asked-once still governs whether the detour ASKS again. It never governed
 * whether we KNOW, and the fix is to stop letting it: finishConversation derives
 * the flag from the final SoW state, at the one point every ending funnels
 * through.
 */

const sow = (over: Partial<SowState>): SowState => ({ ...EMPTY_SOW_STATE, ...over });

/** A SoW with every required slot answered. */
const complete = (): SowState =>
  sow({
    labour_plan: {
      crew_description: "me and Liam",
      duration_days: 4,
      working_dates: "Monday and Tuesday",
      people_count: 2,
    },
    pricing: { mode: "days", fixed_amount: null },
    materials_supply: {
      responsibility: "contractor",
      contractor_supplied: ["Plaster"],
      customer_supplied: [],
    },
    agreed_costs: { day_rate: null, fixed_price: null, deposit_amount: null, deposit_pct: null, notes: undefined, nothing_agreed: true },
  });

describe("what the required set actually is", () => {
  it("is six slots, not the three the client's comment named for months", () => {
    // `material_prices` joined on 22 Sep: the materials slot asks who supplies
    // them and how many, never what they cost, and Motko does not invent that
    // figure -- so the contractor priced their own materials by hand on a
    // quote they had just talked through. See sow.ts for the four cases where
    // it is already answered and therefore never asked.
    expect(REQUIRED_CHECKLIST_QUESTIONS).toEqual([
      "crew",
      "duration",
      "materials_supply",
      "material_prices",
      "working_dates",
      "agreed_costs",
    ]);
  });

  it("reports nothing outstanding when they are all answered", () => {
    expect(getUnansweredRequiredChecklistQuestions(complete())).toEqual([]);
  });
});

describe("job 30faef2a's shape — crew and materials never captured", () => {
  const asProduction = (): SowState => {
    const state = complete();
    return sow({
      ...state,
      labour_plan: { ...state.labour_plan!, crew_description: undefined },
      materials_supply: null,
      agreed_costs: null,
    });
  };

  it("is three required slots short", () => {
    expect(getUnansweredRequiredChecklistQuestions(asProduction())).toEqual([
      "crew",
      "materials_supply",
      "agreed_costs",
    ]);
  });

  it("stays short however many of them were ASKED", () => {
    // The whole defect in one assertion. The old flag was the unanswered set
    // minus the asked set, so asking all three and landing none of them
    // produced an empty flag — a clean wrap over a call that captured nothing.
    // Nothing in this function takes an asked-set, and that is the point.
    const outstanding = getUnansweredRequiredChecklistQuestions(asProduction());
    expect(outstanding.length).toBeGreaterThan(0);
  });
});

describe("a decline is not a gap", () => {
  it("drops a slot the contractor explicitly refused", () => {
    // D14. A refusal is an answer, so it must not raise the flag — otherwise
    // the fix above would flag every call where someone said "leave it".
    const state = complete();
    const refused = sow({
      ...state,
      agreed_costs: null,
      declined_slots: ["agreed_costs"],
    });
    expect(getUnansweredRequiredChecklistQuestions(refused)).toEqual([]);
  });

  it("but an empty declined_slots does not excuse an absent answer", () => {
    // Which is the production case: declined_slots is empty on all 24 SoWs.
    const state = complete();
    expect(
      getUnansweredRequiredChecklistQuestions(sow({ ...state, agreed_costs: null })),
    ).toEqual(["agreed_costs"]);
  });
});

/**
 * The flag is derived in one place: the machine's finish, from the FINAL SoW.
 *
 * These used to read the component's source text and match the shape of
 * `finishConversation` -- which pinned where the code was written, not what it
 * did, and broke the moment the conversation moved into the VOICE-4 machine.
 * They now drive a scripted call and read what the call reports.
 */
describe("the call derives it in one place", () => {
  it("reports every required slot still open on the final SoW", async () => {
    const { createFakeRealtime } = await import("../helpers/fake-realtime");
    const { EMPTY_SOW_STATE } = await import("@/lib/schemas/sow");
    const call = createFakeRealtime({ sow: EMPTY_SOW_STATE });
    call.connect();
    call.closeChannel();
    call.feed({ type: "finish_pressed" });

    expect(call.finishes).toHaveLength(1);
    expect(call.finishes[0]?.unaskedRequired).toEqual(
      getUnansweredRequiredChecklistQuestions(EMPTY_SOW_STATE),
    );
  });

  it("never subtracts the asked set from the flag", async () => {
    // The regression itself: a slot ASKED and never answered must still be
    // reported. The detour asks every open slot, the contractor answers nothing,
    // and the call ends -- the flag has to list all of them.
    const { createFakeRealtime } = await import("../helpers/fake-realtime");
    const { EMPTY_SOW_STATE } = await import("@/lib/schemas/sow");
    const { WRAP_DETOUR_TIMEOUT_MS } = await import("@/lib/voice/intake-machine");
    const call = createFakeRealtime({ sow: EMPTY_SOW_STATE });
    call.connect();
    call.feed({ type: "finish_pressed" }); // detour asks everything open
    call.motkoSays("Quick last bits: crew, materials, dates?");
    expect(call.state.askedRequiredSlots.length).toBeGreaterThan(0);

    call.advance(WRAP_DETOUR_TIMEOUT_MS);

    expect(call.finishes).toHaveLength(1);
    expect(call.finishes[0]?.unaskedRequired).toEqual(
      getUnansweredRequiredChecklistQuestions(EMPTY_SOW_STATE),
    );
  });

  it("marks a slot asked only after the ask has actually gone out", async () => {
    const { createFakeRealtime } = await import("../helpers/fake-realtime");
    const { EMPTY_SOW_STATE } = await import("@/lib/schemas/sow");
    const call = createFakeRealtime({ sow: EMPTY_SOW_STATE });
    call.connect();
    call.feed({ type: "finish_pressed" });

    // Sent (queued behind the opener or out), and only then marked.
    expect(call.sent.some((r) => r.instructions)).toBe(true);
    expect(call.state.askedRequiredSlots.length).toBeGreaterThan(0);
  });

  it("treats a channel that refused the send as an ask that never happened", async () => {
    const { createFakeRealtime } = await import("../helpers/fake-realtime");
    const { EMPTY_SOW_STATE } = await import("@/lib/schemas/sow");
    const call = createFakeRealtime({ sow: EMPTY_SOW_STATE });
    call.connect();
    call.closeChannel();
    call.feed({ type: "finish_pressed" });

    expect(call.state.askedRequiredSlots).toEqual([]);
    expect(call.sent.filter((r) => r.instructions)).toHaveLength(0);
    expect(call.finishes).toHaveLength(1); // no detour, no waiting out a backstop
  });
});
