/**
 * J3-J6: journeys on the seeded invented data (scripts/production/seed-journeys.ts).
 * Each returns a JourneyResult; a thrown locator timeout becomes a recorded failure.
 */
import { readFileSync } from "node:fs";
import type { Browser } from "playwright";
import { startJourney } from "../lib/instrument";
import type { NetworkName } from "../lib/profiles";
import { assertSafeToSend } from "../lib/safety";

type Seed = Record<"draft" | "owed" | "sent" | "contract", { jobId: string; quoteId: string; invoiceId: string | null; customer: string; contractId?: string }>;
export const readSeed = (): Seed => JSON.parse(readFileSync("harness/results/production/_seed.json", "utf8"));
type Ctx = { browser: Browser; base: string; shotDir: string; network: NetworkName; storageState: string };
const T = { timeout: process.env.E2E_NETWORK === "slow3g" ? 90000 : 20000 };

const run = async (name: string, c: Ctx, auth: boolean, body: (j: Awaited<ReturnType<typeof startJourney>>) => Promise<void>) => {
  assertSafeToSend(process.env, c.base);
  const j = await startJourney(c.browser, { name, base: c.base, network: c.network, shotDir: c.shotDir, storageState: auth ? c.storageState : undefined });
  try { await body(j); return await j.finish(); } catch (e) { return await j.finish(e instanceof Error ? e.message.split("\n").slice(0, 3).join(" ") : String(e)); }
};

/** J3: open a drafted quote, change one price and the deposit, send. */
export const j3 = (c: Ctx) => run("J3-fix-and-send", c, true, async (j) => {
  const s = readSeed();
  await j.tap("open the app", (p) => p.goto(`${c.base}/dashboard`, { waitUntil: "load" }));
  await j.screen("home");
  await j.tap("open Jobs", (p) => p.getByRole("link", { name: "Jobs", exact: true }).last().click());
  await j.screen("jobs");
  await j.tap("open the draft", (p) => p.getByRole("link", { name: s.draft.customer }).first().click());
  await j.screen("job");
  await j.tap("Price it up", (p) => p.getByRole("link", { name: "Price it up" }).first().click());
  await j.screen("quote editor");
  await j.tap("open a line", (p) => p.getByRole("button", { name: /Fit six downlights/ }).click());
  await j.type("change the price", (p) => p.getByLabel("Cost (£)").fill("50"), 2);
  await j.type("set the deposit", (p) => p.getByPlaceholder("e.g. 25% or £500").fill("25%"), 3);
  await j.tap("save changes", (p) => p.getByRole("button", { name: "Save changes" }).click());
  await j.tap("Send quote", (p) => p.getByRole("button", { name: "Send quote" }).click());
  await j.page.getByText(/Quote saved|Quote sent|sent/i).first().waitFor(T);
  await j.screen("sent");
});

/** J4: see what is owed, chase one unpaid invoice. */
export const j4 = (c: Ctx) => run("J4-money", c, true, async (j) => {
  const s = readSeed();
  await j.tap("open the app", (p) => p.goto(`${c.base}/dashboard`, { waitUntil: "load" }));
  await j.tap("open Money", (p) => p.getByRole("link", { name: "Money" }).first().click());
  await j.screen("money");
  await j.tap("open the overdue job", (p) => p.getByRole("link", { name: new RegExp(s.owed.customer) }).first().click());
  await j.screen("overdue job");
  await j.tap("send a reminder", (p) => p.getByRole("button", { name: /Send a reminder now/ }).click());
  await j.page.getByText(/reminder (sent|queued)|Reminder sent|We couldn't reach|sent/i).first().waitFor(T);
  await j.screen("reminder sent");
});

/** J5: record a cost against a job. */
export const j5 = (c: Ctx) => run("J5-cost", c, true, async (j) => {
  const s = readSeed();
  await j.tap("open the job", (p) => p.goto(`${c.base}/jobs/${s.owed.jobId}`, { waitUntil: "load" }));
  await j.screen("job");
  await j.tap("+ Add cost", (p) => p.getByRole("button", { name: "+ Add cost" }).click());
  await j.type("describe the cost", (p) => p.getByPlaceholder("e.g. Timber for roof frame").fill("Cable drum"), 10);
  await j.type("amount", (p) => p.getByPlaceholder("0.00").fill("64.50"), 5);
  await j.tap("save the cost", (p) => p.getByRole("button", { name: "Add cost", exact: true }).click());
  await j.page.getByText("Cable drum").first().waitFor(T);
  await j.screen("cost recorded");
});

/**
 * J6: the customer opens the quote link, accepts, signs the contract and reaches the invoice.
 * The contract and invoice are separate seeded records, reached by their own links as the
 * emails would deliver them. The pay-by-bank step needs a Stripe TEST-mode connected
 * account, which a local backend does not have, so the journey stops at the invoice page
 * (which says payments are not set up). Re-baseline on motko-test to reach it.
 */
export const j6 = (c: Ctx) => run("J6-customer", c, false, async (j) => {
  const s = readSeed();
  await j.tap("open the quote link", (p) => p.goto(`${c.base}/q/${s.sent.quoteId}`, { waitUntil: "load" }));
  await j.screen("quote");
  await j.tap("Accept quote", (p) => p.getByRole("button", { name: "Accept quote" }).click());
  await j.page.getByText("You accepted this quote").waitFor(T);
  await j.screen("accepted");
  await j.tap("open the contract link", (p) => p.goto(`${c.base}/c/${s.contract.contractId}`, { waitUntil: "load" }));
  await j.screen("contract");
  await j.type("type your name", (p) => p.getByRole("textbox").first().fill("Dave Marsh"), 10);
  await j.tap("tick agree", (p) => p.locator("input[type=checkbox]").first().check());
  await j.tap("Sign contract", (p) => p.getByRole("button", { name: "Sign contract" }).click());
  await j.page.getByText(/signed|thank you/i).first().waitFor(T);
  await j.screen("signed");
  await j.tap("open the invoice link", (p) => p.goto(`${c.base}/i/${s.contract.invoiceId}`, { waitUntil: "load" }));
  await j.screen("invoice");
});

const JOB_TEXT = "Quote Dave Marsh, replace the kitchen consumer unit and fit six downlights, about a day and a half, I will supply the materials, two of us.";

/** The shared tail of J1 and J2: wait for the drafted quote and open it ready to send. Needs a model key. */
const quoteReady = async (j: Awaited<ReturnType<typeof startJourney>>) => {
  const link = j.page.locator('a[href*="/quote"], a[href*="/jobs/"]').filter({ hasText: /quote|price it up|review|send/i }).first();
  await link.waitFor({ timeout: 90000 });
  await j.screen("quote ready");
};

/** J2: open the app, describe a job in chat, quote ready to send. UNVERIFIED beyond the model call (no model key in the authoring session). */
export const j2 = (c: Ctx) => run("J2-returning-quote", c, true, async (j) => {
  await j.tap("open the app", (p) => p.goto(`${c.base}/dashboard`, { waitUntil: "load" }));
  await j.screen("home");
  await j.type("describe the job", (p) => p.getByPlaceholder("Message Motko").fill(JOB_TEXT), JOB_TEXT.length);
  await j.tap("send the message", (p) => p.keyboard.press("Enter"));
  await quoteReady(j);
});

/** J1: sign up, set up, first quote drafted. UNVERIFIED beyond sign-up and the model call. Ends at the drafted quote; sending reuses J3's tail. */
export const j1 = (c: Ctx) => run("J1-first-quote", c, false, async (j) => {
  const email = `journey+${Date.now().toString(36)}@example.com`;
  await j.tap("open sign up", (p) => p.goto(`${c.base}/signup`, { waitUntil: "load" }));
  await j.screen("signup");
  await j.type("email", (p) => p.getByPlaceholder("you@company.co.uk").fill(email), email.length);
  await j.type("password", (p) => p.getByPlaceholder("At least 8 characters").fill("Journey!2026pw"), 14);
  await j.type("confirm password", (p) => p.locator("input[type=password]").nth(1).fill("Journey!2026pw"), 14);
  await j.tap("create account", (p) => p.getByRole("button", { name: "Create account" }).click());
  await j.page.waitForURL(/get-the-app|setup/, { timeout: 30000 }).catch(() => undefined);
  await j.screen("after sign up");
  await j.tap("go to setup", (p) => p.goto(`${c.base}/setup`, { waitUntil: "load" }));
  await j.type("trade", (p) => p.getByPlaceholder("e.g. Electrician").fill("Electrician"), 11);
  await j.type("day rate", (p) => p.getByPlaceholder("e.g. 300").fill("280"), 3);
  await j.tap("save details", (p) => p.getByRole("button", { name: "Save details" }).click());
  await j.screen("setup saved");
  await j.tap("start a quote", (p) => p.goto(`${c.base}/jobs/new`, { waitUntil: "load" }));
  await j.tap("type the quote instead", (p) => p.getByRole("button", { name: "Type the quote in instead" }).click());
  await j.screen("type the quote");
  await j.type("describe the job", (p) => p.locator("textarea").first().fill(JOB_TEXT), JOB_TEXT.length);
  await j.tap("submit", (p) => p.keyboard.press("Enter"));
  await quoteReady(j);
});
