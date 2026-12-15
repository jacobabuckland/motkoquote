-- VOICE-0: per-account switch for the voice intake rebuild.
--
-- Off for everyone. The v2 path starts as an exact copy of current behaviour;
-- later tickets change only v2, and Jacob turns it on per account (Burton
-- Plumbing first). Additive and non-destructive: a new column with a default.
--
-- Applied by hand (`supabase db push`) BEFORE the code that reads it merges.
-- The reader tolerates the column being absent and falls back to v1, so a
-- merge ahead of the migration degrades to "flag off" rather than breaking
-- voice sessions.
alter table public.contractors
  add column if not exists voice_v2 boolean not null default false;

comment on column public.contractors.voice_v2 is
  'VOICE-0: when true the account runs the v2 voice intake path. Default false.';
