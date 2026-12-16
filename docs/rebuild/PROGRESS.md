# Progress

## Done
- #877: VOICE-0..3, QUOTE-1, DASH-1. #878: VOICE-4 machine, VOICE-9 eval, VOICE-10 spike, DASH-1 30-day rule.

## In progress (this branch)
- VOICE-5 ask policy, VOICE-6 v2 prompt, VOICE-7 background saves + latency capture, VOICE-8 live checklist.
- Eval of v2 against the baseline, iterating.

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
- **T2, money rounding (needs a decision from Jacob):** `lineItemTotal` rounds a half-penny tie DOWN when the float product sits just under .5 (1 x £23,271.35 x 1.5 charges £34,907.02, not £34,907.03). One penny, on the ordinary path. Pinned by an `it.fails` test in `tests/properties/quote-totals.property.test.ts`; the fix is integer pence in `lineItemTotal`. Not changed: it alters charged amounts.
