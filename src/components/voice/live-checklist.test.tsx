/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { EMPTY_SOW_STATE, mergeSowToolDelta } from "@/lib/schemas/sow";
import { LiveChecklist } from "./live-checklist";
import type { Ask } from "@/lib/voice/ask-policy";

afterEach(cleanup);

const row = (name: RegExp) => within(screen.getByRole("list", { name: "Quote checklist" })).getByText(name).closest("li") as HTMLElement;

describe("LiveChecklist", () => {
  it("shows every row, optional ones marked, all still to do on an empty call", () => {
    render(<LiveChecklist sow={null} ask={null} />);
    for (const label of ["Customer", "Job", "Price", "Crew", "Materials", "Dates"]) {
      expect(row(new RegExp(`^${label}$`))).toBeDefined();
    }
    expect(screen.getAllByText("(optional)")).toHaveLength(2);
    expect(screen.getAllByText("Still to do")).toHaveLength(8);
  });

  it("marks what is filled and what is being asked, in words", () => {
    const sow = mergeSowToolDelta(EMPTY_SOW_STATE, {
      customer_name: "Test Customer",
      rooms: [{ name: "Bathroom", work_items: ["Replace suite"] }],
    });
    const ask: Ask = { group: "pricing", text: "q", optional: false, attempt: 1 };
    render(<LiveChecklist sow={sow} ask={ask} />);
    expect(within(row(/Customer/)).getByText("Got it")).toBeDefined();
    expect(within(row(/Job/)).getByText("Got it")).toBeDefined();
    expect(within(row(/Price/)).getByText("Asking now")).toBeDefined();
    expect(within(row(/Crew/)).getByText("Still to do")).toBeDefined();
  });

  it("shows a declined slot as skipped, not as missing", () => {
    const sow = { ...EMPTY_SOW_STATE, declined_slots: ["working_dates" as const] };
    render(<LiveChecklist sow={sow} ask={null} />);
    expect(within(row(/Dates/)).getByText("Skipped")).toBeDefined();
  });

  it("the optional combined ask lights both optional rows", () => {
    const ask: Ask = { group: "extras", text: "q", optional: true, attempt: 1 };
    render(<LiveChecklist sow={EMPTY_SOW_STATE} ask={ask} />);
    expect(within(row(/Deadline and deposit/)).getByText("Asking now")).toBeDefined();
    expect(within(row(/Site address/)).getByText("Asking now")).toBeDefined();
  });
});
