/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/lib/haptics", () => ({ tap: () => undefined, press: () => undefined }));

import { JobActionBar } from "@/components/ui/job-action-bar";

afterEach(cleanup);

describe("JobActionBar", () => {
  it("links a draft's primary to the editor", () => {
    render(
      <JobActionBar primaryLabel="Price it up" primaryHref="/jobs/1/quote" targetId="job-actions" telHref={null} customerFirstName="Test" />,
    );
    expect(screen.getByRole("link", { name: "Price it up" }).getAttribute("href")).toBe("/jobs/1/quote");
  });
  it("scrolls to the Actions card for any other primary", () => {
    const scroll = vi.fn();
    document.body.insertAdjacentHTML("beforeend", '<div id="job-actions"></div>');
    (document.getElementById("job-actions") as HTMLElement).scrollIntoView = scroll;
    render(<JobActionBar primaryLabel="Next: send contract" targetId="job-actions" telHref={null} customerFirstName="Test" />);
    fireEvent.click(screen.getByRole("button", { name: "Next: send contract" }));
    expect(scroll).toHaveBeenCalledTimes(1);
    document.getElementById("job-actions")?.remove();
  });
  it("shows a Call link only when there is a number, and no primary when the customer holds the move", () => {
    render(<JobActionBar primaryLabel={null} targetId="job-actions" telHref="tel:07700900123" customerFirstName="Test" />);
    expect(screen.getByRole("link", { name: "Call Test" }).getAttribute("href")).toBe("tel:07700900123");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
