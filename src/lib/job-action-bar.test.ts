import { describe, expect, it } from "vitest";
import { jobBarPrimaryLabel, telHref } from "./job-action-bar";

describe("jobBarPrimaryLabel", () => {
  it("names the contractor's next move", () => {
    expect(jobBarPrimaryLabel("draft_quote")).toBe("Price it up");
    expect(jobBarPrimaryLabel("accepted_need_contract")).toBe("Next: send contract");
    expect(jobBarPrimaryLabel("work_complete")).toBe("Next: raise final invoice");
    expect(jobBarPrimaryLabel("invoice_overdue")).toBe("Next: mark as paid");
  });
  it("offers nothing while the customer holds the move, or when done", () => {
    for (const s of ["quote_sent", "contract_sent", "quote_declined", "quote_archived", "paid"] as const) {
      expect(jobBarPrimaryLabel(s), s).toBeNull();
    }
  });
});

describe("telHref", () => {
  it("builds a dialable link", () => {
    expect(telHref("07700 900123")).toBe("tel:07700900123");
    expect(telHref("+44 7700 900123")).toBe("tel:+447700900123");
  });
  it("gives no link for a missing or implausible number", () => {
    expect(telHref(null)).toBeNull();
    expect(telHref("")).toBeNull();
    expect(telHref("call me")).toBeNull();
  });
});
