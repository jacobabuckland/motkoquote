#!/usr/bin/env python3
"""Read what migrations created back from PRODUCTION, to prove it landed.

`supabase migration list` only proves a version was RECORDED. A migration can be
recorded as applied while its DDL never ran (a ghost apply from `migration
repair`), so this asks the live database whether each new table and column
exists. Exits non-zero, and says which, if anything is missing.

Usage: verify-applied-migrations.py <migration.sql> [...]
Env:   SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_REF
Reads only: it sends select statements and nothing else.
"""
import json
import os
import re
import sys
import urllib.request

REF = os.environ["SUPABASE_PROJECT_REF"]
TOKEN = os.environ["SUPABASE_ACCESS_TOKEN"]
IDENT = r'"?([a-z_][a-z0-9_]*)"?'


def query(sql: str):
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{REF}/database/query",
        data=json.dumps({"query": sql}).encode(),
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


tables, columns = set(), set()
for path in sys.argv[1:]:
    sql = re.sub(r"--[^\n]*", "", open(path).read()).lower()
    for m in re.finditer(rf"create table (?:if not exists )?(?:public\.)?{IDENT}", sql):
        tables.add(m.group(1))
    for m in re.finditer(
        rf"alter table (?:if exists )?(?:only )?(?:public\.)?{IDENT}((?:\s|.)*?);", sql
    ):
        for c in re.finditer(rf"add column (?:if not exists )?{IDENT}", m.group(2)):
            columns.add((m.group(1), c.group(1)))

missing = []
print("Read back from production:")
for t in sorted(tables):
    rows = query(
        f"select 1 as ok from information_schema.tables where table_schema='public' and table_name='{t}'"
    )
    print(f"  table  public.{t}: {'present' if rows else 'MISSING'}")
    if not rows:
        missing.append(f"table {t}")
for t, c in sorted(columns):
    if t in tables:
        continue
    rows = query(
        "select 1 as ok from information_schema.columns where table_schema='public' "
        f"and table_name='{t}' and column_name='{c}'"
    )
    print(f"  column public.{t}.{c}: {'present' if rows else 'MISSING'}")
    if not rows:
        missing.append(f"column {t}.{c}")
if not tables and not columns:
    print("  (these migrations add no tables or columns to read back)")
if missing:
    print("\nNOT PROVEN: " + ", ".join(missing))
    sys.exit(1)
print("\nAll new tables and columns exist on production.")
