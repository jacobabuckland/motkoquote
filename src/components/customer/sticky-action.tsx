import type { ReactNode } from "react";

// The one thing a customer is here to do (Accept, Sign, Pay) stays at the foot
// of the screen while they read, with the quieter choice beneath it. White,
// with a top divider and the home-indicator inset, like the trade's tab bar.
export const StickyAction = ({ children }: { children: ReactNode }) => (
  <div className="sticky bottom-0 z-30 -mx-5 border-t border-line bg-canvas px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
    <div className="mx-auto flex w-full max-w-xl flex-col gap-1">{children}</div>
  </div>
);

// A finished state, said once and plainly: accepted, signed, declined,
// withdrawn, no longer open. Never a button.
export const OutcomePanel = ({
  tone,
  title,
  children,
}: {
  tone: "done" | "quiet" | "stop";
  title: string;
  children?: ReactNode;
}) => (
  <div
    role="status"
    className={`flex flex-col gap-1 rounded-xl p-5 ${
      tone === "done"
        ? "bg-paid-soft text-paid"
        : tone === "stop"
          ? "bg-red-soft text-red-ink"
          : "bg-surface text-ink"
    }`}
  >
    <p className="text-xl font-bold">{title}</p>
    {children && <div className="text-base">{children}</div>}
  </div>
);
