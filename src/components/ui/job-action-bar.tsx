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

  const primaryClass =
    "flex h-14 flex-1 items-center justify-center rounded-pill bg-green px-4 text-center text-base leading-tight font-semibold text-white transition-colors duration-150 active:bg-green-press";
  return (
    <>
      <div aria-hidden="true" className="h-[calc(5.5rem+env(safe-area-inset-bottom))]" />
      <div
        role="toolbar"
        aria-label="Job actions"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-canvas pb-[env(safe-area-inset-bottom)]"
      >
        <div className="mx-auto flex w-full max-w-xl items-center gap-2 px-5 py-3">
          {telHref && (
            <a
              href={telHref}
              onClick={() => tap()}
              aria-label={`Call ${customerFirstName}`}
              className="flex h-12 items-center justify-center rounded-pill bg-surface px-5 text-base font-semibold text-ink active:bg-surface-press"
            >
              Call
            </a>
          )}
          {primaryLabel && primaryHref && (
            <Link href={primaryHref} onClick={() => press()} className={primaryClass}>
              {primaryLabel}
            </Link>
          )}
          {primaryLabel && !primaryHref && (
            <button type="button" onClick={goToActions} className={primaryClass}>
              {primaryLabel}
            </button>
          )}
        </div>
      </div>
    </>
  );
};
