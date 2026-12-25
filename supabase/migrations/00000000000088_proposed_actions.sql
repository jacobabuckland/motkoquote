-- STAGE 2: ProposedAction, the one way Motko acts on a job.
--
-- Motko never sends, raises or changes anything by itself. It PROPOSES: a row
-- here says what it wants to do, why, and exactly what the customer or the trade
-- would see. The trade approves or dismisses it with one tap, and only an
-- approval is ever executed. This generalises the chat's confirmation gate
-- (pa_pending_actions, migration 86), which is bound to a chat thread and a
-- 10 minute window and is fixed to four action kinds; follow-ups and reminders
-- are not made inside a conversation and outlive one.
--
-- Additive only. Nothing reads this table until the cron and approval code that
-- ship with it are enabled, and that code refuses every contractor but the test
-- account (src/lib/proposed-actions/guard.ts), so applying this migration
-- changes nothing for anyone. Apply with `supabase db push`.
--
-- Erasure: rows cascade from contractors.

create table proposed_actions (
  id uuid primary key default gen_random_uuid(),
  contractor_id uuid not null references contractors (id) on delete cascade,
  kind text not null check (kind in ('quote_follow_up', 'draft_reminder', 'deposit_request')),
  -- Stable per (what, which one, which step). The unique constraint below is
  -- what makes two cron runs on the same day send nothing new the second time.
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 200),
  subject_type text not null check (subject_type in ('quote', 'job')),
  subject_id uuid not null,
  -- Where it would go. 'app' is the trade's own notification.
  channel text not null check (channel in ('sms', 'email', 'app')),
  title text not null check (char_length(title) <= 200),
  -- Why Motko is proposing it, in one plain sentence the trade can read.
  why text not null check (char_length(why) <= 500),
  -- Exactly what would be sent, so the approval is of the words, not the idea.
  preview jsonb not null default '{}'::jsonb,
  status text not null default 'proposed'
    check (status in ('proposed', 'approved', 'dismissed', 'sent', 'failed', 'expired')),
  expires_at timestamptz not null,
  decided_at timestamptz,
  executed_at timestamptz,
  outcome_message text check (outcome_message is null or char_length(outcome_message) <= 500),
  created_at timestamptz not null default now(),
  unique (contractor_id, idempotency_key)
);

create index proposed_actions_contractor_status_idx
  on proposed_actions (contractor_id, status, created_at desc);

-- The audit trail: append-only, one row per change of state, written by a
-- trigger so no code path can change a proposal without leaving a trace.
create table proposed_action_events (
  id uuid primary key default gen_random_uuid(),
  action_id uuid not null references proposed_actions (id) on delete cascade,
  contractor_id uuid not null references contractors (id) on delete cascade,
  status text not null,
  at timestamptz not null default now(),
  detail text check (detail is null or char_length(detail) <= 500)
);

create index proposed_action_events_action_idx on proposed_action_events (action_id, at);

create function proposed_actions_audit() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.proposed_action_events (action_id, contractor_id, status, detail)
    values (new.id, new.contractor_id, new.status, new.why);
  elsif new.status is distinct from old.status then
    insert into public.proposed_action_events (action_id, contractor_id, status, detail)
    values (new.id, new.contractor_id, new.status, new.outcome_message);
  end if;
  return new;
end;
$$;

-- The trigger function is not an API: nobody calls it, so nobody may.
revoke all on function proposed_actions_audit() from public, anon, authenticated;

create trigger proposed_actions_audit_trg
  after insert or update on proposed_actions
  for each row execute function proposed_actions_audit();

-- A proposal can change STATE and nothing else about WHAT it is. The allowed
-- moves are a short list, enforced here for every caller (the trade's session and
-- the server alike); row level security below narrows what the trade may do.
--   proposed -> approved | dismissed | expired
--   approved -> sent | failed
create function proposed_actions_transitions() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id is distinct from old.id
     or new.contractor_id is distinct from old.contractor_id
     or new.kind is distinct from old.kind
     or new.idempotency_key is distinct from old.idempotency_key
     or new.subject_type is distinct from old.subject_type
     or new.subject_id is distinct from old.subject_id
     or new.channel is distinct from old.channel
     or new.title is distinct from old.title
     or new.why is distinct from old.why
     or new.preview is distinct from old.preview
     or new.expires_at is distinct from old.expires_at
     or new.created_at is distinct from old.created_at then
    raise exception 'proposed_actions: what was proposed cannot be edited';
  end if;
  if new.status is not distinct from old.status then
    raise exception 'proposed_actions: an update must move the status';
  end if;
  if not (
    (old.status = 'proposed' and new.status in ('approved', 'dismissed', 'expired'))
    or (old.status = 'approved' and new.status in ('sent', 'failed'))
  ) then
    raise exception 'proposed_actions: cannot move from % to %', old.status, new.status;
  end if;
  return new;
end;
$$;

create trigger proposed_actions_transitions_trg
  before update on proposed_actions
  for each row execute function proposed_actions_transitions();

alter table proposed_actions enable row level security;
alter table proposed_action_events enable row level security;

create policy "Owner reads own proposed actions" on proposed_actions for select
  using (contractor_id in (select id from contractors where owner_user_id = auth.uid()));

-- The trade decides; it never inserts or deletes. Insert and execute are the
-- server's (service role).
create policy "Owner decides own proposed actions" on proposed_actions for update
  using (
    status = 'proposed'
    and contractor_id in (select id from contractors where owner_user_id = auth.uid())
  )
  with check (
    status in ('approved', 'dismissed')
    and contractor_id in (select id from contractors where owner_user_id = auth.uid())
  );

create policy "Owner reads own proposed action events" on proposed_action_events for select
  using (contractor_id in (select id from contractors where owner_user_id = auth.uid()));
