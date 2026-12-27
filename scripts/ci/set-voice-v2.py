#!/usr/bin/env python3
"""Flip contractors.voice_v2 for exactly one trade, then read it back.

preview: select only. apply: update only if exactly one trade matches by exact
company name (case-insensitive), then select again to prove the value.
Env: SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_REF, COMPANY, ENABLED (true|false)
Prints ids, never contact details.
"""
import json
import os
import sys
import urllib.request

REF, TOKEN = os.environ["SUPABASE_PROJECT_REF"], os.environ["SUPABASE_ACCESS_TOKEN"]
COMPANY = os.environ["COMPANY"].replace("'", "''")
ENABLED = "true" if os.environ.get("ENABLED", "true") == "true" else "false"


def q(sql):
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{REF}/database/query",
        data=json.dumps({"query": sql}).encode(),
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


where = f"lower(company_name) = lower('{COMPANY}')"
rows = q(f"select id, company_name, voice_v2 from public.contractors where {where}")
print("Matches:", json.dumps(rows))
if len(rows) != 1:
    sys.exit(f"Refusing: expected exactly one trade named '{os.environ['COMPANY']}', found {len(rows)}.")
if sys.argv[1] == "preview":
    print(f"Would set voice_v2 = {ENABLED} for that one trade. Nothing written.")
    sys.exit(0)
q(f"update public.contractors set voice_v2 = {ENABLED} where id = '{rows[0]['id']}'")
after = q(f"select id, company_name, voice_v2 from public.contractors where id = '{rows[0]['id']}'")
print("Read back:", json.dumps(after))
if str(after[0]["voice_v2"]).lower() != ENABLED:
    sys.exit("NOT PROVEN: the flag does not read back as requested.")
print(f"voice_v2 is now {ENABLED} for {after[0]['company_name']} only.")
