#!/usr/bin/env tsx
/**
 * Run journeys N times and write raw results.
 *   npx tsx scripts/production/measure.ts --base=http://localhost:3100 --journey=j3,j4 --runs=3 --label=local-backend
 * Seeded journeys re-seed before every run (needs NEXT_PUBLIC_SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY). Raw JSON: harness/results/production/<label>/.
 */
import { chromium } from "playwright";
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { publicSmoke } from "../../tests/e2e/journeys/public-smoke";
import { j1, j2, j3, j4, j5, j6 } from "../../tests/e2e/journeys/seeded";
import type { NetworkName } from "../../tests/e2e/lib/profiles";

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1] ?? d;
const base = arg("base", "http://localhost:3100");
const names = arg("journey", "public-smoke").split(",");
const runs = Number(arg("runs", "3"));
const network = arg("network", "fast4g") as NetworkName;
const label = arg("label", new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-"));
process.env.E2E_NETWORK = network;
const email = process.env.E2E_EMAIL ?? "demo@harrisonelectrical.co.uk";
const password = process.env.E2E_PASSWORD ?? "MotkoDemo!2026";

(async () => {
  const out = `harness/results/production/${label}`;
  mkdirSync(`${out}/shots`, { recursive: true });
  const browser = await chromium.launch(process.env.PW_EXECUTABLE ? { executablePath: process.env.PW_EXECUTABLE } : {});
  // Sign in once, unthrottled and unmeasured: the journeys start from "open the app".
  const storageState = `${out}/auth.json`;
  const lc = await browser.newContext();
  const lp = await lc.newPage();
  await lp.goto(`${base}/login`);
  await lp.fill("input[type=email]", email);
  await lp.fill("input[type=password]", password);
  await lp.getByRole("button", { name: /sign in/i }).first().click();
  await lp.waitForURL(/dashboard|setup/, { timeout: 30000 });
  await lc.storageState({ path: storageState });
  await lc.close();
  for (const name of names) {
    for (let i = 1; i <= runs; i++) {
      if (name !== "public-smoke") execSync("npx tsx scripts/production/seed-journeys.ts", { stdio: ["ignore", "ignore", "inherit"] });
      const c = { browser, base, shotDir: `${out}/shots`, network, storageState };
      const res = name === "public-smoke" ? await publicSmoke(browser, base, c.shotDir, network)
        : await { j1, j2, j3, j4, j5, j6 }[name as "j3"](c);
      writeFileSync(`${out}/${name}-${network}-run${i}.json`, JSON.stringify(res, null, 1));
      console.log(`${name} run ${i}: ${res.completed ? "ok" : "FAILED " + res.failure} ${res.timeToDoneMs}ms, waits ${res.waits.length}, errs ${res.consoleErrors.length}/${res.failedRequests.length}`);
    }
  }
  await browser.close();
})();
