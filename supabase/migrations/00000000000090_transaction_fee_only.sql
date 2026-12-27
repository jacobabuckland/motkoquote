-- Transaction-fee-only pricing (Jacob, 26 Dec 2026).
--
-- Three additive changes. Nothing is dropped from a table, no balance is
-- altered, and no existing row is rewritten.
--
-- 1. New trades start with ONE free credit, not three. This changes the column
--    DEFAULT only; existing contractors keep what they hold. The nightly
--    reconcile-free-jobs cron sets each cache from the ledger sum, and the
--    ledger is untouched, so it cannot reduce anyone.
alter table contractors
  alter column free_jobs_remaining set default 1;

-- 2. A credit is now used per PAYMENT, not per job, so the ledger needs to say
--    which payment used it. The unique index is what makes a redelivered webhook
--    safe: the second insert for the same invoice violates it, and settlement
--    treats that as "already counted" (the same pattern as referral_unlock).
--    Rows written before this migration have no invoice and keep their old
--    one-per-job guarantee through the narrower index below.
alter table credit_events
  add column related_invoice_id uuid references invoices (id) on delete set null;

drop index if exists credit_events_job_consumed_key;

create unique index credit_events_job_consumed_legacy_key
  on credit_events (related_job_id)
  where reason = 'job_consumed' and related_invoice_id is null;

create unique index credit_events_job_consumed_invoice_key
  on credit_events (related_invoice_id)
  where reason = 'job_consumed' and related_invoice_id is not null;

-- 3. Every payment records its own fee, so a staged job's total equals what
--    Stripe took. Until now the fee columns lived only on jobs and were written
--    on the job's FIRST payment. These mirror those columns on the payment's
--    invoice. jobs.fee_* stay, and become the sum of the job's invoices.
alter table invoices
  add column fee_amount_pennies int,
  add column fee_net_pennies int,
  add column fee_vat_pennies int,
  add column fee_waived_amount_pennies int,
  add column fee_waived_reason text
    check (fee_waived_reason in ('free_allowance'));
