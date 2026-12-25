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
    className={`relative flex min-h-[4.5rem] items-center justify-between gap-4 border-b border-line py-4 transition-colors duration-150 last:border-b-0 ${
      href ? "active:bg-surface" : ""
    }`}
  >
    <div className="flex min-w-0 flex-col gap-1">
      {href ? (
        <Link
          href={href}
          className="truncate text-lg font-bold text-ink after:absolute after:inset-0 after:content-['']"
        >
          {customerName}
        </Link>
      ) : (
        <span className="truncate text-lg font-bold text-ink">{customerName}</span>
      )}
      {(descriptor || dateLabel) && (
        <span className="truncate text-sm text-ink-2">
          {[descriptor, dateLabel].filter(Boolean).join(" · ")}
        </span>
      )}
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {yourMove && (
          <span className="inline-flex items-center rounded-pill bg-hivis px-3 py-1 text-xs font-semibold text-ink">
            Your move
          </span>
        )}
        {status && <StatusChip status={status} />}
        {forcedStages && forcedStages.length > 0 && (
          <span
            className="inline-flex items-center rounded-pill bg-hivis-soft px-3 py-1 text-xs font-semibold text-ink"
            title={`Skipped stages: ${forcedStages.join(", ")}`}
          >
            Incomplete sequence
          </span>
        )}
      </span>
    </div>
    <div className="relative z-10 flex shrink-0 flex-col items-end gap-1">
      {amount !== undefined && <Money amount={amount} />}
      {action}
    </div>
  </div>
);
