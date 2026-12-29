#!/usr/bin/env tsx
/**
 * Independent usability review of one run's screenshots. The reviewer sees ONLY
 * the screenshots and the journey goal, never the code or the product's own
 * descriptions. Scores each screen 1-5 on the five questions in
 * docs/rebuild/PRODUCTION.md and lists problems with fixes.
 *
 *   ANTHROPIC_API_KEY=... npx tsx scripts/production/review.ts <label>
 * Writes harness/results/production/<label>/review.json. Costs model spend: it
 * sends at most one request per journey (budget: GBP 10 a night).
 */
import Anthropic from "@anthropic-ai/sdk";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const label = process.argv[2];
const dir = `harness/results/production/${label}`;
const GOALS: Record<string, string> = {
  "J1-first-quote": "A new tradesperson signs up, sets up their business and gets their first quote drafted and sent.",
  "J2-returning-quote": "A returning tradesperson describes a job in chat and gets a quote ready to send.",
  "J3-fix-and-send": "A tradesperson opens a drafted quote, changes one price and the deposit, and sends it.",
  "J4-money": "A tradesperson sees what they are owed and chases one unpaid invoice.",
  "J5-cost": "A tradesperson records a cost against a job.",
  "J6-customer": "A customer opens a quote link, accepts it, signs the contract and reaches the invoice.",
};
// A model of a different family to the OpenAI voice model under test. Not the app's own model constants:
// this is tooling, and it should be pinned deliberately when it changes.
const REVIEW_MODEL = process.env.REVIEW_MODEL ?? "claude-sonnet-4-6";

(async () => {
  const client = new Anthropic();
  const out: Record<string, unknown> = {};
  for (const [journey, goal] of Object.entries(GOALS)) {
    const shots = readdirSync(`${dir}/shots`).filter((f) => f.startsWith(journey + "-")).sort();
    // one run's screens: the first screenshot of each step name
    const seen = new Set<string>();
    const pick = shots.filter((f) => { const k = f.replace(/^.*?-\d\d-/, ""); if (seen.has(k)) return false; seen.add(k); return true; });
    if (!pick.length) continue;
    const content: Anthropic.Messages.ContentBlockParam[] = [{
      type: "text",
      text: `You are an independent usability reviewer. A user is trying to do this on a phone: "${goal}". Below are the screens they see, in order, each preceded by its filename. For EACH screen score 1-5 on: next_step_obvious; plain_language; no_skippable_reading; tap_targets_44px; text_contrast_AA. Then list problems (screen, problem, fix). Reply with JSON only: {"screens":[{"file":"","scores":{"next_step_obvious":0,"plain_language":0,"no_skippable_reading":0,"tap_targets_44px":0,"text_contrast_AA":0},"problems":[{"problem":"","fix":""}]}]}`,
    }];
    for (const f of pick) {
      content.push({ type: "text", text: f });
      content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: readFileSync(`${dir}/shots/${f}`).toString("base64") } });
    }
    const res = await client.messages.create({ model: REVIEW_MODEL, max_tokens: 4000, messages: [{ role: "user", content }] });
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    try { out[journey] = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)); } catch { out[journey] = { raw: text }; }
    console.log(journey, "reviewed", pick.length, "screens");
  }
  writeFileSync(`${dir}/review.json`, JSON.stringify(out, null, 1));
})();
