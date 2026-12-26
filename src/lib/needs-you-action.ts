import type { Situation } from "@/lib/job-stages";

// The button on a "needs you" item says what the next move is. Every one goes
// to the job page, where the form for that move lives (the contract and invoice
// forms no longer sit open on the home screen).
const LABELS: Partial<Record<Situation, string>> = {
  draft_quote: "Finish and send the quote",
  accepted_need_contract: "Send the contract",
  contract_declined: "Fix the quote",
  signed_need_invoice: "Raise the deposit invoice",
  work_complete: "Raise the final invoice",
  invoice_overdue: "Chase the payment",
};

export const needsYouActionLabel = (situation: Situation): string =>
  LABELS[situation] ?? "Open the job";
