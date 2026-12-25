import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";

type Props = {
  backHref?: string;
  backLabel?: string;
  title?: ReactNode;
  action?: ReactNode;
};

// One canonical top bar for screens that aren't inside the authenticated AppHeader
// (e.g. a back link on the new-quote and job-detail flows).
export const PageHeader = ({
  backHref,
  backLabel = "Back",
  title,
  action,
}: Props) => (
  <header className="bg-canvas">
    {/* The top bar carries the top inset (--safe-top) so it clears the notch. */}
    <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3 px-5 pb-2 pt-[max(1rem,var(--safe-top))]">
      <div className="flex items-center gap-3">
        {backHref && (
          <Link
            href={backHref}
            className="inline-flex min-h-12 items-center gap-1 text-base font-semibold text-ink"
          >
            <ChevronLeft aria-hidden className="h-5 w-5" />
            {backLabel}
          </Link>
        )}
        {title && <span className="text-base font-bold">{title}</span>}
      </div>
      {action}
    </div>
  </header>
);
