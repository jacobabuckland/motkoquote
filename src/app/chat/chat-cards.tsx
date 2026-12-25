"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card as Surface } from "@/components/ui/card";
import { Money } from "@/components/ui/money";
import { StatusChip } from "@/components/ui/status-chip";
import { Check, CircleAlert, Clock, HelpCircle } from "lucide-react";
import { formatGBP } from "@/lib/format";
import type { AssumptionSlot, AssumptionView, ConfirmCard, QuoteCard } from "@/lib/pa/types";

const ASK_PROMPT: Record<AssumptionSlot, string> = {
  pricing_mode: "How do you want this priced: fixed price, day rate, or worked out from my rates?",
  crew: "Who's on this job: just me, or ",
  materials_supply: "For materials: I'm supplying them / the customer is supplying them.",
};

const AssumptionChip = ({
  assumption,
  disabled,
  onConfirm,
  onAsk,
}: {
  assumption: AssumptionView;
  disabled: boolean;
  onConfirm: (slot: AssumptionSlot, value: string) => void;
  onAsk: (text: string) => void;
}) => {
  const { slot, label, value, confirmed } = assumption;
  const state = confirmed ? "Confirmed" : value === null ? "Not set. Tap to tell me" : "Tap to confirm";
  return (
    <button
      type="button"
      disabled={disabled || confirmed}
      onClick={() => (value === null ? onAsk(ASK_PROMPT[slot]) : onConfirm(slot, value))}
      aria-label={`${label}: ${value ?? "not set"}. ${state}`}
      className={`inline-flex min-h-12 flex-col items-start justify-center rounded-lg px-4 py-1.5 text-left text-sm transition-colors duration-150 ${
        confirmed ? "bg-surface text-ink-2" : "bg-hivis text-ink"
      }`}
    >
      <span className="flex items-center gap-1.5 text-xs font-semibold">
        {confirmed && <Check aria-hidden className="h-4 w-4" strokeWidth={2.5} />}
        {label}
      </span>
      <span className="font-semibold">{value ?? "Not set"}</span>
      {!confirmed && <span className="text-xs">{state}</span>}
    </button>
  );
};

export const QuoteCardView = ({
  card,
  busy,
  onConfirmSlot,
  onSend,
  onAsk,
}: {
  card: QuoteCard;
  busy: boolean;
  onConfirmSlot: (jobId: string, slot: AssumptionSlot, value: string) => void;
  onSend: (jobId: string) => void;
  onAsk: (text: string) => void;
}) => (
  <Surface className="flex w-full flex-col gap-5 rounded-xl p-5" data-testid="quote-card">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="truncate text-xl font-bold text-ink">
          {card.customerName ?? "Customer"}
        </p>
        <p className="truncate text-base text-ink-2">{card.title}</p>
      </div>
      <StatusChip status={card.status} />
    </div>

    <div className="flex flex-col gap-1">
      <span className="text-sm text-ink-2">
        Total{card.vatRegistered ? " incl. VAT" : ""}
      </span>
      <Money amount={card.total} size="large" data-testid="quote-card-total" />
    </div>

    {card.lines.length > 0 ? (
      <ul className="flex flex-col text-base">
        {card.lines.map((line, index) => (
          <li
            key={index}
            className="flex justify-between gap-3 border-b border-line py-3 last:border-b-0"
          >
            <span className="min-w-0 text-ink">
              {line.description}
              <span className="block text-sm text-ink-2">
                {line.quantity} {line.unit}
              </span>
            </span>
            <span className="shrink-0 font-semibold">{formatGBP(line.amount)}</span>
          </li>
        ))}
        {card.moreLines > 0 && (
          <li className="py-2 text-sm text-ink-2">+ {card.moreLines} more</li>
        )}
      </ul>
    ) : (
      <p className="text-base text-ink-2">No lines yet.</p>
    )}

    <div className="flex flex-col gap-2">
      <p className="text-sm font-semibold text-ink">What this quote assumes</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="What this quote assumes">
        {card.assumptions.map((assumption) => (
          <AssumptionChip
            key={assumption.slot}
            assumption={assumption}
            disabled={busy || card.status !== "Draft"}
            onConfirm={(slot, value) => onConfirmSlot(card.jobId, slot, value)}
            onAsk={onAsk}
          />
        ))}
      </div>
    </div>

    {card.status === "Draft" && card.blockers.length > 0 && (
      <ul className="flex flex-col gap-1 text-base font-semibold text-ink">
        {card.blockers.map((blocker) => (
          <li key={blocker}>{blocker}</li>
        ))}
      </ul>
    )}

    {card.status === "Draft" && (
      <div className="flex flex-col gap-2">
        <Button
          disabled={busy || !card.canSend}
          onClick={() => onSend(card.jobId)}
          className="w-full"
        >
          Send
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => onAsk(`On the ${card.customerName ?? card.title} quote: `)}
          className="w-full"
        >
          Change
        </Button>
      </div>
    )}
  </Surface>
);

// An earlier snapshot of a quote whose live card is further down. It carries no
// buttons: a stale card with a working Send or Change is how a long thread ended
// up with seven of them. The link jumps to the live card.
export const QuoteSummaryLine = ({ card }: { card: QuoteCard }) => (
  <p className="text-sm text-ink-2" data-testid="quote-card-summary">
    Quote updated · {formatGBP(card.total)} ·{" "}
    <a href={`#${liveQuoteCardId(card.jobId)}`} className="underline underline-offset-4">
      See the latest
    </a>
  </p>
);

export const liveQuoteCardId = (jobId: string): string => `quote-card-${jobId}`;

export const ConfirmCardView = ({
  card,
  busy,
  onConfirm,
}: {
  card: ConfirmCard;
  busy: boolean;
  onConfirm: (card: ConfirmCard) => Promise<void>;
}) => {
  const [working, setWorking] = useState(false);
  const state = card.state ?? "pending";
  if (state !== "pending") {
    const outcome =
      state === "done"
        ? { tone: "bg-paid-soft text-paid", Icon: Check, text: "Done" }
        : state === "refused"
          ? {
              tone: "bg-red-soft text-red-ink",
              Icon: CircleAlert,
              text: card.outcomeMessage ?? "That didn't go through. Ask me again.",
            }
          : state === "unknown"
            ? {
                tone: "bg-hivis-soft text-ink",
                Icon: HelpCircle,
                text: "I can't tell whether that went through. Check the job page before asking me again.",
              }
            : { tone: "bg-surface text-ink-2", Icon: Clock, text: "Expired. Ask me again." };
    return (
      <div
        className={`flex w-full flex-col gap-2 rounded-xl p-5 ${outcome.tone}`}
        data-testid="confirm-card"
      >
        <p className="text-base font-semibold">{card.title}</p>
        <p className="flex items-start gap-2 text-base font-semibold">
          <outcome.Icon aria-hidden className="mt-0.5 h-5 w-5 shrink-0" strokeWidth={2.5} />
          {outcome.text}
        </p>
      </div>
    );
  }
  // Nothing is sent, invoiced or marked paid until this button is pressed.
  return (
    <div
      className="flex w-full flex-col gap-3 rounded-xl bg-green p-5 text-white"
      data-testid="confirm-card"
    >
      <p className="text-xl font-bold">{card.title}</p>
      <p className="text-lg text-on-green-2">{card.summary}</p>
      <Button
        variant="hivis"
        className="w-full"
        disabled={busy || working}
        onClick={async () => {
          setWorking(true);
          try {
            await onConfirm(card);
          } finally {
            setWorking(false);
          }
        }}
      >
        {working ? "Working…" : card.confirmLabel}
      </Button>
    </div>
  );
};
