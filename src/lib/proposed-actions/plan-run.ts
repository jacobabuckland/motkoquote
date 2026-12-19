import type { SupabaseClient } from "@supabase/supabase-js";
import { automationSendsAllowedFor } from "./guard";
import {
  dueDraftReminders,
  dueQuoteFollowUps,
  type IdleDraft,
  type SentQuote,
} from "./schedule";
import {
  createProposals,
  draftReminderToRow,
  followUpToRow,
  type FollowUpContext,
  type NewProposal,
} from "./store";

// One cron run: read what is live, decide what is due (pure, schedule.ts), write
// proposals (idempotent, store.ts). Nothing is sent. Only contractors on the
// automation allowlist are considered at all, so on every other account this run
// reads nothing and writes nothing.

type Contact = { email?: string; phone?: string; sms_opt_out?: boolean } | null;

type QuoteRow = {
  id: string;
  sent_at: string | null;
  accepted_at: string | null;
  declined_at: string | null;
  status: string;
  job: {
    contractor_id: string;
    archived_at: string | null;
    customer: { name: string; contact: Contact } | null;
    contractor: { company_name: string } | null;
  } | null;
};

type ProposalRef = { subject_id: string; idempotency_key: string; created_at: string };

// The channel a quote went out on is not recorded, so a follow-up uses the
// customer's own contact details: text if there is a number and no opt-out,
// otherwise email, otherwise none (the link was copied by hand).
export const followUpChannel = (contact: Contact): "sms" | "email" | null => {
  if (!contact) return null;
  if (contact.phone && !contact.sms_opt_out) return "sms";
  if (contact.email) return "email";
  return null;
};

const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? "";

export const planRun = async (
  client: SupabaseClient,
  now: Date,
  env: Record<string, string | undefined> = process.env,
): Promise<{ proposed: number; error: string | null }> => {
  const rows: NewProposal[] = [];

  // --- quote follow-ups -----------------------------------------------------
  const { data: quotes, error: qErr } = await client
    .from("quotes")
    .select(
      "id, sent_at, accepted_at, declined_at, status, job:jobs!inner(contractor_id, archived_at, customer:customers(name, contact), contractor:contractors(company_name))",
    )
    .not("sent_at", "is", null)
    .is("accepted_at", null)
    .is("declined_at", null);
  if (qErr) return { proposed: 0, error: qErr.message };

  const live = ((quotes ?? []) as unknown as QuoteRow[]).filter(
    (q) =>
      q.job != null &&
      q.job.archived_at == null &&
      q.status !== "archived" &&
      automationSendsAllowedFor(q.job.contractor_id, env),
  );

  if (live.length > 0) {
    const { data: prior } = await client
      .from("proposed_actions")
      .select("subject_id, idempotency_key, created_at")
      .eq("kind", "quote_follow_up")
      .in("subject_id", live.map((q) => q.id));
    const stepsByQuote = new Map<string, number[]>();
    for (const p of (prior ?? []) as ProposalRef[]) {
      if (typeof p.idempotency_key !== "string") continue;
      const step = Number(p.idempotency_key.split(":").pop());
      if (Number.isInteger(step)) stepsByQuote.set(p.subject_id, [...(stepsByQuote.get(p.subject_id) ?? []), step]);
    }
    const sent: SentQuote[] = live.map((q) => ({
      id: q.id,
      contractorId: q.job!.contractor_id,
      sentAt: q.sent_at!,
      channel: followUpChannel(q.job!.customer?.contact ?? null),
      acceptedAt: q.accepted_at,
      declinedAt: q.declined_at,
      withdrawnAt: null,
      customerOptedOut: q.job!.customer?.contact?.sms_opt_out === true && !q.job!.customer?.contact?.email,
      proposedSteps: stepsByQuote.get(q.id) ?? [],
    }));
    const byId = new Map(live.map((q) => [q.id, q]));
    for (const p of dueQuoteFollowUps(sent, now)) {
      const q = byId.get(p.quoteId)!;
      const ctx: FollowUpContext = {
        tradeName: q.job!.contractor?.company_name ?? "your tradesperson",
        customerFirstName: firstName(q.job!.customer?.name ?? ""),
      };
      rows.push(followUpToRow(p, ctx, now));
    }
  }

  // --- draft reminders ------------------------------------------------------
  const { data: drafts, error: dErr } = await client
    .from("jobs")
    .select("id, contractor_id, created_at, sow_json, quotes(updated_at)")
    .eq("status", "draft")
    .is("archived_at", null);
  if (dErr) return { proposed: 0, error: dErr.message };

  type DraftRow = {
    id: string;
    contractor_id: string;
    created_at: string;
    sow_json: unknown;
    quotes: { updated_at: string }[] | null;
  };
  const liveDrafts = ((drafts ?? []) as unknown as DraftRow[]).filter((d) =>
    automationSendsAllowedFor(d.contractor_id, env),
  );
  if (liveDrafts.length > 0) {
    const { data: prior } = await client
      .from("proposed_actions")
      .select("subject_id, idempotency_key, created_at")
      .eq("kind", "draft_reminder")
      .in("subject_id", liveDrafts.map((d) => d.id));
    const lastBy = new Map<string, string>();
    for (const p of (prior ?? []) as ProposalRef[]) {
      const cur = lastBy.get(p.subject_id);
      if (!cur || p.created_at > cur) lastBy.set(p.subject_id, p.created_at);
    }
    const idle: IdleDraft[] = liveDrafts.map((d) => ({
      id: d.id,
      contractorId: d.contractor_id,
      createdAt: d.created_at,
      lastTouchedAt: [d.created_at, ...(d.quotes ?? []).map((q) => q.updated_at)].sort().pop()!,
      isEmpty: d.sow_json == null,
      lastRemindedAt: lastBy.get(d.id) ?? null,
    }));
    for (const p of dueDraftReminders(idle, now)) rows.push(draftReminderToRow(p, now));
  }

  const { error } = await createProposals(client, rows);
  return { proposed: error ? 0 : rows.length, error };
};
