// STAGE 2: when Motko PROPOSES something about a job. Pure, so the rules have
// tests, and a cron run is just "load, call these, insert what comes back".
//
// Nothing here sends anything. Each result is a proposal the trade approves with
// one tap (the ProposedAction primitive). Idempotence is by construction: every
// proposal has a stable key, and a rule never returns a key that is already in the
// history it is given, so two runs on the same day produce nothing the second time.

const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Quote follow-ups: to the CUSTOMER, for a quote sent and not yet accepted.
// At most two, on day 3 and day 7, over the channel the quote went by.
// ---------------------------------------------------------------------------

export const FOLLOW_UP_DAYS = [3, 7] as const;
// A follow-up that is more than this late is not worth sending: a cron that was
// down for a week must not fire both nudges at once on the day it comes back.
export const FOLLOW_UP_STALE_AFTER_DAYS = 3;

export type QuoteChannel = "sms" | "email";

export type SentQuote = {
  id: string;
  contractorId: string;
  sentAt: string;
  channel: QuoteChannel | null; // null: the link was copied by hand, no channel to follow up on
  acceptedAt: string | null;
  declinedAt: string | null;
  withdrawnAt: string | null;
  customerOptedOut: boolean;
  // Steps already proposed for this quote, whatever became of them (approved,
  // dismissed or still waiting). A dismissed step is NOT proposed again.
  proposedSteps: number[];
};

export type FollowUpProposal = {
  kind: "quote_follow_up";
  key: string; // unique per (quote, step): the database's idempotency key
  quoteId: string;
  contractorId: string;
  step: 1 | 2;
  channel: QuoteChannel;
};

export const followUpKey = (quoteId: string, step: number): string => `quote_follow_up:${quoteId}:${step}`;

const ms = (iso: string): number => Date.parse(iso);

export const dueQuoteFollowUps = (quotes: SentQuote[], now: Date): FollowUpProposal[] => {
  const out: FollowUpProposal[] = [];
  for (const q of quotes) {
    if (q.channel === null) continue;
    if (q.acceptedAt || q.declinedAt || q.withdrawnAt || q.customerOptedOut) continue;
    const sent = ms(q.sentAt);
    if (Number.isNaN(sent)) continue;
    // ONE proposal per quote per run: the earliest step not yet proposed, and only
    // if it is due, and only if it is not stale. Step 2 therefore never goes out
    // beside step 1, and never before step 1 has been proposed.
    const index = FOLLOW_UP_DAYS.findIndex((_, i) => !q.proposedSteps.includes(i + 1));
    if (index < 0) continue;
    const dueAt = sent + FOLLOW_UP_DAYS[index]! * DAY_MS;
    const age = now.getTime() - dueAt;
    if (age < 0 || age > FOLLOW_UP_STALE_AFTER_DAYS * DAY_MS) continue;
    const step = (index + 1) as 1 | 2;
    out.push({
      kind: "quote_follow_up",
      key: followUpKey(q.id, step),
      quoteId: q.id,
      contractorId: q.contractorId,
      step,
      channel: q.channel,
    });
  }
  return out;
};

// ---------------------------------------------------------------------------
// Draft reminders: to the CONTRACTOR, in the app plus a push, for a draft they
// started and left. Untouched more than 48 hours; at most one per draft per 3 days.
// ---------------------------------------------------------------------------

export const DRAFT_IDLE_HOURS = 48;
export const DRAFT_REMINDER_GAP_DAYS = 3;
// Matches the dashboard's rule (DASH-1): a draft older than this is not a live job.
export const DRAFT_LIVE_DAYS = 30;

export type IdleDraft = {
  id: string;
  contractorId: string;
  createdAt: string;
  lastTouchedAt: string;
  isEmpty: boolean;
  lastRemindedAt: string | null;
};

export type DraftReminderProposal = {
  kind: "draft_reminder";
  key: string; // unique per draft per reminder time
  draftId: string;
  contractorId: string;
};

export const draftReminderKey = (draftId: string, remindedAt: Date): string =>
  `draft_reminder:${draftId}:${remindedAt.toISOString().slice(0, 10)}`;

export const dueDraftReminders = (drafts: IdleDraft[], now: Date): DraftReminderProposal[] => {
  const out: DraftReminderProposal[] = [];
  for (const d of drafts) {
    if (d.isEmpty) continue;
    const touched = ms(d.lastTouchedAt);
    const created = ms(d.createdAt);
    if (Number.isNaN(touched) || Number.isNaN(created)) continue;
    if (now.getTime() - created > DRAFT_LIVE_DAYS * DAY_MS) continue;
    if (now.getTime() - touched < DRAFT_IDLE_HOURS * 60 * 60 * 1000) continue;
    if (d.lastRemindedAt) {
      const reminded = ms(d.lastRemindedAt);
      if (!Number.isNaN(reminded) && now.getTime() - reminded < DRAFT_REMINDER_GAP_DAYS * DAY_MS) continue;
    }
    out.push({
      kind: "draft_reminder",
      key: draftReminderKey(d.id, now),
      draftId: d.id,
      contractorId: d.contractorId,
    });
  }
  return out;
};
