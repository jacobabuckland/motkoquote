#!/usr/bin/env tsx
/**
 * Run journeys N times and write raw results.
 *   npx tsx scripts/production/measure.ts --base=https://motko.app --journey=public-smoke --runs=3 [--network=fast4g|slow3g]
 * Raw JSON goes to harness/results/production/<label>/. Medians: scorecard.ts.
 */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { publicSmoke } from "../../tests/e2e/journeys/public-smoke";
import type { NetworkName } from "../../tests/e2e/lib/profiles";

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1] ?? d;
const base = arg("base", "http://localhost:3000");
const journey = arg("journey", "public-smoke");
const runs = Number(arg("runs", "3"));
const network = arg("network", "fast4g") as NetworkName;
const label = arg("label", new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-"));
const JOURNEYS = { "public-smoke": publicSmoke } as const;

(async () => {
  const fn = JOURNEYS[journey as keyof typeof JOURNEYS];
  if (!fn) throw new Error(`Unknown journey ${journey}. Implemented: ${Object.keys(JOURNEYS).join(", ")}`);
  const out = `harness/results/production/${label}`;
  mkdirSync(`${out}/shots`, { recursive: true });
  const browser = await chromium.launch(process.env.PW_EXECUTABLE ? { executablePath: process.env.PW_EXECUTABLE } : {});
  for (let i = 1; i <= runs; i++) {
    const res = await fn(browser, base, `${out}/shots`, network);
    writeFileSync(`${out}/${journey}-${network}-run${i}.json`, JSON.stringify(res, null, 1));
    console.log(`run ${i}: ${res.completed ? "ok" : "FAILED " + res.failure} ${res.timeToDoneMs}ms, waits ${res.waits.length}, errors ${res.consoleErrors.length}`);
  }
  await browser.close();
})();
