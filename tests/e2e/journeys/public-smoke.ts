/**
 * The one journey that needs no account: the front door. It proves the
 * instrument end to end (throttling, waits, vitals, axe, screenshots) and
 * measures the pages everybody hits first. J1-J6 need a seeded test backend.
 */
import { startJourney } from "../lib/instrument";
import type { Browser } from "playwright";
import type { NetworkName } from "../lib/profiles";

export const publicSmoke = async (browser: Browser, base: string, shotDir: string, network: NetworkName) => {
  const j = await startJourney(browser, { name: "public-smoke", base, network, shotDir });
  try {
    await j.tap("open login", (p) => p.goto(`${base}/login`, { waitUntil: "load" }));
    await j.screen("login");
    await j.tap("go to sign up", (p) => p.goto(`${base}/signup`, { waitUntil: "load" }));
    await j.screen("signup");
    return await j.finish();
  } catch (e) {
    return await j.finish(e instanceof Error ? e.message : String(e));
  }
};
