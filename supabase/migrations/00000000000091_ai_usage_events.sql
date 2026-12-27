-- AI cost per trade (PR 4 of the transaction-fee-only change, 26 Dec 2026).
--
-- One row per AI call: who it was for, which feature, which provider and model,
-- how many tokens of each class, and an ESTIMATED cost in USD. Nothing else: no
-- prompt, no transcript, no response, no customer detail. There is no column
-- that could hold one.
--
-- Cost is nullable on purpose. A model with no published price in the dated
-- table (src/lib/ai-usage/prices.ts) is stored with its usage and an empty
-- cost, never a guessed one; `price_table_date` says which prices produced it,
-- so rows can be re-priced from the stored tokens.
--
-- Service role only: row level security on with NO policy, plus a revoke so a
-- policy added later by mistake still has no grant behind it. A trade never
-- reads this. It exists so Jacob can see, per trade and month, what the AI cost
-- against what they paid in fees (docs/queries/monthly-trade-margin.sql).
--
-- Additive: one new table, no existing object touched.

create table ai_usage_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  -- Set null, not cascade: the cost history outlives an erased account, and it
  -- holds no personal data to erase.
  contractor_id uuid references contractors (id) on delete set null,
  job_id uuid references jobs (id) on delete set null,
  feature text not null,
  provider text not null check (provider in ('anthropic', 'openai')),
  model text not null,
  -- Token counts by class. They do not overlap: the cached classes are what was
  -- served from cache, and the plain input classes exclude them.
  input_text_tokens integer not null default 0 check (input_text_tokens >= 0),
  input_audio_tokens integer not null default 0 check (input_audio_tokens >= 0),
  cached_text_tokens integer not null default 0 check (cached_text_tokens >= 0),
  cached_audio_tokens integer not null default 0 check (cached_audio_tokens >= 0),
  cache_write_tokens integer not null default 0 check (cache_write_tokens >= 0),
  output_text_tokens integer not null default 0 check (output_text_tokens >= 0),
  output_audio_tokens integer not null default 0 check (output_audio_tokens >= 0),
  estimated_cost_usd numeric(14, 6),
  price_table_date text,
  -- 'client_estimate' is a figure the browser reported (the Realtime session),
  -- which is an estimate and not a provider invoice.
  source text not null default 'server' check (source in ('server', 'client_estimate'))
);

create index ai_usage_events_contractor_created_idx
  on ai_usage_events (contractor_id, created_at);
create index ai_usage_events_created_idx on ai_usage_events (created_at);

alter table ai_usage_events enable row level security;
revoke all on ai_usage_events from public, anon, authenticated;
