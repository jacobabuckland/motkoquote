"use client";

import Link from "next/link";
import { tap, press } from "@/lib/haptics";

type Props = {
  /** The primary's label, or null when the contractor has nothing to do. */
  primaryLabel: string | null;
  /** The element id of the Actions card the primary takes you to. */
  targetId: string;
  /** When set, the primary navigates here instead of scrolling to the card. */
  primaryHref?: string;
  /** A tel: href, or null when there is no usable number. */
  telHref: string | null;
  customerFirstName: string;
};

// The job page's floating bar: one primary (the same single next step the
// Actions card holds) and two quiet secondaries. It carries no form and no
// destructive action, by design: those stay in the card.
export const JobActionBar = ({ primaryLabel, targetId, primaryHref, telHref, customerFirstName }: Props) => {
  const goToActions = () => {
    press();
    const el = document.getElementById(targetId);
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
  };

  return (
    <>
      <div aria-hidden="true" className="h-[calc(5.5rem+env(safe-area-inset-bottom))]" />
      <div
        role="toolbar"
        aria-label="Job actions"
        className="floating-rise fixed inset-x-0 z-40 mx-auto flex w-[min(calc(100%-2.5rem),26rem)] items-center gap-1.5 rounded-2xl bg-ink p-1.5 shadow-elevated bottom-[calc(0.75rem+env(safe-area-inset-bottom))]"
      >
        <Link
          href="/jobs"
          onClick={() => tap()}
          className="flex min-h-12 items-center justify-center rounded-xl px-4 text-sm font-medium text-ground active:bg-ground/10"
        >
          Jobs
        </Link>
        {telHref && (
          <a
            href={telHref}
            onClick={() => tap()}
            aria-label={`Call ${customerFirstName}`}
            className="flex min-h-12 items-center justify-center rounded-xl px-4 text-sm font-medium text-ground active:bg-ground/10"
          >
            Call
          </a>
        )}
        {primaryLabel && primaryHref && (
          <Link
            href={primaryHref}
            onClick={() => press()}
            className="ml-auto flex min-h-[3.25rem] flex-1 items-center justify-center rounded-xl bg-green px-4 text-sm font-semibold text-white transition-transform duration-150 active:scale-[0.98]"
          >
            {primaryLabel}
          </Link>
        )}
        {primaryLabel && !primaryHref && (
          <button
            type="button"
            onClick={goToActions}
            className="ml-auto flex min-h-[3.25rem] flex-1 items-center justify-center rounded-xl bg-green px-4 text-sm font-semibold text-white transition-transform duration-150 active:scale-[0.98]"
          >
            {primaryLabel}
          </button>
        )}
      </div>
    </>
  );
};
