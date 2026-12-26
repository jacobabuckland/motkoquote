import { Check, Circle, CircleDot, TriangleAlert } from "lucide-react";

// One status vocabulary for quotes, contracts and invoices, used identically on
// the trade's screens and the customer's pages.
//
// Colour carries whose move it is, and an icon carries it too, so a chip
// survives bright sun, greyscale and colour blindness:
//
//   move     the contractor owes an action: hi-vis-soft with ink
//   done     settled or positive: paid green
//   waiting  with the customer, or history: quiet surface
//   red      overdue, declined or expired

export type StatusLabel =
  | "Draft"
  | "Sent"
  | "Viewed"
  | "Accepted"
  | "Signed"
  | "Work complete"
  | "Paid"
  | "Awaiting payment"
  | "Awaiting signature"
  | "Overdue"
  | "Declined"
  | "Expired"
  | "Archived";

type Tone = "neutral" | "green" | "move" | "red";

const toneOf: Record<StatusLabel, Tone> = {
  Draft: "move",
  Overdue: "red",
  Accepted: "green",
  Signed: "green",
  "Work complete": "green",
  Paid: "green",
  Sent: "neutral",
  Viewed: "neutral",
  "Awaiting payment": "neutral",
  "Awaiting signature": "neutral",
  Archived: "neutral",
  Declined: "red",
  Expired: "red",
};

const chipClasses: Record<Tone, string> = {
  neutral: "bg-surface text-ink-2",
  green: "bg-paid-soft text-paid",
  move: "bg-hivis-soft text-ink",
  red: "bg-red-soft text-red-ink",
};

const iconOf = (tone: Tone) => {
  const cls = "h-4 w-4 shrink-0";
  if (tone === "green") return <Check aria-hidden className={cls} strokeWidth={2.25} />;
  if (tone === "move") return <CircleDot aria-hidden className={cls} strokeWidth={2.25} />;
  if (tone === "red") return <TriangleAlert aria-hidden className={cls} strokeWidth={2.25} />;
  return <Circle aria-hidden className={cls} strokeWidth={2.25} />;
};

export const StatusChip = ({ status }: { status: StatusLabel }) => {
  const tone = toneOf[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-pill px-3 py-1 text-xs font-semibold ${chipClasses[tone]}`}
    >
      {iconOf(tone)}
      {status}
    </span>
  );
};
