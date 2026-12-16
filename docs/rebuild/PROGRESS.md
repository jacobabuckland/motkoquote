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
| | Baseline (v1, text) | v2 after VOICE-6 (text) |
|---|---|---|
| Required-slot completion | 50% | 64% |
| Name asked (not volunteered) | 80% | 100% |
| Spoken questions / call | 7.2 | 10.2 |
| Questions for answered slots | 19 | 2 |
| Cap endings | 1 | 1 |

Exit bar not met yet (needs >= 95% completion, 0 cap endings, scenario 1 <= 7 questions).
Single runs, noisy: treat as direction, not a result.
