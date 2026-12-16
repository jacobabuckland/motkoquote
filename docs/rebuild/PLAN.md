# Rebuild plan

Sequence set by `docs/rebuild/BRIEF.md` (16 Dec 2026), which replaces both earlier
mission prompts. Where the two disagree, the brief wins; where the brief disagrees with
`AGENTS.md`, `AGENTS.md` wins. Status lives in `PROGRESS.md`, choices in `DECISIONS.md`,
blocked items in `NEEDS_JACOB.md`.

## Done before the brief (all on `main`)

| What | Where |
|---|---|
| Cap counts only spoken turns; one owner of `response.create`; name asked before a non-manual finish; `customer_name_asked` telemetry fixed | #877 |
| Fixed-price warnings no longer contradict the quote (QUOTE-1) | #877 |
| Truthful dashboard headline; drafts older than 30 days do not count (DASH-1) | #877, #878 |
| `voice_v2` flag (migration 87, applied). Off for everyone | #877 |
| Pure intake machine `step(state, input, env)`, fake Realtime driver, four incident replays (12 Sep, 21 Sep, 22 Sep, `776fcf56`) | #878 |
| Text-mode eval `npm run eval:voice` (12 scripted scenarios) | #878 |
| v2: ask policy (`ask-policy.ts`), prompt under 1,000 words, background saves with retry, live checklist, latency capture | #879 |
| Property tests for quote totals (`fast-check`), one money bug pinned | branch |

## Stage 1: make v2 measurably better than v1 (in progress)

| Item | State |
|---|---|
| 1 Realistic simulated contractor | **Built.** `src/lib/voice-eval/persona.ts`: a separate model call (`gpt-4.1-mini`) gets a hidden job sheet and one of seven styles, never the slot list. 24 scenarios = the 12 originals + one style variant each. The persona is an OpenAI model, not a different *family*; see `NEEDS_JACOB.md`. |
| 2 Measurement faults | **Built.** Event-driven stall timeout (45 s without a frame) replaces the flat 150 s clock; slots the job sheet never held are excluded from the score; the `declined_slots` tool enum was missing `material_prices` (the schema accepts it; the tool did not offer it) and is fixed; every `update_sow` is logged with the fields the schema refused. |
| 3 Read the misses | Each open slot is classified: never asked / asked but not extracted / extracted but rejected / persona never gave it. First read: `PROGRESS.md`. |
| 4 Money property tests | 6 properties pass at 10,000 seeded cases; 1 known rounding bug pinned as `it.fails` (`needs-jacob`). Deposit/balance, fixed-price-absorbs-materials, stated-price-on-a-line and cross-surface total parity still to write. |
| 5 Event-ordering search | Not started. The machine is pure, so a bounded exhaustive search over inputs is direct. |

Exit bar (brief): on the 24-scenario eval, mean of 3 runs, v2 slot completion >= 95% with
no scenario below 85%; name asked 100% when not volunteered; 0 cap endings; scenario 1 in
<= 7 questions; v2 better than v1 on every metric; no open counterexamples outside `needs-jacob`.

## Stage 2: close the loop on quotes (test account only)

Not started. `ProposedAction` primitive, draft reminder (48 h), two quote follow-ups (day 3
and 7, trade approves each), deposit request as a `needs-jacob` PR, and a coded guard that
refuses customer sends for any contractor other than Burton Plumbing.

## Stage 3: ground truth from outside the agent

Not started. Gold set for Jacob to label (about 45 minutes), session-recording migration
as a `needs-jacob` PR, differential replay once recordings exist.

## Stage 4: small real-audio set

Not started. Spike first (override `getUserMedia` with a Web Audio graph); needs a
text-to-speech key and test-account login in CI secrets.

## Stage 5: the rest

Not started. Synthetic monitor (alerts only, never rolls back), visual regression,
Stryker on `src/lib/voice/`, red team, prompt tuning, marketing-site audit. Each gets a
spike first and is optional if budget or access is missing.

## Constraints in force

Nothing customer-facing outside the Burton Plumbing test account. No real personal data in
fixtures, tests, logs or recordings (`Test Customer`, `test@example.com`). The database
connector is read-only; migrations are written for a human to `supabase db push`. `motko-site`
is not attached. Pushes go to the session branch only; PRs only when asked.
