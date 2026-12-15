/**
 * @vitest-environment happy-dom
 */

// DASH-1: the dashboard said "You're all square" with three finished quotes
// (£3,762) never sent. The ledger figure stays invoices-only; drafts are named
// in the zero state instead, linked to the oldest.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DashboardHero } from "@/components/ui/dashboard-hero";

afterEach(cleanup);

describe("DashboardHero with unsent drafts", () => {
  it("drafts only: headlines the unsent total, links to the oldest, not 'all square'", () => {
    render(
      <DashboardHero
        outstandingTotal={0}
        draftsTotal={3762}
        draftsCount={3}
        oldestDraftHref="/jobs/old/quote"
      />,
    );
    const link = screen.getByRole("link", { name: /£3,762\.00 in 3 quotes not sent yet/ });
    expect(link.getAttribute("href")).toBe("/jobs/old/quote");
    expect(screen.queryByText(/all square/i)).toBeNull();
  });

  it("outstanding only: the ledger figure is unchanged", () => {
    render(<DashboardHero outstandingTotal={500} />);
    expect(screen.getByText("£500.00")).toBeDefined();
    expect(screen.queryByText(/not sent yet/)).toBeNull();
  });

  it("outstanding wins over drafts: the ledger figure is not inflated", () => {
    render(<DashboardHero outstandingTotal={500} draftsTotal={900} draftsCount={1} />);
    expect(screen.getByText("£500.00")).toBeDefined();
    expect(screen.queryByText(/not sent yet/)).toBeNull();
  });

  it("uninvoiced only: still says every invoice is paid", () => {
    render(<DashboardHero outstandingTotal={0} uninvoicedTotal={1080} />);
    expect(screen.getByText(/Every invoice is paid/)).toBeDefined();
  });

  it("none: all square", () => {
    render(<DashboardHero outstandingTotal={0} />);
    expect(screen.getByText(/all square/i)).toBeDefined();
  });

  it("singular for one draft", () => {
    render(<DashboardHero outstandingTotal={0} draftsTotal={100} draftsCount={1} />);
    expect(screen.getByText(/in 1 quote not sent yet/)).toBeDefined();
  });
});
