// What a trade is told BEFORE they send a quote or raise an invoice: the Motko
// fee if the customer pays by Pay by Bank, and what they would receive.
//
// Shown to the trade only, never to the customer. It is an estimate of a
// conditional ("if they pay through Motko"): cash, cheque and ordinary bank
// transfer carry no fee. Every figure comes from `motkoFeePennies` — the same
// function the Stripe call and settlement use — so what is shown is what is
// taken. The fee base is each payment's NET value (ex VAT); the trade receives
// the whole payment, VAT included, less the fee.
//
// A staged job pays the fee on EVERY Pay by Bank payment, so the preview sums
// the stages. One free credit waives the whole fee on one payment — the first
// Pay by Bank payment — and is only counted where the trade holds one.

import { feeWouldSwallowPayment, motkoFeePennies } from "@/lib/motko-fee";

export type FeePreviewPayment = {
  label: string;
  /** What the customer pays, VAT included, in pennies. */
  grossPennies: number;
  /** The same payment's value excluding VAT, in pennies — the fee base. */
  netPennies: number;
  /** The Motko fee on this payment, after any free credit. */
  feePennies: number;
  /** What the trade receives from this payment. */
  receivePennies: number;
  /** True where a free credit is what makes the fee zero. */
  coveredByCredit: boolean;
};

export type FeePreview = {
  payments: FeePreviewPayment[];
  staged: boolean;
  totalFeePennies: number;
  totalReceivePennies: number;
  totalGrossPennies: number;
};

/**
 * Splits a job into its payments and prices each one.
 *
 * `depositPennies` is the agreed deposit (gross). Where it is a real part of
 * the total the job is staged: deposit, then the rest. The net value of each
 * stage is the job's net split in proportion to the gross.
 */
export const previewFees = (input: {
  grossPennies: number;
  netPennies: number;
  depositPennies?: number | null;
  freeCredits: number;
}): FeePreview => {
  const gross = Math.max(0, Math.round(input.grossPennies));
  const net = Math.max(0, Math.round(input.netPennies));
  const deposit = input.depositPennies ?? 0;
  const staged = deposit > 0 && deposit < gross;

  const parts = staged
    ? [
        { label: "Deposit", gross: deposit },
        { label: "On completion", gross: gross - deposit },
      ]
    : [{ label: "Payment", gross }];

  let credits = Math.max(0, input.freeCredits);
  let allocatedNet = 0;
  const payments = parts.map((part, index) => {
    // The last part takes the remainder so the nets add up exactly.
    const partNet =
      index === parts.length - 1
        ? net - allocatedNet
        : gross === 0
          ? 0
          : Math.round((net * part.gross) / gross);
    allocatedNet += partNet;

    const fullFee = motkoFeePennies(partNet, 0);
    const swallowed = feeWouldSwallowPayment(fullFee, part.gross);
    const coveredByCredit = credits > 0 && fullFee > 0 && !swallowed;
    if (coveredByCredit) credits -= 1;
    const feePennies = swallowed || coveredByCredit ? 0 : fullFee;

    return {
      label: part.label,
      grossPennies: part.gross,
      netPennies: partNet,
      feePennies,
      receivePennies: part.gross - feePennies,
      coveredByCredit,
    };
  });

  return {
    payments,
    staged,
    totalFeePennies: payments.reduce((t, p) => t + p.feePennies, 0),
    totalReceivePennies: payments.reduce((t, p) => t + p.receivePennies, 0),
    totalGrossPennies: gross,
  };
};
