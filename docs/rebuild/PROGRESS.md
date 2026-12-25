# Progress

## Done
- #877: VOICE-0..3, QUOTE-1, DASH-1. #878: VOICE-4 machine, VOICE-9 eval, VOICE-10 spike, DASH-1 30-day rule.

- #879: VOICE-5..8 (ask policy, v2 prompt, background saves + latency capture, live checklist). `voice_v2` off for everyone.

## In progress (branch `claude/upbeat-babbage-nb3lsg`, no PR yet)
- Stage 1 (BRIEF.md): realistic persona contractor and 24 scenarios built; honest measurement built; the 3-run v1 and v2 evals are running (rate-limited, see below); event-ordering search built and clean for v2; money properties for totals, deposit, balance and stages built.
- Stage 2: the automation send guard and the follow-up / draft-reminder schedule exist as pure, tested functions. Migration 88 (`proposed_actions`) is written and tested against a scratch Postgres, for you to apply. Not built: the approval UI, the cron route, the message copy.
- Stage 3: migration 89 (`voice_session_recordings`) written and tested the same way. Not built: the recorder, `npm run replay`, the gold set.

## Blocked
- **Migrations**: the Supabase connector in this session is read-only, so session recording (P1.3) cannot be applied; a migration will be checked in for a human to `supabase db push`.
- **Marketing site (P2.5)**: `jacobabuckland/motko-site` is not attached to this session.
- **Required checks / Playwright on the preview (P1.1)**: needs repository settings and a Vercel preview credential.
- **Real-device latency**: p50 < 2 s can only be measured on a phone.

## Metrics
Same 12 scenarios, same corrected script, one run each, text mode (`harness/results/voice-eval/baseline2-*.json` and `v2-run2-*.json`). Single runs: direction, not a result.

| | v1 | v2 |
|---|---|---|
| Required-slot completion | 57% | 51% |
| Name asked (not volunteered) | 50% | 100% |
| Spoken questions / call | 5.6 | 7.0 |
| Questions for answered slots | 11 | 1 |
| Cap endings | 0 | 0 |

**v2 is not ready to enable.** It asks the name every time and stops re-asking, but slot completion is not better than v1 (exit bar: >= 95%). Likely causes, not yet confirmed: a scripted contractor that answers each question once, several timeouts, and `declined_slots` values the schema rejects ("dropped unparseable fields"). Next step is reading the per-slot misses in the result files, not another prompt rule. The `voice_v2` flag stays off for everyone.

## Findings from the test system
- **Event-ordering search (`tests/properties/intake-event-ordering.test.ts`, `tests/helpers/intake-search.ts`)**:
  v2 holds five properties (one response at a time, no double speaking, the name before any non-manual
  finish, no answer from nowhere, every timer resolved and every path terminating) on 150,000 states
  (depth 6 fully searched, not the 12 the brief asks for: the branching is too wide for an exhaustive
  search at that depth, so 4,000 seeded random walks of up to 60 events cover the deeper orderings per PR,
  and 100,000 were run once by hand). **One real bug found and fixed:** the contractor speaking over the
  opening made v2 send two `response.create` calls at once, because the queue only waited on
  `response.created`, not on a create still in flight. The fix waits up to 3 s for the confirmation;
  `tests/regression/intake-ordering.test.ts` pins it and fails without it, and disabling the fix makes
  the search find it again. v1 is searched and reported but not asserted: it reports five orderings, all
  of which are v1 design (the 15 s detour timeout can finish without the name having been spoken if the
  model says nothing; a detour question follows a spoken turn by design). Not touched while v1 is live.
- **A late `update_sow` after the call has ended is still saved.** Deliberate: an answer that arrives late
  is kept. Whether the draft waits for it is worth a look before v2 goes live.
- **Eval measurement faults fixed:** the `declined_slots` tool enum lacked `material_prices` (the schema
  accepted it; the tool never offered it). Most "stalled" runs in the first persona batch were not Motko
  at all: the Realtime account limit (200,000 tokens a minute) was refusing responses
  (`rate_limit_exceeded`), so a run that hits it is now retried and excluded, never scored.
- **A fixed price absorbs the materials (holds):** whatever the drafting itemised, the quote is one works line at
  exactly the stated price plus only the provisional sums, which survive untouched (10,000 seeded cases).
- **Money properties still to write:** every stated price is on a line or flagged; SMS, email, page, PDF and
  invoice totals agree. All the amounts that reach Stripe are
  rounded to the penny (`Math.round(subtotal * 100)`), so parity looks sound by construction, but it is
  not yet a test.
- **Deposit, balance and payment stages hold:** a percentage deposit is exactly half-up of the total and
  never more than it; deposit invoice + final invoice = the quote total to the penny; two payment stages
  cover the job exactly and differ by at most a penny (10,000 seeded cases each).
- **T2, money rounding (needs a decision from Jacob):** `lineItemTotal` rounds a half-penny tie DOWN when the float product sits just under .5 (1 x £23,271.35 x 1.5 charges £34,907.02, not £34,907.03). One penny, on the ordinary path. Pinned by an `it.fails` test in `tests/properties/quote-totals.property.test.ts`; the fix is integer pence in `lineItemTotal`. Not changed: it alters charged amounts.

## Stage 1 first v2 eval (70 runs, 3 per scenario, persona contractor)
Completion 92.4%, sendable 67%, name asked 100%, cap endings 0, 6.3 spoken questions. Miss causes: asked_not_extracted 28, extracted_but_rejected 4, never_asked 0, persona_never_gave 0. Top single cause (16/32): materials_supply extracted with responsibility but no quantity on fixed-price jobs. Fix: slot is answered when responsibility is given and a fixed price absorbs the materials (regression test added). Re-run pending (v1 baseline still running; Realtime limit allows two processes). Not yet at the exit bar.

## Stage 1 second v2 eval, after the materials fix (70 runs)
Completion 93.3% (was 92.4%), sendable 68.6% (was 67%), name asked 100%, cap endings 0, 6.0 spoken questions. Misses now spread: working_dates 7, materials_supply 6, agreed_costs 4, duration 4, crew 3 (all but 4 asked-not-extracted). Two defects read from the transcripts: (1) the model files `working_dates` at the top level of update_sow (8 calls) and the schema strips it; (2) materials supplied by the customer still wanted a quantity. Both fixed with regression tests. Third eval running. Remaining pattern to look at: rambling persona sometimes gets wrap-up before crew/materials are asked (ask policy/never_asked reads 0, so these are extraction, but check).

## Stage 1 third v2 eval, after the working-dates and customer-materials fixes (69 runs)
Completion 96.4%, sendable 84.1%, name asked 100%, cap endings 0, 5.6 spoken questions, scenario 1 questions 8/7/6 (mean 7). Misses 15: all but 3 asked-not-extracted. Weakest scenario: declines-dates [50, 67] (below the 85% floor). Read from the transcripts: the extractor sometimes does not record a spoken decline ("not telling dates"), and when it does, `declined_slots` listing a non-slot name beside a real one (e.g. site_address) was rejected whole. The second is fixed (unknown names are dropped, the real decline kept; regression test). The first is model fidelity and is being measured again. Fourth eval running.

## Stage 1 fourth v2 eval (70 runs)
Completion 96.7%, sendable 87.1%, name asked 100%, cap endings 0, 5.6 questions; scenario 1 questions 8/8/5. No scenario mean below 85%; weakest single runs are 67%. Rejected calls now record why (`issues`). Two more over-strict rejections found and fixed: `labour_plan.duration_days: 0` rejected the whole labour plan (crew lost); an address sent as an object was rejected. Still seen: the speech turn sometimes paraphrases an ask into something that is not the question ("does that fixed price work for you"), which burns an attempt; and `crew_plan` (a wrong key) is stripped. Fifth eval running.

## Stage 1 fifth v2 eval (71 runs) and v1 baseline: where the exit bar stands (16-19 Dec)
| Metric (mean of 3 runs) | v1 | v2 | Bar | |
|---|---|---|---|---|
| Required-slot completion | 68.7% | 97.7% | >= 95% | met |
| Sendable quotes | 8% | 87.3% | >= 95% | not met |
| Customer name asked | 95.7% | 100% | 100% | met |
| Cap endings | 4 | 0 | 0 | met |
| Spoken questions (all spoken turns) | 7.5 | 5.5 | | v2 better |
| Scenario below 85% | | `dayrate-saved-crew--forgetful` (mean 83) | none | not met |
| Scenario 1 spoken questions | | 9, 8, 6 | <= 7 | see below |
v2 is better than v1 on every metric. Open: sendable (87 vs 95), one scenario at 83, scenario 1.

Scenario 1 and the question counter: the counter counts every spoken assistant turn, including the opening "tell me about the job" and the closing read-back. A contractor who volunteers nothing gets six asks (name, price, crew, materials, dates, last bits) plus the opening plus the read-back, so the floor is 8 under this counter and the "<= 7" bar cannot be met by any call that asks every required slot. Excluding the opening invitation the floor is 7 and ten serial runs of scenario 1 gave 7,7,8,5,7,7,3,7,7,6 after the opening (all ten reached 100% slots). I have NOT changed the counter; the definition is in NEEDS_JACOB.md.

Remaining misses are model fidelity: `duration` not recorded when "two days" was said in passing (4), material_prices (3), crew (2). Fixed this round: `crew_days` with a 0-day entry no longer rejects the plan.

Question counter decided 19 Dec: spoken questions = spoken assistant turns after the opening. `scripts/voice-eval/run.ts` now reports that; earlier result files count the opening too. Under the new count the ten serial scenario 1 runs were 7,7,8,5,7,7,3,7,7,6 (bar 7, mean 6.4; one run at 8).
