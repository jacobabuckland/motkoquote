# Production scorecard

**Status: NO BASELINE YET.** The instruments are built and verified; the six journeys cannot be measured from this session. Nothing below is a baseline, and no fix has been made (the brief forbids fixes before one exists).

## What is built (this PR)

| Instrument | State |
|---|---|
| Throttled phone profile (390x844, CPU 4x, Fast 4G / Slow 3G / offline) | Built, `tests/e2e/lib/profiles.ts` |
| Journey recorder: time to done, taps, keystrokes, screens, waits >300 ms with cause, dead ends ("did nothing", uncaught errors), noise (alerts, toasts, dialogs), console errors, failed requests | Built and run, `tests/e2e/lib/instrument.ts` |
| Per screen: LCP, CLS, total blocking time, INP, JS shipped, axe serious+critical, screenshot | Built and run |
| Runner (N runs, raw JSON to `harness/results/production/`) and medians table | Built and run, `scripts/production/` |
| Manual workflow to run it on a URL and keep the results | `.github/workflows/production-measure.yml` (not yet run) |
| Journey `public-smoke` (login and sign-up pages) | Runs; **checks the instrument only** |
| J1 to J6 | **Not written.** They need a seeded test backend and account to be written against and verified; I will not write them blind |
| Lighthouse CI, Sentry/server timings, `pipeline_ms`, usability reviewer | Not started |

## Instrument check (NOT a baseline)

`public-smoke`, 3 runs against a local production build with a placeholder Supabase URL, so it measures nothing about the real product. It proves the recorder works end to end: 3 of 3 runs completed, waits were captured with their cause, vitals and axe results recorded, screenshots written (`harness/results/production/instrument-check/`).

## Blockers (all in NEEDS_JACOB.md)

1. **A test backend:** a separate Supabase project (not production) with migrations applied, plus a seeded test account with invented customers, and a Vercel preview pointed at it. I must not run sign-up and send journeys against production.
2. **Keys for model-backed journeys** (J2 chat/voice, J1 drafting) on that preview, with the £10 a night budget.
3. **Reviewer model:** an Anthropic key (a different family from the OpenAI voice model) for the usability review.

Budget spent so far: £0 of model and eval spend.
