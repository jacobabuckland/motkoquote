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
  it("offers motko, Jobs and Money and marks the current one", () => {
    pathname = "/jobs";
    render(<FloatingNav />);
    for (const name of ["motko", "Jobs", "Money"]) {
      expect(screen.getByRole("link", { name })).toBeDefined();
    }
    expect(screen.getByRole("link", { name: "Jobs" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "motko" }).getAttribute("aria-current")).toBeNull();
  });
  it("puts a mic in the bar on Jobs that opens the assistant listening", () => {
    pathname = "/jobs";
    render(<FloatingNav />);
    expect(screen.getByRole("link", { name: "Speak to motko" }).getAttribute("href")).toBe("/dashboard?listen=1");
  });
  it("has no bar mic on the motko tab, where the composer has its own", () => {
    pathname = "/dashboard";
    render(<FloatingNav />);
    expect(screen.queryByRole("link", { name: "Speak to motko" })).toBeNull();
  });
  it("renders nothing on a job page", () => {
    pathname = "/jobs/3f2a";
    const { container } = render(<FloatingNav />);
    expect(container.innerHTML).toBe("");
  });
});
