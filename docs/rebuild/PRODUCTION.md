# Mission: make Motko production ready, at least twice as fast and twice as easy to use

Runs alongside `docs/rebuild/BRIEF.md`; where they conflict on the order of work, this file wins. `AGENTS.md` escalation still applies (money, auth, irreversible writes, legal copy, App Store), and every escalation goes in `docs/rebuild/NEEDS_JACOB.md` as a one-tap action: merge a PR, approve a workflow run, or reply one word. Never ask Jacob to run a terminal command.

"At least 100% better" means every number below is halved, or doubled where higher is better, against a baseline measured first on current `main`, including the assistant-first redesign. A change that can't be measured doesn't count toward the goal.

Loop: **measure → pick the biggest gap → fix it → re-measure → keep it only if it improved and nothing regressed → repeat.** Do not fix anything before the baseline exists.

## Step 1: build the measuring instruments (no product changes)

1. **Playwright journeys** (`tests/e2e/journeys/`). Each runs against a Vercel preview, or a local production build if no preview credential exists. Throttling: mobile viewport 390×844, CPU slowed 4×, "Fast 4G". Data from a seeded test account with invented customers. Each step is a realistic user action with a fixed 600 ms think time. Six journeys:
   - **J1 First quote:** sign up → set up → first quote drafted → sent to `test@example.com`.
   - **J2 Returning quote:** open the app → describe a job by chat or dictation → quote ready to send.
   - **J3 Fix and send:** open a drafted quote → change one price and the deposit → send.
   - **J4 Money:** see what's owed → chase one unpaid invoice.
   - **J5 Cost:** record a cost against a job.
   - **J6 Customer side:** open the quote link → accept → sign the contract → reach the pay-by-bank step (stop before paying).
2. **Every journey records:** time to done; actions (taps, keystrokes, screens); waits (every gap over 300 ms between an action and a visible response, with its cause: network, model, render); dead ends (errors, blank states with no next step, buttons that do nothing, back-button traps); noise (warnings, toasts, modals that needed no action); errors (console errors and failed requests).
3. **Page performance:** Lighthouse CI on the same throttling for every route a journey touches. LCP, INP, CLS, total blocking time, JavaScript shipped per route.
4. **Server and AI timings:** Sentry performance tracing or server timing headers. Per request: route duration, Supabase query count and total time, each model call's time to first token and total. Voice-to-quote pipeline (`pipeline_ms`), chat reply time, voice turn latency (`turn_latency_ms`).
5. **Usability review:** an independent reviewer (different model family if available, otherwise one that sees only screenshots and the journey goal) scores each screen 1–5 on: next step obvious; language plain; needs reading the user could skip; tap targets ≥ 44 px; text passes AA. It lists every problem with the fix.
6. **Accessibility:** `@axe-core/playwright` on every journey screen; count serious and critical violations.
7. **Baseline:** run everything 3 times on current `main`. Write `docs/rebuild/PRODUCTION_SCORECARD.md` with the median of each metric per journey. Commit raw results under `harness/results/production/`. Targets are computed from this baseline.

## Targets

**Speed (halve each):** J1–J6 median time to done; the slowest single wait in each journey; LCP and INP on every journey route; JavaScript shipped on the home, quote editor and customer quote routes; chat time to first visible text; end of voice call → quote ready (`pipeline_ms`); voice turn latency p50.

**Absolute floors, whichever is stricter than half the baseline:**

| Metric | Floor |
| --- | --- |
| LCP | ≤ 2.0 s |
| INP | ≤ 150 ms |
| CLS | ≤ 0.05 |
| Chat first visible text | ≤ 1.5 s |
| Voice-to-quote | ≤ 8 s |
| Voice turn latency p50 | ≤ 1.5 s |
| Any wait without visible progress | ≤ 400 ms, and every longer wait shows progress |

**Usability (halve, or reach zero):** taps and keystrokes per journey (halve); screens per journey (halve); dead ends (zero); noise items (halve, with "Before you send" warnings on a clean quote at zero); serious or critical accessibility violations (zero); reviewer score: every screen 4 or above, average 4.5 or above.

**Production-ready gates (all must pass):**
- **Errors:** zero console errors and zero failed requests on all six journeys over 3 runs. Sentry captures client and server errors with release tags, and an alert fires for any new error type.
- **Poor signal:** every journey completes on "Slow 3G"; an action that fails offline is retried or clearly queued; a quote draft or typed message is never lost on reload or a dropped connection.
- **Money:** the property suite is green, no pinned bugs. Totals agree across the quote page, PDF, SMS, email and invoice.
- **Security:** `rls-check` passes; no secrets in client bundles; every public route (cron, webhooks, customer links) is authenticated or rate limited and fails closed; customer links can't be enumerated.
- **Budgets enforced in CI:** Lighthouse and JavaScript-size limits at the achieved numbers plus 10%.
- **Native app:** an exact 15-minute phone checklist for Jacob (mic permission, keyboard overlap, safe areas, background and resume mid-call, a deep link into a quote, dark mode if supported).
- **Recovery:** `NEEDS_JACOB.md` confirms backups and point-in-time restore are on for Supabase, with restore steps. Escalation item if they aren't on.

## Step 2: the loop

1. **Rank.** List every metric not at target, gap as a % of baseline. Pick the largest user-visible gain per effort. Waits and dead ends in J2, J3 and J6 first.
2. **Diagnose before changing.** Find the cause in the trace (query, model call, bundle, render, layout, copy, flow). One paragraph in the PR.
3. **Fix with the simplest change that removes the cause.** In rough order of payoff: make the user not wait (stream, render the shell instantly, optimistic work, work after the response, prefetch); remove work (N+1 queries, missing indexes (a migration: escalate), caching, server components, lazy-load heavy libraries); a faster model where the evals allow (prove it on the voice and pipeline evals first); remove steps (pre-fill, merge screens, single confirm, delete warnings that need no action); make every step obvious (one primary action, plain words, progress for anything over 400 ms, empty states that offer the next step).
4. **Re-measure.** Affected journeys 3 times plus the full suite once. Keep only if the target metric improved ≥ 10% (or reached target) and nothing else regressed more than 5%. Otherwise revert and note it in `docs/rebuild/DECISIONS.md`.
5. **Ship.** One change per PR, before and after numbers, screenshots for visual changes. Escalate only what `AGENTS.md` requires.
6. **Update the scorecard,** then repeat.

## Rules

- Measure on the throttled phone profile, not a fast laptop. Medians of 3 runs, never a single run.
- Don't trade quality for speed: the voice eval sendable rate, pipeline fixtures and money properties must not drop.
- Don't redesign from taste: every change must move a journey metric or a reviewer score.
- No new features.
- Customer-facing legal or contractual copy escalates. Plain UI copy is yours.
- Budget: £10 a night and £250 a month for model and eval spend, logged in the scorecard.

## Stop conditions

- **Done:** every target and gate met on 3 consecutive full runs. Write `docs/rebuild/PRODUCTION_REPORT.md` (baseline vs final, what changed, the phone checklist).
- **Stalled:** five iterations in a row with no kept change. Write the report with what is blocking and stop.
- **Budget used,** or three weeks pass. Write the report and stop.
