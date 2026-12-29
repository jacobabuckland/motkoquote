#!/usr/bin/env tsx
/** Median of every metric per journey from a results folder. Usage: scorecard.ts <label> */
import { readdirSync, readFileSync } from "node:fs";
import type { JourneyResult } from "../../tests/e2e/lib/instrument";

const dir = `harness/results/production/${process.argv[2]}`;
const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
const rows: Record<string, JourneyResult[]> = {};
for (const f of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "auth.json")) {
  const r = JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as JourneyResult;
  (rows[`${r.journey} @ ${r.network}`] ??= []).push(r);
}
console.log("| Journey | Runs | Done | Time to done (ms) | Slowest wait (ms) | Taps | Keys | Screens | Dead ends | Noise | Console errs | Failed reqs | Serious+critical a11y | Worst LCP (ms) | Worst CLS | Max INP (ms) | JS (KB) |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const [k, rs] of Object.entries(rows)) {
  const sc = rs.flatMap((r) => r.screens);
  console.log(`| ${k} | ${rs.length} | ${rs.filter((r) => r.completed).length}/${rs.length} | ${med(rs.map((r) => r.timeToDoneMs))} | ${med(rs.map((r) => r.slowestWaitMs))} | ${med(rs.map((r) => r.actions.taps))} | ${med(rs.map((r) => r.actions.keystrokes))} | ${med(rs.map((r) => r.actions.screens))} | ${med(rs.map((r) => r.deadEnds.length))} | ${med(rs.map((r) => r.noise))} | ${med(rs.map((r) => r.consoleErrors.length))} | ${med(rs.map((r) => r.failedRequests.length))} | ${med(rs.map((r) => r.screens.reduce((s, x) => s + x.axe.serious + x.axe.critical, 0)))} | ${Math.round(Math.max(0, ...sc.map((s) => s.vitals.lcp ?? 0)))} | ${Math.max(0, ...sc.map((s) => s.vitals.cls)).toFixed(3)} | ${Math.round(Math.max(0, ...sc.map((s) => s.vitals.inp ?? 0)))} | ${Math.round(med(rs.map((r) => r.screens.reduce((s, x) => s + x.jsBytes, 0))) / 1024)} |`);
}
