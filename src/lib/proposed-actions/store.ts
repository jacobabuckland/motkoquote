import type { SupabaseClient } from "@supabase/supabase-js";
import { followUpCopy } from "./copy";
import type { DraftReminderProposal, FollowUpProposal, QuoteChannel } from "./schedule";

// Persistence for ProposedAction (migration 88). Creating a proposal sends
// nothing. Only `decideProposal(... "approved")` followed by an execution step
// (a separate, guarded module) can ever message anyone.

export const PROPOSAL_LIFETIME_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export type NewProposal = {
  contractor_id: string;
  kind: "quote_follow_up" | "draft_reminder" | "deposit_request";
  idempotency_key: string;
  subject_type: "quote" | "job";
  subject_id: string;
  channel: "sms" | "email" | "app";
  title: string;
  why: string;
  preview: Record<string, unknown>;
  expires_at: string;
};

export type FollowUpContext = {
  tradeName: string;
  customerFirstName: string;
};

export const followUpToRow = (
  p: FollowUpProposal,
  ctx: FollowUpContext,
  now: Date,
): NewProposal => {
  const copy = followUpCopy({
    step: p.step,
    channel: p.channel as QuoteChannel,
    tradeName: ctx.tradeName,
    customerFirstName: ctx.customerFirstName,
  });
  return {
    contractor_id: p.contractorId,
    kind: "quote_follow_up",
    idempotency_key: p.key,
    subject_type: "quote",
    subject_id: p.quoteId,
    channel: p.channel,
    title: p.step === 1 ? "Nudge the customer about your quote" : "Last nudge about your quote",
    why:
      p.step === 1
        ? "The quote was sent 3 days ago and the customer has not replied."
        : "The quote was sent a week ago and the customer has not replied.",
    preview: { subject: copy.subject, body: copy.body },
    expires_at: new Date(now.getTime() + PROPOSAL_LIFETIME_DAYS * DAY_MS).toISOString(),
  };
};

export const draftReminderToRow = (p: DraftReminderProposal, now: Date): NewProposal => ({
  contractor_id: p.contractorId,
  kind: "draft_reminder",
  idempotency_key: p.key,
  subject_type: "job",
  subject_id: p.draftId,
  channel: "app",
  title: "You have a draft quote waiting",
  why: "This draft has not been touched for two days.",
  preview: { body: "Your draft quote is still waiting. Finish it and send it when you are ready." },
  expires_at: new Date(now.getTime() + PROPOSAL_LIFETIME_DAYS * DAY_MS).toISOString(),
});

/**
 * Insert proposals. A key that already exists is skipped, not an error, so two
 * cron runs on the same day create nothing new the second time.
 */
export const createProposals = async (
  client: SupabaseClient,
  rows: NewProposal[],
): Promise<{ error: string | null }> => {
  if (rows.length === 0) return { error: null };
  const { error } = await client
    .from("proposed_actions")
    .upsert(rows, { onConflict: "contractor_id,idempotency_key", ignoreDuplicates: true });
  return { error: error ? error.message : null };
};

export type Decision = "approved" | "dismissed";

/**
 * The trade's one-tap decision. The update is conditional on the row still being
 * `proposed` and unexpired, so a second tap, or a tap on an expired proposal,
 * changes nothing. Returns whether THIS call made the decision.
 */
export const decideProposal = async (
  client: SupabaseClient,
  id: string,
  decision: Decision,
  now: Date,
): Promise<{ decided: boolean; error: string | null }> => {
  const { data, error } = await client
    .from("proposed_actions")
    .update({ status: decision, decided_at: now.toISOString() })
    .eq("id", id)
    .eq("status", "proposed")
    .gt("expires_at", now.toISOString())
    .select("id")
    .maybeSingle();
  if (error) return { decided: false, error: error.message };
  return { decided: data != null, error: null };
};
