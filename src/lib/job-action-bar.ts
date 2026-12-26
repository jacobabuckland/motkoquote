import type { Situation } from "@/lib/job-stages";

// The label on the job page's floating primary button, by situation. Labels
// other than the draft's say "Next:" because the button takes you to the control
// rather than performing it, and so they never read as a second copy of the
// card's own button. The button
// does not perform the action itself: it takes the contractor to the Actions
// card, which still owns every form and control (MarkAsPaidButton,
// CreateContractForm and the rest live there and nowhere else). So the bar can
// never disagree with the card about what is possible, and one-primary-per-
// screen holds: this is the same single next step, made reachable.
export const jobBarPrimaryLabel = (situation: Situation): string | null => {
  switch (situation) {
    case "draft_quote":
      // The draft's primary is the quote editor, not the Actions card (which holds
      // only a link to the statement of work), so the page gives it an href.
      return "Price it up";
    case "accepted_need_contract":
      return "Next: send contract";
    case "contract_declined":
      return "Next: review contract";
    case "signed_need_invoice":
      return "Next: finish the work";
    case "work_complete":
      return "Next: raise final invoice";
    case "invoice_unpaid":
    case "invoice_overdue":
      return "Next: mark as paid";
    default:
      // quote_sent, contract_sent, quote_declined, quote_archived, paid: either
      // waiting on the customer or finished. Nothing for the contractor to do.
      return null;
  }
};

// A tel: href from what the contractor typed. Digits and a leading + only, so a
// number saved as "07700 900123" dials and anything else yields no link.
export const telHref = (phone: string | null | undefined): string | null => {
  if (!phone) return null;
  const cleaned = phone.replace(/[^\d+]/g, "");
  const digits = cleaned.replace(/\D/g, "");
  return digits.length >= 7 ? `tel:${cleaned}` : null;
};

// An sms: href, built the same way as telHref.
export const smsHref = (phone: string | null | undefined): string | null => {
  const tel = telHref(phone);
  return tel ? tel.replace(/^tel:/, "sms:") : null;
};
