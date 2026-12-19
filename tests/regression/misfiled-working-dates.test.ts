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

describe("values the model gets slightly wrong must not cost the whole field", () => {
  it("keeps the crew when duration_days is 0", () => {
    const sow = mergeSowToolDelta(null, {
      job_type: "plastering",
      labour_plan: { crew_description: "just me", people_count: 1, duration_days: 0 },
    });
    expect(sow.labour_plan?.crew_description).toBe("just me");
    expect(sow.labour_plan?.duration_days ?? null).toBeNull();
  });
  it("joins an address sent as an object", () => {
    const sow = mergeSowToolDelta(null, {
      job_type: "plastering",
      site_address: { line1: "1 Test Street", postcode: "AB1 2CD" },
    });
    expect(sow.site_address).toBe("1 Test Street, AB1 2CD");
  });
});

describe("crew_days with a zero-day entry", () => {
  it("drops the entry and keeps the rest of the plan", () => {
    const sow = mergeSowToolDelta(null, {
      job_type: "plumbing",
      labour_plan: {
        crew_description: "me and Dev",
        crew_days: [{ name: "me", days: 2 }, { name: "Dev", days: 0 }],
      },
    });
    expect(sow.labour_plan?.crew_description).toBe("me and Dev");
    expect(sow.labour_plan?.crew_days).toEqual([{ name: "me", days: 2 }]);
  });
});
