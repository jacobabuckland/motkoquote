import { previewFees } from "@/lib/fee-preview";
import { formatGBP } from "@/lib/format";

// Shown to the trade only, before they send. Never rendered on a page a
// customer can open. See `src/lib/fee-preview.ts`.
export const FeePreview = ({
  grossPennies,
  netPennies,
  depositPennies,
  freeCredits,
}: {
  grossPennies: number;
  netPennies: number;
  depositPennies?: number | null;
  freeCredits: number;
}) => {
  if (grossPennies <= 0) return null;
  const preview = previewFees({ grossPennies, netPennies, depositPennies, freeCredits });
  const money = (p: number) => formatGBP(p / 100);

  return (
    <div className="rounded-card border border-line bg-surface p-3 text-sm text-ink-2">
      <p className="font-medium text-ink">If your customer pays by Pay by Bank</p>
      {preview.payments.map((p) => (
        <p key={p.label}>
          {preview.staged ? `${p.label} ${money(p.grossPennies)}: ` : ""}
          {p.coveredByCredit
            ? `no Motko fee (your free credit), you receive ${money(p.receivePennies)}.`
            : p.feePennies === 0
              ? `no Motko fee, you receive ${money(p.receivePennies)}.`
              : `Motko fee ${money(p.feePennies)}, you receive ${money(p.receivePennies)}.`}
        </p>
      ))}
      {preview.staged && (
        <p>
          Total Motko fee {money(preview.totalFeePennies)}, you receive{" "}
          {money(preview.totalReceivePennies)}.
        </p>
      )}
      <p className="text-xs">
        An estimate only. Cash and ordinary bank transfer have no fee. Your customer
        does not see this.
      </p>
    </div>
  );
};
