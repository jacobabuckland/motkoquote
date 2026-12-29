#!/usr/bin/env bash
# Start a LOCAL Supabase (Docker) with every migration applied, for measuring
# against a backend that is not production. Prints KEY=value lines on stdout.
#
# Migration 55 revokes grants on settle_fee_collection(), a function that reached
# production outside the migration flow and exists in no migration. On a fresh
# database it does not exist, so the migration fails. For the LOCAL database
# only, a stub is created first; the working-tree file is restored straight
# after. Production's migration history is untouched.
set -euo pipefail
M=supabase/migrations/00000000000055_revoke_definer_function_grants.sql
cp "$M" /tmp/m55.orig
{ echo 'create or replace function public.settle_fee_collection(uuid, text, timestamptz) returns void language sql as $$ select $$;'; cat /tmp/m55.orig; } > "$M"
trap 'cp /tmp/m55.orig "$M"' EXIT
npx supabase start -x studio,imgproxy,realtime,edge-runtime,logflare,vector,mailpit,storage-api,postgres-meta,supavisor >&2
npx supabase status -o env
