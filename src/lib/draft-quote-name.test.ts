import { describe, expect, it } from "vitest";
import { draftQuoteName } from "@/lib/draft-quote-name";

describe("draftQuoteName", () => {
  // The VOICE-3 case: the call asked for the name, heard it, and recorded it in
  // the statement of work. No customers row exists yet -- drafting never makes
  // one -- so without this the dashboard says "Untitled quote".
  it("uses the name captured on the call when there is no customer row", () => {
    expect(draftQuoteName(null, { customer_name: "Test Customer" })).toBe("Test Customer");
    expect(draftQuoteName(undefined, { customer_name: "Test Customer" })).toBe("Test Customer");
  });

  it("prefers the customer row, which the contractor may have corrected since", () => {
    expect(draftQuoteName("Corrected Name", { customer_name: "Misheard Name" })).toBe("Corrected Name");
  });

  it("falls through a blank customer row to the captured name", () => {
    expect(draftQuoteName("", { customer_name: "Test Customer" })).toBe("Test Customer");
    expect(draftQuoteName("   ", { customer_name: "Test Customer" })).toBe("Test Customer");
  });

  it("trims what it returns", () => {
    expect(draftQuoteName("  Row Name  ", null)).toBe("Row Name");
    expect(draftQuoteName(null, { customer_name: "  Captured Name " })).toBe("Captured Name");
  });

  it("is null when no name exists anywhere, so the row can say Untitled quote", () => {
    expect(draftQuoteName(null, {})).toBeNull();
    expect(draftQuoteName(null, { customer_name: "" })).toBeNull();
    expect(draftQuoteName(null, { customer_name: "   " })).toBeNull();
    expect(draftQuoteName(null, null)).toBeNull();
  });

  // sow_json is a jsonb column typed `unknown` on this page: nothing guarantees
  // its shape, and a dashboard row must not throw on a malformed one.
  it.each([
    ["undefined", undefined],
    ["a string", "customer_name"],
    ["a number", 7],
    ["an array", ["Test Customer"]],
    ["a non-string name", { customer_name: 42 }],
    ["a null name", { customer_name: null }],
  ])("is null, without throwing, for %s", (_label, sow) => {
    expect(draftQuoteName(null, sow)).toBeNull();
  });
});
