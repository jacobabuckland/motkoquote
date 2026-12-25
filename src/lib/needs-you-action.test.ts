import { describe, expect, it } from "vitest";
import { needsYouActionLabel } from "./needs-you-action";

describe("needsYouActionLabel", () => {
  it("names the move for each situation that needs the contractor", () => {
    expect(needsYouActionLabel("draft_quote")).toBe("Finish and send the quote");
    expect(needsYouActionLabel("invoice_overdue")).toBe("Chase the payment");
  });
  it("falls back to opening the job", () => {
    expect(needsYouActionLabel("paid")).toBe("Open the job");
  });
});
