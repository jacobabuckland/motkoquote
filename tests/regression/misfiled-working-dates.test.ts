import { describe, expect, it } from "vitest";
import { getUnansweredChecklistQuestions, mergeSowToolDelta } from "@/lib/schemas/sow";

describe("working dates filed at the top level of an update_sow call", () => {
  it("land in labour_plan and close the slot", () => {
    const sow = mergeSowToolDelta(null, { job_type: "bathroom", working_dates: "starting 26th January" });
    expect(sow.labour_plan?.working_dates).toBe("starting 26th January");
    expect(getUnansweredChecklistQuestions(sow)).not.toContain("working_dates");
  });
  it("keep an explicit labour_plan value over the misfiled one", () => {
    const sow = mergeSowToolDelta(null, {
      working_dates: "later",
      labour_plan: { working_dates: "26th January" },
    });
    expect(sow.labour_plan?.working_dates).toBe("26th January");
  });
  it("ignore a blank value", () => {
    const sow = mergeSowToolDelta(null, { working_dates: "  " });
    expect(sow.labour_plan?.working_dates ?? null).toBeNull();
  });
});

describe("declined_slots with a stray entry", () => {
  it("keeps the real slot and drops the unknown name", () => {
    const sow = mergeSowToolDelta(null, {
      job_type: "plastering",
      declined_slots: ["agreed_costs", "site_address", "deposit"],
    });
    expect(sow.declined_slots).toEqual(["agreed_costs"]);
  });
});
