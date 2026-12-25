/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

let pathname = "/dashboard";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));
vi.mock("@/lib/haptics", () => ({ tap: () => undefined }));

import { FloatingNav } from "@/components/ui/floating-nav";

afterEach(cleanup);

describe("FloatingNav", () => {
  it("offers Home, Jobs, Money and Settings and marks the current one", () => {
    pathname = "/jobs";
    render(<FloatingNav />);
    for (const name of ["Home", "Jobs", "Money", "Settings"]) {
      expect(screen.getByRole("link", { name })).toBeDefined();
    }
    expect(screen.getByRole("link", { name: "Jobs" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBeNull();
  });
  it("puts a mic that opens the voice hub on Home", () => {
    pathname = "/dashboard";
    render(<FloatingNav />);
    expect(screen.getByRole("link", { name: "Speak to Motko" }).getAttribute("href")).toBe("/motko");
  });
  it("has no mic on Settings", () => {
    pathname = "/settings";
    render(<FloatingNav />);
    expect(screen.queryByRole("link", { name: "Speak to Motko" })).toBeNull();
  });
  it("renders nothing on a job page", () => {
    pathname = "/jobs/3f2a";
    const { container } = render(<FloatingNav />);
    expect(container.innerHTML).toBe("");
  });
});
