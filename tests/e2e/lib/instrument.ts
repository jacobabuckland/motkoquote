/**
 * Journey instrument. Drives a page like a user on a throttled phone and records
 * what the production brief asks for: time to done, actions, waits, dead ends,
 * noise, errors, page vitals, JS shipped, and serious accessibility violations.
 *
 * It changes nothing in the product. Waits are measured in the page, so the
 * numbers are the user's, not the server's.
 */
import type { Browser, BrowserContext, Page } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { CPU_SLOWDOWN, NETWORKS, THINK_TIME_MS, VIEWPORT, type NetworkName } from "./profiles";

export type Wait = { step: string; ms: number; cause: "network" | "render"; slowRequest?: string; visibleProgress: boolean };
export type Screen = {
  step: string;
  url: string;
  vitals: { lcp: number | null; cls: number; tbt: number; inp: number | null };
  jsBytes: number;
  axe: { serious: number; critical: number; rules: string[] };
  screenshot: string;
};
export type JourneyResult = {
  journey: string;
  network: NetworkName;
  base: string;
  startedAt: string;
  completed: boolean;
  failure?: string;
  timeToDoneMs: number;
  actions: { taps: number; keystrokes: number; screens: number };
  waits: Wait[];
  slowestWaitMs: number;
  deadEnds: string[];
  noise: number;
  consoleErrors: string[];
  failedRequests: string[];
  screens: Screen[];
};

const INIT = `
(() => {
  const w = window;
  w.__m = { lcp: null, cls: 0, tbt: 0, inp: null, mut: 0, noise: 0 };
  try { new PerformanceObserver(l => { const e = l.getEntries(); const x = e[e.length-1]; w.__m.lcp = x.startTime; }).observe({type:'largest-contentful-paint',buffered:true}); } catch(e){}
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) w.__m.cls += e.value; }).observe({type:'layout-shift',buffered:true}); } catch(e){}
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) if (e.duration > 50) w.__m.tbt += e.duration - 50; }).observe({type:'longtask',buffered:true}); } catch(e){}
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) if (e.interactionId) w.__m.inp = Math.max(w.__m.inp || 0, e.duration); }).observe({type:'event',buffered:true,durationThreshold:16}); } catch(e){}
  const NOISE = '[role=alert],[role=status],[data-sonner-toast],[role=dialog],[aria-live=assertive]';
  const start = () => {
    new MutationObserver(ms => {
      w.__m.mut = performance.now();
      for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches?.(NOISE) || n.querySelector?.(NOISE))) w.__m.noise++;
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });
  };
  if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start);
})();`;

export type Journey = {
  /** A realistic action: `act` marks a tap or a typed string and waits for the screen to respond. */
  tap: (label: string, fn: (p: Page) => Promise<unknown>) => Promise<void>;
  type: (label: string, fn: (p: Page) => Promise<unknown>, chars: number) => Promise<void>;
  /** A screen the user has arrived at: records vitals, JS and accessibility, and a screenshot. */
  screen: (name: string) => Promise<void>;
  page: Page;
  finish: (failure?: string) => Promise<JourneyResult>;
};

export const startJourney = async (
  browser: Browser,
  opts: { name: string; base: string; network?: NetworkName; shotDir: string; storageState?: string },
): Promise<Journey> => {
  const network = opts.network ?? "fast4g";
  const context: BrowserContext = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    storageState: opts.storageState,
  });
  await context.addInitScript(INIT);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", NETWORKS[network]);

  const r: JourneyResult = {
    journey: opts.name, network, base: opts.base, startedAt: new Date().toISOString(),
    completed: false, timeToDoneMs: 0, actions: { taps: 0, keystrokes: 0, screens: 0 },
    waits: [], slowestWaitMs: 0, deadEnds: [], noise: 0, consoleErrors: [], failedRequests: [], screens: [],
  };
  const inflight = new Map<string, number>();
  page.on("console", (m) => { if (m.type() === "error") r.consoleErrors.push(m.text().slice(0, 200)); });
  page.on("pageerror", (e) => { r.consoleErrors.push(`pageerror: ${e.message.slice(0, 200)}`); r.deadEnds.push(`uncaught error: ${e.message.slice(0, 120)}`); });
  page.on("request", (q) => inflight.set(q.url(), Date.now()));
  page.on("requestfinished", (q) => inflight.delete(q.url()));
  page.on("requestfailed", (q) => { inflight.delete(q.url()); r.failedRequests.push(`${q.method()} ${new URL(q.url()).pathname} ${q.failure()?.errorText ?? ""}`); });
  page.on("response", (s) => { if (s.status() >= 400) r.failedRequests.push(`${s.request().method()} ${new URL(s.url()).pathname} ${s.status()}`); });
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) r.actions.screens += 0; });

  let t0 = 0;
  let screenCount = 0;
  const lastUrl = { v: "" };

  const act = async (label: string, fn: (p: Page) => Promise<unknown>, taps: number, keys: number) => {
    await page.waitForTimeout(THINK_TIME_MS); // fixed think time, excluded from waits
    if (!t0) t0 = Date.now();
    const before = await page.evaluate(() => (window as unknown as { __m: { mut: number } }).__m?.mut ?? 0).catch(() => 0);
    const urlBefore = page.url();
    const reqBefore = inflight.size;
    const a = Date.now();
    await fn(page);
    const fnMs = Date.now() - a;
    const navigated = page.url() !== urlBefore;
    r.actions.taps += taps;
    r.actions.keystrokes += keys;
    // Time until the page visibly responds: a DOM change or a navigation.
    // A navigation is the whole load: the user sees the old screen or a blank until it finishes.
    let first = navigated ? fnMs : 0;
    const deadline = a + 8000;
    while (!navigated && Date.now() < deadline) {
      const m = await page.evaluate(() => (window as unknown as { __m: { mut: number } }).__m?.mut ?? 0).catch(() => before + 1);
      if (m !== before || page.url() !== urlBefore) { first = Date.now() - a; break; }
      await page.waitForTimeout(25);
    }
    if (!first) {
      if (inflight.size > reqBefore) first = Date.now() - a;
      else if (taps) r.deadEnds.push(`"${label}" did nothing (no change, no navigation, no request)`);
    }
    if (first > 300) {
      const slow = [...inflight.entries()].sort((x, y) => x[1] - y[1])[0]?.[0];
      r.waits.push({
        step: label, ms: first, cause: inflight.size || slow ? "network" : "render",
        slowRequest: slow ? new URL(slow).pathname : undefined,
        // A wait counts as having visible progress if the page changed in the first 400 ms.
        visibleProgress: first <= 400,
      });
    }
    await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => undefined);
    if (page.url() !== lastUrl.v) { lastUrl.v = page.url(); }
  };

  return {
    page,
    tap: (label, fn) => act(label, fn, 1, 0),
    type: (label, fn, chars) => act(label, fn, 1, chars),
    screen: async (name) => {
      screenCount += 1;
      r.actions.screens = screenCount;
      const m = await page.evaluate(() => (window as unknown as { __m: { lcp: number | null; cls: number; tbt: number; inp: number | null; noise: number } }).__m);
      const jsBytes = await page.evaluate(() =>
        performance.getEntriesByType("resource").filter((e) => (e as PerformanceResourceTiming).initiatorType === "script" || e.name.endsWith(".js"))
          .reduce((s, e) => s + ((e as PerformanceResourceTiming).encodedBodySize || 0), 0));
      const ax = await new AxeBuilder({ page }).analyze().catch(() => ({ violations: [] as { impact?: string | null; id: string }[] }));
      const serious = ax.violations.filter((v) => v.impact === "serious");
      const critical = ax.violations.filter((v) => v.impact === "critical");
      const shot = `${opts.shotDir}/${opts.name}-${String(screenCount).padStart(2, "0")}-${name.replace(/\W+/g, "-")}.png`;
      await page.screenshot({ path: shot }).catch(() => undefined);
      r.noise = Math.max(r.noise, m?.noise ?? 0);
      r.screens.push({
        step: name, url: new URL(page.url()).pathname,
        vitals: { lcp: m?.lcp ?? null, cls: m?.cls ?? 0, tbt: Math.round(m?.tbt ?? 0), inp: m?.inp ?? null },
        jsBytes, axe: { serious: serious.length, critical: critical.length, rules: [...serious, ...critical].map((v) => v.id) }, screenshot: shot,
      });
    },
    finish: async (failure) => {
      r.timeToDoneMs = t0 ? Date.now() - t0 : 0;
      r.completed = !failure;
      r.failure = failure;
      r.slowestWaitMs = r.waits.reduce((m, w) => Math.max(m, w.ms), 0);
      await context.close();
      return r;
    },
  };
};
