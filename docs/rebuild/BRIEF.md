# Motko build brief: sequenced (replaces both earlier prompts)

This replaces `motko-claude-code-build-prompt.md` and `motko-claude-code-test-system-prompt.md`. Where they disagree with this file, this file wins. Where this file disagrees with `AGENTS.md`, `AGENTS.md` wins.

You are the lead engineer on Motko (`jacobabuckland/motkoquote`, plus `jacobabuckland/motko-site` when attached). Work in stages. Do not start a stage until the previous one meets its exit bar, except where a stage says it can run in parallel. Keep `docs/rebuild/PLAN.md`, `PROGRESS.md` and `DECISIONS.md` current. Run `git pull` before each session; `FACTORY.md` is at the repo root on `main`, and the design rules are in `docs/design-rules.md`.

---

## Where things stand (16 Dec 2026)

- **Merged:** #877 (VOICE-0 to 3, QUOTE-1, DASH-1), #878 (VOICE-4 intake machine, VOICE-9 text eval, VOICE-10 talk-first spike, DASH-1 30-day rule) and #879 (VOICE-5 to 8: v2 ask policy, prompt, background saves, live checklist). The `voice_v2` flag is off for everyone.
- **v2 vs v1, text-mode eval, one run each:** slot completion 51% vs 57%; name asked 100% vs 50%; questions repeating an answered slot 1 vs 11; 0 cap endings for both. v2 is not ready. Suspected causes: a scripted contractor that answers each question once, timeouts, and `declined_slots` values the schema rejects.
- **Property tests found a rounding bug.** It is a money change, so it escalates under `AGENTS.md`.
- **Blocked on access:** production migrations (Supabase is read-only here), the `motko-site` repo, branch protection and a Vercel preview credential, real-device latency.

## What "10x" means here, and when to stop

**10x means building and proving changes far faster and more reliably than manual phone testing.** Measured as:

1. **Bug to proven fix:** under 24 hours from a reproduced defect to a merged fix with a test that failed before it.
2. **Unedited PRs:** at least 80% of PRs merged without Jacob editing them.
3. **Zero escaped regressions:** no voice or pricing regression reaches production in a week.
4. **Sendable quotes:** on the realistic eval (Stage 1), a mean of at least 95% across 3 runs, with no scenario below 85%. Sendable means all required slots, correct totals, zero false warnings.

**The mission is done when all of these hold:**

- v2 meets the Stage 1 exit bar and Jacob has switched it on for every account.
- Stage 2 follow-ups work end to end on the test account.
- The nightly scorecard has been stable for 7 consecutive nights.

**Stop early and write `docs/rebuild/REPORT.md` instead if:**

- the monthly budget is used;
- four weeks pass from this brief;
- or the same exit bar fails three iterations in a row with no improvement in the metric. Report what was tried and what is thought to be wrong.

## Budget

Jacob to confirm. Defaults until he does:

| Item | Cap |
| --- | --- |
| Nightly API spend (all suites combined) | £10 |
| Monthly API spend (everything, including builds) | £250 |
| Parallel attempts per hard ticket | 3, only for tickets where a single attempt has already failed its tests once |
| Eval repetitions | 3 per scenario per run |

Log spend per suite in the scorecard. When a nightly run would exceed its cap, run the cheapest suites first and skip the rest, saying so.

## What you decide alone, and what Jacob signs off

**Decide alone:** code and test structure; refactors and rewrites that keep every test green; eval design; the order of work within a stage; PR scope; copy that is not legal, contractual or money-related.

**Escalate to Jacob, as listed in `AGENTS.md`:** money (fees, pricing, rounding, Stripe, deposits, invoice amounts); customer-facing legal or contractual copy; irreversible writes, including every production migration; auth and permissions; App Store submission surfaces.

**Also escalate:** turning on `voice_v2` or any customer-messaging feature for a real account; rolling back production; repo settings (branch protection, required checks); new credentials; raising the budget.

**How to escalate:** collect every item in `docs/rebuild/NEEDS_JACOB.md`. For each, give what is needed, why, the exact command or setting, and what it unblocks. Keep working on anything not blocked. Never wait idle.

**Merging:** until Jacob sets branch protection, merge only when `npm run typecheck`, `npm run lint`, `npm test` and `npm run test:pipeline` pass locally, and state that in the PR. Changes that need escalation stay as open PRs labelled `needs-jacob`.

## Rules for judging work

- **Tests decide.** Break ties first by independent review, then by simplicity: fewer concepts and fewer special cases. Line count is reported but never decides on its own.
- **Split by responsibility, not size.** There is no file-length cap. Split a file only when it holds more than one responsibility.
- **Reviewers from a different family where possible** (the GPT tester in `harness/` is one). Where it isn't, the reviewer gets only the ticket, the diff and the tests, never the implementer's reasoning.
- **No single-run numbers.** Every eval number is the mean of at least 3 runs, reported with its range.
- **Ground truth comes from outside your own work.** A grader or a gold set written by the agent counts as advisory until checked against Jacob's labels or real recorded sessions.
- **Assumptions get a spike first.** Anything this brief calls an assumption gets a spike of at most one day before it is built. If the spike fails, write up why in `DECISIONS.md` and move on.

---

## Stage 1: make v2 measurably better than v1

Cheap, no new credentials. The text eval, the property tests and the event-ordering search can run in parallel.

1. **A realistic simulated contractor.** Replace the scripted contractor with a persona driven by a separate model call (a different model family where available). Each scenario gives the persona a hidden job sheet (the facts) and a style: terse, rambling, volunteers everything, forgets things, corrects themselves, answers before being asked, says "yeah" without information. The persona answers only what it is asked or what its style volunteers. It may need asking twice. It never sees the expected slot list. Keep the original 12 scenarios and add one style variant of each (24 total).
2. **Fix the known measurement faults first:** the `declined_slots` values the schema rejects ("dropped unparseable fields"); eval timeouts (raise them or make them event-driven); any score that counts a slot as missed when the job sheet never contained it.
3. **Read the misses before changing behaviour.** Per slot and per scenario, classify each miss as: never asked; asked but the answer was not extracted; extracted but rejected; or the persona never gave it. Fix in that order of frequency. No new prompt rules: fix the policy, the extraction or the schema.
4. **Money property tests (`fast-check`).** Invariants, in pence: the total equals the sum of the lines plus VAT, with VAT rounded once, half up; the deposit plus the balance equals the total, and the deposit is never more than the total; a fixed price absorbs the materials; every stated price is either on a line or flagged; the SMS, email, quote page, PDF and invoice totals agree. 10,000 seeded cases on every PR. Each violation is a `needs-jacob` PR with the failing case, the proposed fix and the money impact (which quotes would change, by how much).
5. **Event-ordering search on the intake machine.** Explore every ordering of Realtime events, timer fires and button presses up to depth 12 on every PR, and deeper nightly within budget. Properties: the name is spoken before any non-manual finish when missing; Motko never speaks twice without a contractor turn in between, apart from the opening; only one response is active at a time; no unasked slot is marked answered, and no answered slot is asked again; every path terminates with every timer resolved. Each counterexample becomes a minimal regression test.

**Exit bar:** v2 on the 24-scenario realistic eval, mean of 3 runs: slot completion ≥ 95% with no scenario below 85%; name asked 100% when not volunteered; 0 cap endings; scenario 1 in ≤ 7 spoken questions; v2 better than v1 on every metric; no open property or event-ordering counterexamples outside `needs-jacob`.

Then add "turn on v2 for all accounts" to `NEEDS_JACOB.md` with the evidence. Real-device latency is checked by Jacob on his phone at that point.

## Stage 2: close the loop on quotes (test account only)

Runs in parallel with the end of Stage 1, because it touches different code.

1. **Proposed actions as the single way Motko acts on a job.** Generalise the PA chat's confirmation gate (#867) and the chat confirm cards into one `ProposedAction` primitive: what, why, preview, approve or dismiss, audit trail.
2. **Draft reminder** to the contractor for drafts untouched for more than 48 hours: in-app plus push, at most one per draft per 3 days.
3. **Quote follow-ups** to the customer for sent, unaccepted quotes: at most 2, on day 3 and day 7, over the channel the quote went by, honouring opt-outs. Each is a proposed action the trade approves. Plain UK English in the trade's name.
4. **Deposit request on acceptance:** built as a proposed action, merged as `needs-jacob` (money).
5. **Hard guard:** a check in code, with a test, that refuses customer sends for any contractor other than Burton Plumbing until Jacob flips a setting.

**Exit bar:** on the test account, a sent quote produces the follow-ups on schedule, approved with one tap, with no duplicates. Cron runs are idempotent (two runs on the same day send nothing new). The guard test proves no other account can send.

## Stage 3: ground truth from outside the agent

Needs about an hour of Jacob's time. Prepare everything so it is quick.

1. **Gold set.** Generate 30 varied quotes, schedules of works and contracts from the eval runs. Put them in `docs/rebuild/gold/` with a one-page form per document: tick each rubric item, add a note if wrong. Add "label the gold set (about 45 min)" to `NEEDS_JACOB.md`. The document grader counts toward exit bars only once it agrees with Jacob's labels on at least 90% of items.
2. **Real sessions.** Write the session-recording migration (full Realtime event stream and transcript, service role only, 30-day retention, privacy policy line) as a `needs-jacob` PR. Once applied, ask Jacob for 10 real calls on his phone on the test account: varied jobs, some in a noisy place. These become replay tests and the reference set for Stage 4.
3. **Differential replay.** Once recordings exist, every voice or drafting PR includes a replay of all recorded sessions through the old and new versions, with each difference classified. Unexplained regressions block the merge.

## Stage 4: a small real-audio set

Assumption-heavy. Needs a text-to-speech key and the test account login in CI secrets.

1. **Spike (1 day): audio injection.** Chromium's fake capture file loops one file, so instead try overriding `navigator.mediaDevices.getUserMedia` with Playwright's `addInitScript`. Return a `MediaStream` from a Web Audio graph that plays clip N when the runner signals the contractor's turn. Prove one two-turn call against the real Realtime API. If it fails, document why and stop this stage.
2. **Small set.** 10 scripts × 2 voices × 2 noise levels (quiet, site) = 40 calls, run nightly within budget. Score them exactly like Stage 1.
3. **Reality check.** Compare text-to-speech results against Jacob's 10 real recordings on the same metrics. Report the gap. Text-to-speech results never count toward an exit bar on their own; the real recordings do.

## Stage 5: the rest

Each item gets a spike first, and each is optional if the budget or access isn't there. Order:

1. **Synthetic production monitor:** every 15 minutes on the test account (sign in, chat quote, public quote page, totals check). It alerts Jacob. It never rolls back by itself. It prepares the rollback command in the alert.
2. **Visual regression on preview deployments:** screens at 390 px and 1440 px, PDFs rendered to PNG, pixel diff plus a design critique against `docs/design-rules.md`. Needs the Vercel preview credential.
3. **Mutation testing (Stryker)** on `src/lib/voice/`, pricing and drafting, nightly within budget. Modules below 80% get tests before features.
4. **Red-team extraction agent**, nightly, capped at 50 attempts. Confirmed breaks become pipeline fixtures.
5. **Prompt and model tuning** against held-out scenarios, monthly, within budget.
6. **Marketing-site screenshot audit (`motko-site`):** 13 images, replace any real personal data. Needs the repo attached. If it isn't, list it in `NEEDS_JACOB.md`.

---

## Credentials and access

| Needed | Unlocks |
| --- | --- |
| Supabase write access, or Jacob running `supabase db push` | Session recording (Stage 3), any migration |
| Branch protection with required checks | Merging without Jacob reading each PR |
| Vercel preview credential | Playwright smoke tests and visual regression (Stage 5) |
| Text-to-speech API key | Real-audio set (Stage 4) |
| Test account login in CI secrets | Stage 4, synthetic monitor |
| `motko-site` attached to the session | Screenshot audit |

## Scorecard

Write `docs/rebuild/SCORECARD.md` after every nightly run. It leads with:

1. Sendable-quote rate (mean and range of 3 runs).
2. Open counterexamples (property and event-ordering).
3. Bug to proven fix, median.
4. Share of PRs merged unedited.
5. Spend last night and month to date against budget.

Then the 5 worst eval runs with links, and anything new in `NEEDS_JACOB.md`.

## Start

Pull `main`. Read this brief, `AGENTS.md` and the current `docs/rebuild/` files. Rewrite `PLAN.md` to this sequence. Then start Stage 1 item 2 (measurement faults) and item 1 (realistic contractor) together.
