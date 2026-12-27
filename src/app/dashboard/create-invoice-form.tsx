"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createInvoice } from "./actions";
import { defaultInvoiceDueDate } from "@/lib/invoice-due-date";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { InlineLink } from "@/components/ui/inline-link";
import { ShareLinkButton } from "@/components/ui/share-link-button";
import * as haptics from "@/lib/haptics";
import { actionableMessage } from "@/lib/actionable-error";
import { FeePreview } from "@/components/fee-preview";

type Props = {
  quoteId: string;
  quoteTotal: number;
  /**
   * What the server would raise for each type, from `previewInvoiceAmount`.
   * Both are supplied because the type toggle is client state, and null means
   * "no legal amount yet" rather than zero.
   */
  previewAmounts?: { deposit: number | null; final: number | null };
  jobId?: string;
  customerName?: string;
  paymentStages?: { id: string; stage_number: number; invoice_id: string | null }[];
  /**
   * The trade's own payment terms, in days, from `default_payment_terms`.
   *
   * Absent where the caller cannot read it, or where the field holds free prose
   * this deliberately refuses to guess a number out of — both fall back to the
   * 14-day default, which is what `defaultInvoiceDueDate` does with no argument.
   */
  termDays?: number;
  /** The quote's net (ex VAT) subtotal and the trade's free credits, for the fee estimate. */
  quoteNetSubtotal?: number;
  freeJobsRemaining?: number;
};

export const CreateInvoiceForm = ({ quoteId, quoteTotal, previewAmounts, jobId, customerName, paymentStages, termDays, quoteNetSubtotal, freeJobsRemaining }: Props) => {
  const router = useRouter();
  const [invoiceType, setInvoiceType] = useState<"deposit" | "final">("final");
  // Falls back to the quote total only where no preview was supplied — the
  // dashboard card, which has no invoice history to derive one from. On the job
  // page, which does, this is the figure the server will actually raise.
  const previewAmount = previewAmounts
    ? previewAmounts[invoiceType]
    : invoiceType === "final"
      ? quoteTotal
      : null;
  // Seeded with the same default the server would apply, so the contractor
  // SEES the terms the customer will get and can change them, rather than
  // leaving a blank field and silently inheriting them.
  //
  // AND WITH THEIR OWN TERMS. This called defaultInvoiceDueDate() with no
  // argument, so the field pre-filled at 14 days and was then SENT as an
  // explicit dueDate — which overrides the server's default entirely. Reported
  // 14 Sep: /setup set to 7 days, then 30, then "On receipt", and all three
  // produced an invoice due in 14, while the auto-raised deposit on the same
  // job correctly honoured 7. The server fix was real and this path never
  // reached it.
  const [dueDate, setDueDate] = useState(defaultInvoiceDueDate(new Date(), termDays));
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    paymentUrl: string | null;
    delivered: boolean;
    payoutSetupRequired: boolean;
  } | null>(null);
  // Terminal success state, per the settled end-state pattern in CLAUDE.md.
  // It takes precedence over the pending spinner in the button label, so the
  // control reads "Sent ✓" while the client navigates away and can never rest
  // on "Sending…" if the push stalls.
  const [sent, setSent] = useState(false);
  // Holds the terminal state visible for ~450ms before navigating.
  const navigationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clearing on unmount so a navigation fired from a form that is already gone
  // cannot run after the component has been torn down.
  useEffect(
    () => () => {
      if (navigationTimer.current) {
        clearTimeout(navigationTimer.current);
        navigationTimer.current = null;
      }
    },
    [],
  );

  if (result) {
    const name = customerName ?? "your customer";
    // Payout setup outstanding: the invoice still went out, but with no online
    // payment option. Nudge them to finish setup without blocking anything.
    if (result.payoutSetupRequired) {
      return (
        <div className="flex flex-col gap-2 text-sm">
          <p className="text-paid">
            {result.delivered
              ? `Invoice sent to ${name} (email).`
              : `Invoice created for ${name}.`}
          </p>
          <p className="text-ink-2">
            To let customers pay online — straight to your bank — finish setting
            up payouts. Until then, arrange payment with {name} directly.
          </p>
          <InlineLink href="/settings">Finish payout setup</InlineLink>
        </div>
      );
    }
    if (result.delivered) {
      return (
        <div className="flex flex-col gap-1 text-sm">
          <p className="text-paid">Invoice sent to {name} (email).</p>
          <p className="text-ink-2">
            They can pay online through the link. We&apos;ll email you when the payment lands.
            Nothing else needs you until then.
          </p>
          {result.paymentUrl && <ShareLinkButton url={result.paymentUrl} title={`Payment link for ${name}`} label="Copy payment link" />}
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-2 text-sm">
        <p className="text-ink-2">
          Invoice created, but there&apos;s no way to email {name} — copy the payment link and
          send it over yourself.
        </p>
        {result.paymentUrl && (
          <div className="flex flex-wrap items-center gap-3">
            <InlineLink href={result.paymentUrl} external>
              Payment link
            </InlineLink>
            <ShareLinkButton url={result.paymentUrl} title={`Payment link for ${name}`} label="Copy payment link" />
          </div>
        )}
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          try {
            // For staged jobs, find the next uninvoiced stage to link this invoice to
            const nextStage = paymentStages?.find((s) => !s.invoice_id);
            const res = await createInvoice({
              quoteId,
              invoiceType,
              dueDate: dueDate || undefined,
              paymentStageId: nextStage?.id,
            });
            // The invoice row is created regardless of delivery or payout
            // setup, so this is a spent form every time — always hand off to
            // the job hub rather than resting here. The banner there carries
            // the right variant: the copy-link fallback when nothing was
            // emailed (delivered=0) and the finish-payout-setup nudge when the
            // owner can't yet take online payments (payout=setup). The server
            // action already revalidated the job/dashboard data, so a single
            // push lands on fresh RSC. (router.refresh() here races the push
            // and wedges the transition on "Sending…".)
            if (jobId) {
              const params = new URLSearchParams({ sent: "invoice" });
              if (!res.delivered) params.set("delivered", "0");
              if (res.payoutSetupRequired) params.set("payout", "setup");
              haptics.success();
              // Terminal "Sent ✓" FIRST, then navigate. Landing the label on
              // its end state before the push means a stalled or wedged
              // navigation strands the control on "Sent ✓" rather than on a
              // spinner that never resolves.
              setSent(true);
              navigationTimer.current = setTimeout(() => {
                navigationTimer.current = null;
                router.push(`/jobs/${jobId}?${params.toString()}`);
              }, 450);
              return;
            }
            setResult({
              paymentUrl: res.paymentUrl,
              delivered: res.delivered,
              payoutSetupRequired: res.payoutSetupRequired,
            });
          } catch (err) {
            haptics.error();
            // `actionableMessage`, never `err.message`. In a production build
            // React replaces the message with its redaction notice, so reading
            // `.message` showed the contractor "An error occurred in the server
            // components render…" in place of every refusal deriveInvoiceAmount
            // authored — including "Mark the work complete before raising a
            // final invoice", which is the one that tells them what to do.
            // The digest is the only copy that survives the build.
            setError(
              actionableMessage(err) ?? "Couldn't create the invoice — try again.",
            );
          }
        });
      }}
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Select
          label="Type"
          value={invoiceType}
          onChange={(e) => setInvoiceType(e.target.value as "deposit" | "final")}
        >
          <option value="final">Final invoice</option>
          <option value="deposit">Deposit</option>
        </Select>
        <Input
          label="Amount (£)"
          type="text"
          readOnly
          className="tabular-nums"
          // Display-only, and the server still authors the figure — the client
          // sends intent, never an amount, which is what stops a tampered
          // request invoicing an arbitrary sum.
          //
          // But it must show the figure the server will actually raise. This
          // rendered `quoteTotal` for every final invoice, so a job with a
          // settled £360 deposit against a £1,440 quote showed £1,440.00 while
          // the customer was about to receive £1,080.00 (reported 13 Sep). A
          // contractor reads that as "I am about to bill the whole job again on
          // top of the deposit".
          //
          // `previewAmount` comes from the same `deriveInvoiceAmount` the
          // server calls, so the two cannot drift. It is null while no legal
          // amount exists yet — no deposit percentage on the contract, work not
          // marked complete — and "Auto" is honest about that, because the
          // figure genuinely is not knowable until those are answered.
          value={previewAmount != null ? previewAmount.toFixed(2) : "Auto"}
        />
        <Input
          label="Due date"
          type="date"
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
        />
      </div>
      <p className="text-xs text-ink-2">
        We work out the amount automatically — the deposit from your contract, or
        the balance left on the quote.
      </p>
      {previewAmount != null && quoteNetSubtotal != null && quoteTotal > 0 && (
        // This invoice's share of the quote's net value, so the VAT-free fee
        // base stays in proportion to what is actually being invoiced.
        <FeePreview
          grossPennies={Math.round(previewAmount * 100)}
          netPennies={Math.round(previewAmount * (quoteNetSubtotal / quoteTotal) * 100)}
          freeCredits={freeJobsRemaining ?? 0}
        />
      )}
      {error && <p className="text-sm text-red">{error}</p>}
      <Button type="submit" disabled={isPending || sent} className="self-start">
        {sent ? "Sent ✓" : isPending ? "Sending…" : "Send invoice"}
      </Button>
    </form>
  );
};
