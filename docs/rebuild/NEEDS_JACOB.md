# Needs Jacob

Everything that is blocked on a person, in one place. Each item: what, why, the exact
command or setting, what it unblocks. Work continues on everything not listed here.
Raised 16 Dec 2026.

## Decisions

### 1. Half-penny rounding in `lineItemTotal` (money)
- **What:** `lineItemTotal` (`src/lib/quote-math.ts`) rounds with `Math.round(q*p*mult*people*100)/100`
  on floats. When the exact product is a half penny (for example 1 x 23,271.35 x 1.5 = 34,907.025)
  the float product lands just under .5 and rounds **down**, one penny below the exact half-up answer.
- **Evidence:** `tests/properties/quote-totals.property.test.ts`, the `it.fails("KNOWN BUG ...")` case.
- **Options:** (a) fix with integer pence arithmetic (changes a charged amount by 1p on ties only);
  (b) leave it and keep the test pinned.
- **Money impact:** not yet measured against real quotes. Needs a read-only query of sent quotes
  re-priced both ways; I can write that as a script and report the count if you want (a).
- **Unblocks:** a green property suite with no pinned bug.

### 2. Two migrations to apply (schema before code; nothing reads them yet)
- `supabase/migrations/00000000000088_proposed_actions.sql`: the `ProposedAction` table and its
  audit trail (Stage 2). `supabase/migrations/00000000000089_voice_session_recordings.sql`:
  recordings of real calls for replay, service role only (Stage 3).
- **Command:** `supabase db push` against the linked project, then `supabase migration list` to
  confirm 88 and 89 are applied.
- **Checked:** both applied cleanly to a scratch Postgres 16 and their rules were exercised there
  (proposed to approved or dismissed only, no edits, no double decision, duplicate key refused,
  one account cannot see or decide another's, recordings unreadable by `authenticated` and `anon`).
  `scripts/ci/migration-safety.ts` passes. They are additive, and nothing in the app reads them
  until the code that uses them ships, so applying changes nothing for anyone.
- **Not yet:** the 30-day purge of recordings is a server route, not a migration (the repo's safety
  check refuses any `delete from` in a migration, and I did not loosen it).

### 3. Customer-facing copy to approve before any follow-up is enabled
- The follow-up messages (day 3 and day 7) and the line telling contractors that calls are recorded
  are customer-facing and partly legal wording. Drafts will be in `docs/rebuild/COPY.md`; nothing
  sends, and nothing records, until you have approved them.
- Both stay off for every account except the test account: `MOTKO_AUTOMATION_SEND_CONTRACTOR_IDS`
  is empty by default (`src/lib/proposed-actions/guard.ts`), so no customer message can be sent
  by Motko until you put an id in it.

## Access and credentials

| Need | Exact step | Unblocks |
|---|---|---|
| Higher Realtime rate limit | OpenAI: raise the `gpt-realtime-mini` tokens-per-minute limit (it is 200,000 now) | The text eval is limited to about one 20-turn call a minute, so 144 calls (24 scenarios x 3 runs x 2 variants) take hours, and a call that hits the limit has to be repeated |
| Different-family model key for the simulated contractor | Add an Anthropic API key for `api.anthropic.com` to this environment (a `request_credential` form), or tell me a different provider to use | Stage 1 item 1 asks for a persona from a different model family than the Realtime model under test. Until then the persona is an OpenAI chat model (`gpt-4.1-mini`), a different model but the same family |
| Branch protection with required checks | GitHub: Settings > Branches > `main`: require `gate` and the PR checks | Merging without you reading each PR |
| Production migrations | `supabase db push` after each `needs-jacob` migration PR | Session recording (Stage 3) |
| Test-to-speech key, test-account login in CI secrets, Vercel preview credential | Not needed until Stages 4 and 5 | Real-audio set, synthetic monitor, visual regression |
| `motko-site` attached to the session | Attach `jacobabuckland/motko-site` | Marketing screenshot audit (Stage 5.6) |

## Standing

- **Budget:** the brief's defaults are in force (nightly £10, monthly £250) until you confirm them.
- **Pipeline Scenario 1** (`compile stage produces expected line items`) has been red on untouched
  `main` since 3 Sep. Merging is held to "no new failures"; the brief's rule that all four gates pass
  cannot be met on this tree until that is fixed or waived.


## Resolved 16 Dec
- #1 half-penny rounding: Jacob said "Fix bug"; `lineItemTotal` now settles float noise before rounding half up (1 x £23,271.35 x 1.5 = £34,907.03). Property test no longer `it.fails`.
- #3 customer copy: Jacob said "Approved" (`docs/rebuild/COPY.md`).
- #2 migrations 88 and 89: NOT applied by me, see below.

## #4 Register the proposals cron route (public-route exposure, so yours to see)
`src/lib/proposed-actions/plan-run.ts` is built and tested. It reads nothing and writes nothing for any contractor not in `MOTKO_AUTOMATION_SEND_CONTRACTOR_IDS`. The route that calls it is held back in `docs/rebuild/pending/proposals-cron-route.ts.txt` because a cron route has to be listed as middleware-public, which is an unauthenticated surface (it fails closed on `CRON_SECRET`, like `/api/cron/chase`). To enable, after migration 88 is applied:
1. Move that file to `src/app/api/cron/proposals/route.ts`.
2. Add `"/api/cron/proposals"` beside `"/api/cron/chase"` in `src/lib/supabase/middleware.ts` and in the three lists in `tests/acceptance/99.test.ts` (the registry it is meant to be added to).
3. Add `{ "path": "/api/cron/proposals", "schedule": "0 9 * * *" }` to `vercel.json`.
4. Set `MOTKO_AUTOMATION_SEND_CONTRACTOR_IDS` to the Burton Plumbing contractor id only.
Say "register it" and I will do steps 1 to 3 as a PR labelled `needs-jacob`.

## #5 What "spoken questions" should count (scenario 1 bar)
The exit bar says scenario 1 takes at most 7 spoken questions. The eval counter counts every spoken assistant turn, including the opening invitation and the closing read-back, so a call that asks all six required groups cannot come in under 8. Options: (a) keep the counter and raise the bar to 8; (b) count only questions after the opening (floor 7). I recommend (b) and will report both until you pick. No code is changed either way until you say.

- #5 resolved 19 Dec: Jacob chose to count questions after the opening. Eval runs from this date report that; earlier result files used the old count (subtract 1 per run to compare). Bar stays at 7.

## Update 25 Dec: Stage 2 code that reads `proposed_actions` is on its own branch
CI's `schema-drift-probe` (correctly) refused code that reads `proposed_actions` while production does not have the table, the schema-before-code rule. So #880 carries migrations 88 and 89 and only the pure Stage 2 code (guard, schedule, copy). The store, the cron planner and the approve/dismiss action are on `claude/stage2-proposals-after-migration`. After `supabase db push`, say "apply done" and I will merge that branch and continue with #4 (the cron route).
