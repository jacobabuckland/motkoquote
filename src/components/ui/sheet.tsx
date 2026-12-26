"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

// A bottom sheet. Rises from the bottom edge, traps focus while open, closes on
// Escape or a tap on the scrim, and returns focus to whatever opened it.
// `tone="dark"` is the near-black sheet the listening state uses.
type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  tone?: "light" | "dark";
  /** A taller sheet that fills most of the screen. */
  tall?: boolean;
};

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const Sheet = ({ open, onClose, title, children, tone = "light", tall = false }: Props) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    returnTo.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel)?.focus();

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      if (e.shiftKey && document.activeElement === firstEl) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      returnTo.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  const dark = tone === "dark";
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center">
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-ink/50"
        onClick={onClose}
        data-testid="sheet-scrim"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`sheet-rise relative flex w-full max-w-2xl flex-col rounded-t-xl px-5 pt-4 shadow-float outline-none pb-[max(1.25rem,env(safe-area-inset-bottom))] ${
          dark ? "bg-ink text-white" : "bg-canvas text-ink"
        } ${tall ? "h-[88dvh]" : "max-h-[88dvh]"}`}
      >
        <div
          aria-hidden="true"
          className={`mx-auto mb-3 h-1.5 w-10 shrink-0 rounded-pill ${dark ? "bg-white/30" : "bg-line"}`}
        />
        <h2 id={titleId} className={`mb-3 text-xl font-bold ${dark ? "text-white" : "text-ink"}`}>
          {title}
        </h2>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
};
