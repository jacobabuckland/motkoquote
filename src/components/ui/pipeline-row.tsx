import type { ReactNode } from "react";
import Link from "next/link";
import { StatusChip, type StatusLabel } from "./status-chip";
import { Money } from "./money";

// The canonical list row: a full-width row with a divider, no box. Who it's
// for (large), what it is and when (beneath), what it's worth (right, display
// type), and one status chip. A row waiting on the CONTRACTOR carries a
// hi-vis "Your move" chip; one waiting on a customer stays quiet.
//
// The whole row is the tap target. The name carries a stretched pseudo-element
// rather than the row being wrapped in an anchor, so the action slot stays
// independently tappable without nesting anchors.
type Props = {
  customerName: string;
  href?: string;
  descriptor?: string;
  amount?: number;
  status?: StatusLabel;
  dateLabel?: string;
  action?: ReactNode;
  /** True when this row is waiting on the CONTRACTOR. */
  yourMove?: boolean;
  /** Stages that were forced for monotonicity (skipped but shown as complete). */
  forcedStages?: string[];
};

export const PipelineRow = ({
  customerName,
  href,
  descriptor,
  amount,
  status,
  dateLabel,
  action,
  yourMove = false,
  forcedStages,
}: Props) => (
  <div
    className={`relative flex flex-col gap-1.5 border-b border-line py-4 transition-colors duration-150 last:border-b-0 ${
      href ? "active:bg-surface" : ""
    }`}
  >
    <div className="flex items-baseline justify-between gap-4">
      {href ? (
        <Link
          href={href}
          className="min-w-0 truncate text-lg font-bold text-ink after:absolute after:inset-0 after:content-['']"
        >
          {customerName}
        </Link>
      ) : (
        <span className="min-w-0 truncate text-lg font-bold text-ink">{customerName}</span>
      )}
      {amount !== undefined && <Money amount={amount} className="shrink-0" />}
    </div>
    {(descriptor || dateLabel) && (
      <span className="truncate text-base text-ink-2">
        {[descriptor, dateLabel].filter(Boolean).join(" · ")}
      </span>
    )}
    <div className="relative z-10 mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <span className="flex flex-wrap items-center gap-2">
        {yourMove && (
          <span className="inline-flex items-center rounded-pill bg-hivis px-3 py-1 text-sm font-semibold text-ink">
            Your move
          </span>
        )}
        {status && <StatusChip status={status} />}
        {forcedStages && forcedStages.length > 0 && (
          <span
            className="inline-flex items-center rounded-pill bg-hivis-soft px-3 py-1 text-sm font-semibold text-ink"
            title={`Skipped stages: ${forcedStages.join(", ")}`}
          >
            Incomplete sequence
          </span>
        )}
      </span>
      {action}
    </div>
  </div>
);
