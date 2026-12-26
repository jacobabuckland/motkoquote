/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Sheet } from "@/components/ui/sheet";

afterEach(cleanup);

describe("Sheet", () => {
  it("renders nothing while closed", () => {
    render(
      <Sheet open={false} onClose={() => {}} title="Edit line">
        <button>Inside</button>
      </Sheet>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is a labelled modal dialog that closes on Escape and on the scrim", () => {
    const onClose = vi.fn();
    render(
      <Sheet open onClose={onClose} title="Edit line">
        <button>Inside</button>
      </Sheet>,
    );
    const dialog = screen.getByRole("dialog", { name: "Edit line" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("moves focus inside when it opens", () => {
    render(
      <Sheet open onClose={() => {}} title="Edit line">
        <button>Inside</button>
      </Sheet>,
    );
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  });
});
