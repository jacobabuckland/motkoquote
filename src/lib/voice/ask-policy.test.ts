import { describe, expect, it } from "vitest";
import { EMPTY_SOW_STATE, mergeSowToolDelta, type SowState } from "@/lib/schemas/sow";
import { emptyAskHistory, nextAsk, type AskGroup, type AskHistory } from "./ask-policy";

const withRoom = mergeSowToolDelta(EMPTY_SOW_STATE, {
  job_type: "bathroom",
  rooms: [{ name: "Bathroom", work_items: ["Replace suite"] }],
});

const walk = (sow: SowState, history: AskHistory = emptyAskHistory()): AskGroup[] => {
  const order: AskGroup[] = [];
  let current = sow;
  for (let i = 0; i < 20; i += 1) {
    const ask = nextAsk(current, history);
    if (!ask) break;
    order.push(ask.group);
    history.attempts[ask.group] = ask.attempt;
    // Pretend the contractor answered nothing: only attempts move.
    current = { ...current };
  }
  return order;
};

describe("nextAsk", () => {
  it("asks for the description first, until a room exists", () => {
    expect(nextAsk(null, emptyAskHistory())?.group).toBe("description");
    expect(nextAsk(EMPTY_SOW_STATE, emptyAskHistory())?.group).toBe("description");
    expect(nextAsk(withRoom, emptyAskHistory())?.group).toBe("customer_name");
  });

  it("goes name, pricing, crew, materials, dates, then the combined optional ask", () => {
    const order = walk(withRoom);
    const firstOfEach = [...new Set(order)];
    expect(firstOfEach).toEqual([
      "customer_name",
      "pricing",
      "crew",
      "materials",
      "dates",
      "extras",
    ]);
  });

  it("asks each group at most twice, and the optional one once", () => {
    const order = walk(withRoom);
    for (const group of ["customer_name", "pricing", "crew", "materials", "dates"] as const) {
      expect(order.filter((g) => g === group)).toHaveLength(2);
    }
    expect(order.filter((g) => g === "extras")).toHaveLength(1);
  });

  it("skips what the SoW already holds", () => {
    const sow = mergeSowToolDelta(withRoom, {
      customer_name: "Test Customer",
      pricing: { mode: "fixed", fixed_amount: 600 },
      labour_plan: { people_count: 1, crew_description: "just me", working_dates: "26 Jan" },
    });
    expect(nextAsk(sow, emptyAskHistory())?.group).toBe("materials");
  });

  it("never re-asks a declined slot", () => {
    const sow: SowState = { ...withRoom, declined_slots: ["working_dates", "crew"] };
    const order = walk(sow);
    expect(order).not.toContain("dates");
    expect(order).not.toContain("crew");
  });

  it("the site address is an optional, declinable part of the last ask only", () => {
    const sow = mergeSowToolDelta(withRoom, {
      customer_name: "Test Customer",
      pricing: { mode: "fixed", fixed_amount: 600 },
      labour_plan: { people_count: 1, crew_description: "just me", working_dates: "26 Jan" },
      materials_supply: { responsibility: "contractor", contractor_supplied: ["shower unit"] },
      materials_mentioned: ["shower unit"],
      agreed_costs: { nothing_agreed: true },
      deadline: { job_by: "end of January" },
    });
    const ask = nextAsk(sow, emptyAskHistory());
    expect(ask?.group).toBe("extras");
    expect(ask?.optional).toBe(true);
    expect(ask?.text).toMatch(/site address/i);
    expect(ask?.text).toMatch(/later/i);
    expect(nextAsk(sow, { attempts: { extras: 1 } })).toBeNull();
  });

  it("is pure: the same inputs give the same ask", () => {
    const h = emptyAskHistory();
    expect(nextAsk(withRoom, h)).toEqual(nextAsk(withRoom, h));
    expect(h).toEqual(emptyAskHistory());
  });
});
