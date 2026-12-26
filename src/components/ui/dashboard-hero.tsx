import Link from "next/link";
import { formatGBP } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { getGreeting } from "@/lib/greeting";

interface DashboardHeroProps {
  outstandingTotal: number;
  /**
   * Agreed on a signed contract and not yet invoiced. NOT a receivable, and
   * deliberately not added to `outstandingTotal` — the customer has been asked
   * for nothing and owes nothing yet. It exists here only so the zero state
   * stops claiming "nothing outstanding" over money the contractor has not
   * billed: a £1,440 job whose £360 deposit had settled read as all square
   * while £1,080 sat uninvoiced and on no screen in the app (reported 13 Sep).
   */
  uninvoicedTotal?: number;
  /**
   * Priced quotes that were drafted and never sent. Not a receivable and not
   * added to `outstandingTotal`, for the same reason as `uninvoicedTotal`; it
   * exists so the zero state stops saying "all square" over quotes the
   * contractor has finished and not sent (Dec review, DASH-1: three drafts
   * worth £3,762 sat under "You're all square").
   */
  draftsTotal?: number;
  draftsCount?: number;
  /** Where the oldest unsent draft lives; the headline links to it. */
  oldestDraftHref?: string;
  /** How many invoices make up the outstanding total. */
  invoiceCount?: number;
}

// THE LEDGER FIGURE: the one element motko is remembered by. It sits on the
// green block that opens Home and Money, in white. The wording of every case
// below was added to fix a real bug (the zero state saying "all square" over
// unsent drafts or unbilled work), so the cases and their words are unchanged.
export function DashboardHero({
  outstandingTotal,
  uninvoicedTotal = 0,
  draftsTotal = 0,
  draftsCount = 0,
  oldestDraftHref,
  invoiceCount,
}: DashboardHeroProps) {
  if (outstandingTotal === 0) {
    if (draftsCount > 0 && draftsTotal > 0) {
      const headline = `${formatGBP(draftsTotal)} in ${draftsCount} ${
        draftsCount === 1 ? "quote" : "quotes"
      } not sent yet`;
      return (
        <div className="flex flex-col gap-2">
          <p className="display text-3xl">
            {oldestDraftHref ? (
              <Link href={oldestDraftHref} className="underline-offset-4 hover:underline">
                {headline}
              </Link>
            ) : (
              headline
            )}
          </p>
          <p className="text-base text-on-green-2">
            Every invoice you&apos;ve sent has been paid.
            {uninvoicedTotal > 0
              ? ` ${formatGBP(uninvoicedTotal)} of agreed work hasn't been invoiced yet.`
              : ""}
          </p>
        </div>
      );
    }
    if (uninvoicedTotal > 0) {
      return (
        <div className="flex flex-col gap-2">
          <p className="display text-3xl">Every invoice is paid</p>
          {/* The explicit {" "} guards the space between the amount and the
              text on the next line, which JSX does not always keep. */}
          <p className="text-base text-on-green-2">
            {formatGBP(uninvoicedTotal)}
            {" of agreed work hasn't been invoiced yet. Raise it when the job's done."}
          </p>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-2">
        <p className="display text-3xl">You&apos;re all square</p>
        <p className="text-base text-on-green-2">
          Every invoice you&apos;ve sent has been paid. Nothing outstanding.
        </p>
      </div>
    );
  }

  const greeting = getGreeting(new Date().getHours());

  return (
    <div className="flex flex-col gap-1">
      <p className="text-base text-on-green-2">
        {greeting}
        {" — you're owed"}
      </p>
      <div className="animate-ledger tabular-nums">
        <Money amount={outstandingTotal} size="hero" />
      </div>
      {invoiceCount !== undefined && invoiceCount > 0 && (
        <p className="text-base text-on-green-2">
          owed to you across {invoiceCount} invoice{invoiceCount === 1 ? "" : "s"}
        </p>
      )}
    </div>
  );
}
