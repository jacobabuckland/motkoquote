# Needs Jacob

Everything blocked on a person. **Rule (27 Dec 2026): nothing here is a terminal
command.** Every item is one tap on your phone: merge a PR, approve a workflow
run, or reply one word. The three one-time setup items need the GitHub website
(github.com in your phone browser), because the GitHub app cannot add secrets.

## One-time setup (once, ever)

| # | Do this | Why |
|---|---|---|
| S1 | GitHub > repo > Settings > Environments > New environment `production` > tick **Required reviewers**, add yourself > Deployment branches: **main only** | Makes every production change wait for your tap |
| S2 | Settings > Secrets and variables > Actions > add **`SUPABASE_ACCESS_TOKEN`** (supabase.com > Account > Access Tokens), **`SUPABASE_DB_PASSWORD`** (project database password), **`SUPABASE_PROJECT_REF`** (the id in your Supabase dashboard URL) | "Apply migrations" and "Set voice v2" |
| S3 | Later, only for the subscription clean-up: add **`STRIPE_SECRET_KEY`**, **`SUPABASE_URL`**, **`SUPABASE_SERVICE_ROLE_KEY`** | "Cancel old subscriptions" |

## Now (in order)

1. **Merge the PR "Status, Apply migrations workflow, voice v2 for Burton"** (one tap). It adds the workflows below; GitHub only offers a manual workflow once it is on `main`.
2. Do S1 and S2.
3. **Actions > "Apply migrations" > Run workflow.** Read the dry-run summary (it should list 88 and 89), then tap **Approve** on the waiting run. It applies them and reads the new tables back from production. Reply **`applied`** and I will register the proposals cron (#4) and merge Stage 2.
4. **Actions > "Set voice v2 for one trade" > Run workflow** (company: Burton Plumbing, enabled: true), then approve. Then run the 10-minute phone test in `docs/rebuild/BURTON_V2_TEST.md`. Reply **`v2 good`** or **`v2 bad`**.
5. **Subscription removal (#882 is live).** Add S3, then **Actions > "Cancel old subscriptions" > Run workflow**, read the dry run, approve. Then in Stripe remove `STRIPE_SUBSCRIPTION_PRICE_ID` and archive the £9.99 price (Stripe dashboard on your phone; I cannot do it).
6. **Pricing change (PRs #883, #884, #885).** Not ready to merge yet; each waits on the previous. Reply **`start date <date>`** and I will re-point them, put the date in the notice for you to approve, and tell you the order of taps.

## Production-ready mission (`docs/rebuild/PRODUCTION.md`)

I built the measuring instruments but **cannot take a baseline** (and so cannot start fixing) without a test backend. One-time, from your phone browser:

- **P1:** Supabase: create a second project named `motko-test` (not production). Reply **`test project made`** and add its secrets in GitHub: `E2E_SUPABASE_URL`, `E2E_SUPABASE_ANON_KEY`, `E2E_SUPABASE_SERVICE_ROLE_KEY`.
- **P2:** Vercel: add a Preview environment pointing at those values. Reply **`preview ready`** with its URL.
- I then add "Apply migrations to the test project" and a seed workflow, you approve them, and I write J1 to J6 against the preview and take the baseline.
- **P3:** Reviewer model: reply **`use claude`** to let the usability review use an Anthropic key, or tell me another provider.
- **P4 (recovery gate):** Supabase dashboard > Project Settings > Database > Backups: confirm **Point in time recovery** is on, then reply **`pitr on`** or **`pitr off`**. I cannot see this from here.

## Decisions waiting on you (reply one word)

- **Pipeline Scenario 1: `waive` or `fix`.** See the status report. I recommend `waive` for 14 days (a re-record needs an Anthropic key).
- **Receipt reading model:** `claude-3-5-sonnet-20241022` is not on Anthropic's price page and may be retired. Reply `check` and I will test it and report.

## Standing

- **Budget (confirmed 27 Dec 2026): £10 a night, £250 a month.**
- `MOTKO_AUTOMATION_SEND_CONTRACTOR_IDS` stays empty: no customer message can be sent by Motko until you put an id in it.
- Higher Realtime rate limit, a different-family model key for the simulated contractor, branch protection requiring `gate`, a test-to-speech key, a Vercel preview credential, and attaching `motko-site`: still open, none block the items above.
