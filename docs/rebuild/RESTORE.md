# Restoring Motko's database

**Position (27 Dec 2026):** point-in-time recovery is off and will stay off for now. Your plan is not recorded in this repo; check Supabase > Project Settings > Billing. Either way there is an off-Supabase nightly copy:

- **Pro plan:** Supabase keeps daily backups for 7 days (Dashboard > Database > Backups). Use those first for a quick restore. The nightly copy below is the second line.
- **Free plan:** Supabase keeps **no** backups you can restore from. The nightly copy is the only one.

## The nightly copy
Workflow "Nightly database backup" (02:47 UTC) dumps schema, data (`public` and `auth`) and roles, **encrypts** them (AES-256, passphrase in the `BACKUP_PASSPHRASE` secret), proves the file opens, and stores it as a GitHub Actions artifact for **14 days**. It does not include Storage files (receipt photos) or anything outside `public` and `auth`.

Add the secret once: GitHub > Settings > Secrets and variables > Actions > **`BACKUP_PASSPHRASE`** = a long random phrase. Keep a copy in your password manager: without it a backup cannot be opened. Run the workflow once by hand (Actions > Nightly database backup > Run workflow) to check it works.

## To restore (needs a computer; hand this to whoever is helping)
1. GitHub > Actions > Nightly database backup > choose the run you want > download the artifact `motko-db-backup-...`.
2. Decrypt and unpack: `gpg -d motko-YYYY-MM-DD.tgz.gpg | tar -xz` (asks for the passphrase). You get `schema.sql`, `data.sql`, `roles.sql`.
3. Create a NEW Supabase project (never restore over production blind). Then, with its database URL: `psql "$NEW_DB_URL" -f roles.sql -f schema.sql -f data.sql`.
4. Point a Vercel preview at the new project and check a login, a job and a quote.
5. To go live on it, change `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` in Vercel and redeploy. This is an irreversible-write decision: do it only with Jacob's approval.

Worst case today: you lose everything since 02:47 UTC that day, and receipt photos are not recovered.
