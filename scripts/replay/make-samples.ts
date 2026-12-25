/**
 * Writes the synthetic sample recordings in tests/replay/recordings/.
 *
 *   npx tsx scripts/replay/make-samples.ts
 *
 * Scripted with the fake Realtime driver, so they are reproducible and hold no real
 * person's words ("Test Customer" only). Real recordings (migration 89) go beside
 * them once there are any.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createFakeRealtime } from "../../tests/helpers/fake-realtime";

const OUT = path.resolve(__dirname, "../../tests/replay/recordings");
mkdirSync(OUT, { recursive: true });
const write = (name: string, recording: unknown) =>
  writeFileSync(path.join(OUT, name), JSON.stringify(recording, null, 2) + "\n");

// 1. A whole v2 call, start to finish: description, name, pricing, crew, materials,
//    dates, then the contractor says they are done.
{
  const call = createFakeRealtime({ variant: "v2" });
  call.connect();
  call.motkoSays("Alright Sam, tell me about the job.");
  call.contractorSays("Bathroom refit, fixed price six hundred pounds.");
  call.silentResponse();
  call.updateSow({ job_type: "Bathroom refit", pricing: { mode: "fixed", fixed_amount: 600 } });
  call.motkoSays("Who's this quote for?");
  call.contractorSays("Test Customer.");
  call.silentResponse();
  call.updateSow({ customer_name: "Test Customer" });
  call.motkoSays("Who's going to be on site?");
  call.contractorSays("Just me.");
  call.silentResponse();
  call.updateSow({ labour_plan: { people_count: 1, duration_days: null, crew_description: "just me" } });
  call.motkoSays("Who's supplying the materials?");
  call.contractorSays("I am.");
  call.silentResponse();
  call.updateSow({ materials_supply: { responsibility: "contractor", contractor_supplied: ["suite"], customer_supplied: [] } });
  call.motkoSays("When are you doing it?");
  call.contractorSays("I'll sort the dates later.");
  call.silentResponse();
  call.updateSow({ declined_slots: ["working_dates"] });
  call.advance(1000);
  write("v2-whole-call.json", call.toRecording("v2"));
}

// 2. The ordering the event-ordering search found: the contractor starts talking
//    before the opening response has been confirmed.
{
  const call = createFakeRealtime({ variant: "v2" });
  call.connect();
  call.contractorSays("Bathroom refit, fixed price six hundred.");
  call.advance(200);
  call.responseCreated();
  call.advance(800);
  call.motkoSays("Alright, talk me through the job.");
  write("v2-contractor-over-the-opening.json", call.toRecording("v2"));
}

// 3. A v1 call that wraps early, for the one still in production.
{
  const call = createFakeRealtime({ variant: "v1" });
  call.connect();
  call.motkoSays("Alright Sam, tell me about the job.");
  call.contractorSays("Swap a leaking tap in the kitchen. That's it.");
  call.silentResponse();
  call.updateSow({ job_type: "Tap swap" });
  call.motkoSays("Who's on site?");
  call.advance(20_000);
  write("v1-early-wrap.json", call.toRecording("v1"));
}
console.log("written to", OUT);
