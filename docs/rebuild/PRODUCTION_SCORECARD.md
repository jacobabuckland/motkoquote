# Production scorecard

**Baseline label: "local backend".** Taken 29 Dec 2026 on `main` @ `1b60dc3` (+ instruments) against a LOCAL Supabase (Docker, every migration applied, seeded invented data), the app built against it, Stripe unset, Resend no-op, Twilio unset. Throttle: 390x844, CPU 4x, Fast 4G (1.6 Mbps, 150 ms) for 3 runs and Slow 3G (400 kbps, 400 ms) for 1 run. The brief's baseline is medians of 3 runs. **Re-baseline against `motko-test` + a Vercel preview when it exists** (it adds a real CDN, real latency and Stripe test mode).

## What is measured so far

| Journey | State |
|---|---|
| J3 fix and send, J4 money, J5 cost, J6 customer | **Baselined** (below) |
| J1 first quote, J2 returning quote | **Written, not baselined**: both call the drafting model, which needs `ANTHROPIC_API_KEY` (a secret Jacob adds). The "Production baseline" workflow runs them when the key exists |
| Lighthouse CI, server/AI timings (query counts, TTFT, `pipeline_ms`, `turn_latency_ms`), usability review | **Not yet.** The reviewer script is written (`scripts/production/review.ts`) and runs in the workflow once the key exists. Server timings not started |
| Budget spent so far | £0 (no model calls) |

## Medians (Fast 4G x3; Slow 3G x1)

| Journey | Runs | Done | Time to done (ms) | Slowest wait (ms) | Taps | Keys | Screens | Dead ends | Noise | Console errs | Failed reqs | Serious+critical a11y | Worst LCP (ms) | Worst CLS | Max INP (ms) | JS (KB) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| J3-fix-and-send @ fast4g | 3 | 3/3 | 15099 | 2841 | 9 | 5 | 5 | 0 | 0 | 0 | 0 | 1 | 1144 | 0.001 | 48 | 2077 |
| J3-fix-and-send @ slow3g | 1 | 1/1 | 26164 | 10224 | 9 | 5 | 5 | 0 | 0 | 0 | 0 | 1 | 4304 | 0.003 | 40 | 2077 |
| J4-money @ fast4g | 3 | 3/3 | 9688 | 2823 | 4 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 1152 | 0.001 | 40 | 1233 |
| J4-money @ slow3g | 1 | 1/1 | 19944 | 10202 | 4 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 4304 | 0.002 | 24 | 1233 |
| J5-cost @ fast4g | 3 | 3/3 | 9673 | 3301 | 5 | 15 | 2 | 0 | 0 | 0 | 0 | 0 | 844 | 0.037 | 88 | 788 |
| J5-cost @ slow3g | 1 | 1/1 | 19057 | 12020 | 5 | 15 | 2 | 0 | 0 | 0 | 0 | 0 | 2108 | 0.703 | 64 | 788 |
| J6-customer @ fast4g | 3 | 3/3 | 13373 | 2741 | 7 | 10 | 5 | 0 | 1 | 0 | 0 | 0 | 804 | 0.000 | 48 | 1514 |
| J6-customer @ slow3g | 1 | 1/1 | 23992 | 10053 | 7 | 10 | 5 | 0 | 1 | 0 | 0 | 0 | 2120 | 0.001 | 40 | 1514 |


How to read it: "Time to done" excludes the fixed 600 ms think time per action. "Slowest wait" is the longest gap between an action and a visible change; for a page load it is the whole load (the old screen or blank is what the user sees). "JS (KB)" is encoded JavaScript summed over the screens of the journey, so it overcounts shared chunks on client navigations; per-route figures need Lighthouse. LCP, CLS, INP are the worst over the journey's screens (they accumulate within one page session). Taps include typing into a field as one tap and each typed character as a keystroke.

## What the baseline already says

1. **The slowest wait in every journey is the first cold load: 2.7 to 3.3 s on Fast 4G, 10 to 12 s on Slow 3G**, with nothing visible until it finishes. Target (half, and the floor "no wait over 400 ms without visible progress") needs both fewer bytes and an instant shell.
2. **The first-load JavaScript is about 400 KB gzip on every authenticated route.** The shared chunks are Sentry plus React (141 KB gz), zod (62 KB gz), supabase-js (57 KB gz). `/start` (the guest funnel) additionally ships a 458 KB gz PDF renderer (`@react-pdf`) that no signed-in route loads.
3. **J5 on Slow 3G: CLS 0.703** (floor 0.05). A large layout shift on the add-cost screen.
4. **Accessibility:** one serious violation on Home (`label-content-name-mismatch`).
5. **A clean seeded quote still shows "This isn't in the call: check it before you send" prompts** on the customer fields at send time, which the brief wants at zero for a clean quote (noise is not yet counted by the recorder for inline text; this was seen on the screen).
6. **J6 cannot reach pay-by-bank locally**: the invoice page says payments are not set up, because there is no Stripe test connected account. It stops at the invoice page; re-baseline on `motko-test` with Stripe test mode.
7. Money: the customer quote page shows the VAT-inclusive total (£888.00) while the trade's job page and invoice show the net amount for the same seeded quote (£840.00 for the job, £1,344.00 vs £1,488.00 on the contract): seed data may be inconsistent rather than the app, but it must be checked under "totals agree across quote page, PDF, SMS, email and invoice".

## Targets (computed from this baseline; floors apply where stricter)

| Metric | Baseline (Fast 4G) | Target |
|---|---|---|
| Time to done J3 / J4 / J5 / J6 | 15.1 / 9.7 / 9.7 / 13.4 s | 7.5 / 4.8 / 4.8 / 6.7 s |
| Slowest wait (all journeys) | 2.7 to 3.3 s | at most 1.4 s, and visible progress within 400 ms |
| Worst LCP | 0.8 to 1.15 s (4.3 s Slow 3G) | at most 2.0 s; Slow 3G halved to 2.2 s |
| Max INP | 24 to 88 ms | already under 150 ms |
| CLS | up to 0.037 (0.703 Slow 3G) | at most 0.05 on both |
| Taps+keys J3 / J4 / J5 / J6 | 14 / 4 / 20 / 17 | 7 / 2 / 10 / 8 |
| Screens J3 / J4 / J5 / J6 | 5 / 3 / 2 / 5 | 3 / 2 / 1 / 3 |
| Serious+critical a11y | 1 | 0 |
| First-load JS (authenticated route) | about 400 KB gz | about 200 KB gz |
| Console errors, failed requests | 0 | 0 |

## Loop log

| Iteration | Change | Metric moved | Kept? |
|---|---|---|---|
| (none yet) | | | |
