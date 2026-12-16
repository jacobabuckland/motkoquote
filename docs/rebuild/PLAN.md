# Rebuild plan

Written 16 Dec 2026 against `main` @ `dabb90a` plus the VOICE-5/6/7/8 work on this branch.
The mission brief arrived after Phases 1-3 were already largely under way, so this plan
maps the brief to what exists and orders what is left.

## Defects from the brief: confirmed or not

| # | Defect | Status |
|---|---|---|
| 1 | Cap counts silent turns | Confirmed (18 of 18 cap endings had < 12 spoken turns). Fixed in #877, `is-spoken-response.ts`. |
| 2 | Two owners of `response.create`, errors unhandled | Confirmed. v1: one queue + `error` handler (#877). v2: `create_response: false`, the controller is the only sender. |
| 3 | Name not asked on the cap path | Confirmed; cause was the eager update_sow-concludes rule plus the wrap detour racing the server. Fixed in #877, replayed from `776fcf56` in `intake-machine.test.ts`. `customer_name_asked` was also dead telemetry (page never forwarded it). |
| 4 | Fixed-price warnings contradict the quote | Confirmed; flags 11 and 12 were correct and kept, the rest fixed in #877 (QUOTE-1). Pipeline Scenario 1 `compile stage produces expected line items` has been red since 3 Sep on untouched `main`: a standing failure, not caused by this work. |
| 5 | "One sec" pauses | Confirmed. v2 merges locally, acks and sends the next response before the save; saves run in the background with retry (VOICE-7). |
| 6 | Too many askers | Confirmed. v2 prompt is under 1,000 words (VOICE-6); v2 has one decider (`ask-policy.ts`). v1 is untouched until v2 clears the exit bar. |
| 7 | No fast loop for the live call | Fixed: `intake-machine.ts` + `fake-realtime.ts` + `npm run eval:voice`. |
| 8 | Dashboard headline | Fixed in #877; drafts older than 30 days no longer count (decision 15 Dec). |
| 9 | Only invoices chased | Open: Phase 4. |
| 10 | Personal data on marketing site | Open: needs the `motko-site` repo attached. |

## Brief vs done

| Brief item | State |
|---|---|
| P1.2 intake machine, fake realtime, incident tests | Done (#878). |
| P1.4 `eval:voice`, 12 scenarios, baseline | Done (#878); baseline `harness/results/voice-eval/baseline-voice-9.json`. |
| P1.5 `voice_v2` flag | Done (#877, migration 87 applied). Off for everyone. |
| P1.1 required checks, Playwright smoke on the preview | Open. Needs repo branch-protection settings, which this session cannot change. |
| P1.3 session recording + `npm run replay` | Open. Needs a migration (see Blocked). |
| P2.1-P2.4 | Done (#877). |
| P2.5 marketing site | Blocked: `motko-site` not attached. |
| P3.1 ask policy | Built (`ask-policy.ts`), measured below. |
| P3.2 prompt < 1,000 words | Built; the dropped-rule map is in `DECISIONS.md`. |
| P3.3 no dead air + latency | Built; latency needs a real device to measure (text mode cannot). |
| P3.4 live checklist | Built (`live-checklist.tsx`). |
| P3.5 typed stated prices | Open. |
| P3.6 talk-first variant | Built as a spike (#878); comparison needs real audio. |
| P4 | Open. |

## Order from here

1. Finish and measure v2 against the exit bar; iterate on prompt and controller only where an eval shows it.
2. Replay + recording (needs a migration applied by a human; see Blocked).
3. Required checks and the Playwright smoke (needs repository settings).
4. Phase 4: truthful dashboard (done), proposed actions for drafts and quote follow-ups.
5. Typed stated prices, once the v2 evals say how much of `stated-prices.ts` still earns its keep.

## Test and build system (second brief, 16 Dec)

The second brief ("build and test system", T1-T12) supersedes the first brief's Phase 1.
Both pasted briefs are Jacob's; they are summarised here, not copied.

| Item | State | Notes |
|---|---|---|
| T1 intake machine | **Done** (#878). Pure `step(state, input, env)`, time is `env.now`, the component holds no counters or timers. Incident tests: 12 Sep, 21 Sep, 22 Sep, `776fcf56`. | v2 branch added here. The component is still ~1,400 lines; splitting it is T12. |
| T2 property tests (money) | Next. `fast-check` is not installed yet. | Invariants in pence; SMS/email/page/PDF/invoice parity is the part most likely to find real bugs. |
| T3 event-ordering search | Next after T2. The machine is pure, so a bounded exhaustive search over inputs is straightforward; the properties are listed in the brief. | |
| T4 real-audio E2E | Blocked on infrastructure, not design: needs a TTS provider key, Supabase storage for the corpus, ffmpeg, and Playwright against a preview URL with the test account's credentials. | Text-mode `eval:voice` (done) is the cheap rung below it. |
| T5 red team + mutation | Not started. Stryker on `src/lib/voice` and pricing first. | |
| T6 grader | Not started. | Gold set will be self-labelled and marked so. |
| T7 recording + diff-replay | Not started. Needs a table migration; this session's database access is read-only, so a migration will be checked in for a human to push. | |
| T8 visual regression | Not started. Needs a preview URL. | |
| T9 synthetic monitor + auto-rollback | Not started. Needs Vercel API credentials and a scheduler. | |
| T10 tuning, T11 parallel builds, T12 agent-friendly code | T10 needs T4-T6. T11 is a way of working, applied from the next hard ticket. T12 started: this plan and `docs/rebuild/DECISIONS.md`. | |

Safeguards held: nothing customer-facing outside the Burton Plumbing test account, no real
personal data in fixtures. Constraints of this session, recorded rather than worked around:
the database connector is read-only, `motko-site` is not attached, and pushes go to the
session branch only.
