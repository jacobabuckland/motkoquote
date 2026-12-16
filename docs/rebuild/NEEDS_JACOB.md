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

## Access and credentials

| Need | Exact step | Unblocks |
|---|---|---|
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
