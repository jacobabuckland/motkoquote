-- STAGE 3: record real voice calls so they can be replayed.
--
-- A recording is the Realtime event stream exactly as the intake machine saw it,
-- plus the transcript. It is what turns "it went wrong on my phone" into a test:
-- feed the events through the old and the new machine and diff what each does
-- (docs/rebuild/BRIEF.md, Stage 3.3). Nothing exists in the tree today that can
-- do that; session 776fcf56 had to be reconstructed by hand from a transcript.
--
-- PRIVACY. A call carries the customer's name, address and phone number as
-- spoken. So: service role only (row level security on, no policy for anyone
-- else, and the grants removed), kept 30 days then purged, and never read by
-- anything but the replay tooling. Recording is OFF until the code that writes
-- it is enabled for an account, and it is limited to the test account first.
-- Telling contractors that calls are recorded is a customer-facing legal line
-- and is Jacob's to approve (docs/rebuild/NEEDS_JACOB.md); it must be live
-- before recording is enabled for anyone but the test account.
--
-- Additive only. Apply with `supabase db push`. Nothing reads or writes this
-- table until that code ships, so applying it changes nothing for anyone.
--
-- Erasure: rows cascade from jobs and from contractors.

create table voice_session_recordings (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs (id) on delete cascade,
  contractor_id uuid not null references contractors (id) on delete cascade,
  variant text not null check (variant in ('v1', 'v2')),
  model text not null,
  started_at timestamptz not null,
  ended_at timestamptz,
  end_reason text,
  -- The MachineInput stream, in order, with the clock reading each was fed at.
  events jsonb not null default '[]'::jsonb,
  -- What was said, for a human reading the recording.
  transcript jsonb not null default '[]'::jsonb,
  expires_at timestamptz not null default (now() + interval '30 days'),
  created_at timestamptz not null default now()
);

create index voice_session_recordings_job_idx on voice_session_recordings (job_id);
create index voice_session_recordings_expires_idx on voice_session_recordings (expires_at);

-- Service role only. RLS on with no policies denies everyone else; the revoke is
-- belt and braces, so a future policy added by mistake still has no grant behind it.
alter table voice_session_recordings enable row level security;
revoke all on voice_session_recordings from public, anon, authenticated;

-- RETENTION. Rows carry `expires_at` (30 days). The purge is a scheduled server
-- route that deletes where expires_at < now() with the service role. It is not a
-- function here because migrations in this repo must be additive
-- (scripts/ci/migration-safety.ts refuses any DELETE), and that guard is not
-- loosened for a purge. Until that route ships, rows simply accumulate, which is
-- harmless while recording is limited to the test account.
