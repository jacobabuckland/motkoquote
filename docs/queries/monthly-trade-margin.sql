-- Monthly margin per trade. READ ONLY: a single select, nothing is written.
--
-- Run it against production through the read-only Supabase connector, or paste
-- it into the SQL editor. Set the two values in `params` first.
--
--   month_start  the first day of the month to report
--   usd_to_gbp   the USD to GBP rate YOU want applied. It is not stored anywhere
--                in the app and is not guessed: AI cost is recorded in USD.
--
-- Columns (money in pennies unless named otherwise):
--   ai_cost_gbp_pennies      AI cost estimate in GBP. `ai_calls_unpriced` counts
--                            calls whose model has no price in the dated table,
--                            so a low figure with unpriced calls is a floor.
--   pay_by_bank_pennies      gross value of Pay by Bank payments settled in the month
--   motko_fees_pennies       Motko fees taken on them (net of free credits)
--   est_stripe_cost_pennies  ESTIMATE of what Stripe cost Motko on them: Pay by
--                            Bank at 0.6% + 24p capped at £6.00 per payment
--                            (0.5% + 20p capped at £5, plus VAT that cannot be
--                            reclaimed), plus Connect payouts at 0.25% + 10p
--                            counting ONE payout per payment (an upper bound),
--                            plus £2.00 for each account paid out in the month.
--   margin_pennies           fees - Stripe estimate - AI cost
--
-- Fees come from invoices.fee_amount_pennies, which records every payment's fee
-- (migration 90). Payments settled before that migration have no per-payment
-- fee there, so a month that straddles it understates fees and margin.
--
-- Contains no prompt, transcript, address or contact detail: ids and money only.

with params as (
  select date '2026-12-01' as month_start,   -- EDIT: first day of the month
         0.79::numeric     as usd_to_gbp     -- EDIT: the rate to apply
),
bank_payments as (
  select j.contractor_id,
         round(i.amount * 100)::bigint as gross_pennies,
         coalesce(i.fee_amount_pennies, 0)::bigint as fee_pennies
  from invoices i
  join quotes q on q.id = i.quote_id
  join jobs j on j.id = q.job_id, params p
  where i.status = 'paid'
    and i.payment_method = 'stripe_bank'
    and i.paid_at >= p.month_start
    and i.paid_at <  p.month_start + interval '1 month'
),
payments as (
  select contractor_id,
         sum(gross_pennies) as pay_by_bank_pennies,
         sum(fee_pennies) as motko_fees_pennies,
         sum(
           least(0.006 * gross_pennies + 24, 600)
           + (0.0025 * gross_pennies + 10)
         ) + 200 as est_stripe_cost_pennies
  from bank_payments
  group by contractor_id
),
ai as (
  select e.contractor_id,
         sum(e.estimated_cost_usd) as ai_cost_usd,
         count(*) filter (where e.estimated_cost_usd is null) as ai_calls_unpriced
  from ai_usage_events e, params p
  where e.created_at >= p.month_start
    and e.created_at <  p.month_start + interval '1 month'
    and e.contractor_id is not null
  group by e.contractor_id
)
select coalesce(pay.contractor_id, ai.contractor_id) as contractor_id,
       round(coalesce(ai.ai_cost_usd, 0) * p.usd_to_gbp * 100)::bigint as ai_cost_gbp_pennies,
       coalesce(ai.ai_calls_unpriced, 0) as ai_calls_unpriced,
       coalesce(pay.pay_by_bank_pennies, 0) as pay_by_bank_pennies,
       coalesce(pay.motko_fees_pennies, 0) as motko_fees_pennies,
       round(coalesce(pay.est_stripe_cost_pennies, 0))::bigint as est_stripe_cost_pennies,
       round(
         coalesce(pay.motko_fees_pennies, 0)
         - coalesce(pay.est_stripe_cost_pennies, 0)
         - coalesce(ai.ai_cost_usd, 0) * p.usd_to_gbp * 100
       )::bigint as margin_pennies
from payments pay
full outer join ai on ai.contractor_id = pay.contractor_id
cross join params p
order by margin_pennies asc;
