#!/usr/bin/env tsx
/**
 * Fresh, invented data for ONE journey run, on top of seed-demo-contractor.ts.
 * Journeys mutate data (sending a quote, chasing an invoice), so every run gets
 * its own draft, its own overdue invoice and its own sent quote. Writes the ids
 * to harness/results/production/_seed.json. Local or test backends only.
 *
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/production/seed-journeys.ts
 */
import { createClient } from "@supabase/supabase-js";
import { mkdirSync, writeFileSync } from "node:fs";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
if (!/127\.0\.0\.1|localhost|motko-test/.test(url)) throw new Error(`Refusing to seed ${url}: local or motko-test only.`);

const admin = createClient(url, key, { auth: { persistSession: false } });
const li = (description: string, category: string, quantity: number, unit: string, unit_price: number) => ({ description, category, quantity, unit, unit_price });
const total = (items: ReturnType<typeof li>[]) => Math.round(items.reduce((s, i) => s + i.quantity * i.unit_price, 0) * 120) / 100;

(async () => {
  const { data: list } = await admin.auth.admin.listUsers();
  const user = list?.users.find((u) => u.email === "demo@harrisonelectrical.co.uk");
  if (!user) throw new Error("Run seed-demo-contractor.ts first.");
  const { data: c } = await admin.from("contractors").select("id").eq("owner_user_id", user.id).single();
  const contractorId = c!.id as string;
  // Start every run from the same state: remove the previous run's invented data.
  const { data: old } = await admin.from("customers").select("id").eq("contractor_id", contractorId).like("name", "Journey %");
  const oldIds = (old ?? []).map((r) => r.id as string);
  if (oldIds.length) {
    const { data: oj } = await admin.from("jobs").select("id").in("customer_id", oldIds);
    const jobIds = (oj ?? []).map((r) => r.id as string);
    if (jobIds.length) {
      { const r = await admin.from("job_costs").delete().in("job_id", jobIds); if (r.error) throw r.error; }
      const { data: oq } = await admin.from("quotes").select("id").in("job_id", jobIds);
      const qIds = (oq ?? []).map((r) => r.id as string);
      if (qIds.length) { const c2 = await admin.from("contracts").delete().in("quote_id", qIds); if (c2.error) throw c2.error; }
      if (qIds.length) { const r = await admin.from("invoices").delete().in("quote_id", qIds); if (r.error) throw r.error; }
      { const r = await admin.from("quotes").delete().in("job_id", jobIds); if (r.error) throw r.error; }
      { const r = await admin.from("jobs").delete().in("id", jobIds); if (r.error) throw r.error; }
    }
    { const r = await admin.from("customers").delete().in("id", oldIds); if (r.error) throw r.error; }
  }
  const tag = Date.now().toString(36).slice(-4);

  const make = async (name: string, status: "draft" | "sent" | "accepted", items: ReturnType<typeof li>[], opts: { overdueInvoice?: boolean } = {}) => {
    const { data: cu } = await admin.from("customers").insert({ contractor_id: contractorId, name, contact: { email: "test@example.com", phone: "07700 900000" } }).select("id").single();
    const { data: job } = await admin.from("jobs").insert({
      contractor_id: contractorId, customer_id: cu!.id, transcript: `${name}: ${items.map((i) => i.description).join(", ")}`,
      extracted_json: { scope_items: items.map((i) => i.description), timeline: "1 week" }, status: status === "draft" ? "draft" : "quoted",
    }).select("id").single();
    const now = new Date();
    const { data: q } = await admin.from("quotes").insert({
      job_id: job!.id, total: total(items), line_items_json: items, status, sent_at: status === "draft" ? null : now.toISOString(),
    }).select("id").single();
    let invoiceId: string | null = null;
    if (opts.overdueInvoice) {
      const { data: inv } = await admin.from("invoices").insert({
        quote_id: q!.id, amount: total(items), status: "sent", due_date: new Date(now.getTime() - 10 * 864e5).toISOString().slice(0, 10),
      }).select("id").single();
      invoiceId = inv!.id as string;
    }
    return { jobId: job!.id as string, quoteId: q!.id as string, invoiceId, customer: name };
  };

  const seed = {
    draft: await make(`Journey Draft ${tag}`, "draft", [li("Fit six downlights", "materials", 6, "each", 45), li("Labour", "labour", 0.5, "day", 280)]),
    owed: await make(`Journey Owing ${tag}`, "accepted", [li("Replace consumer unit", "materials", 1, "unit", 420), li("Labour", "labour", 1, "day", 280)], { overdueInvoice: true }),
    sent: await make(`Journey Customer ${tag}`, "sent", [li("Rewire garage", "labour", 2, "day", 280), li("Cable and fittings", "materials", 1, "job", 180)]),
    contract: await make(`Journey Signer ${tag}`, "accepted", [li("Loft conversion wiring", "labour", 3, "day", 280), li("Consumer unit", "materials", 1, "unit", 400)], { overdueInvoice: false }),
  };
  const cq = seed.contract.quoteId;
  const { data: ct } = await admin.from("contracts").insert({
    quote_id: cq, status: "sent", sent_at: new Date().toISOString(), deposit_pct: 25,
    rendered_body: "## Agreement\nThe trader will carry out the work described in the quote for the price stated. Payment is due on completion.",
    terms_text: "Payment due on completion.",
  }).select("id").single();
  const { data: ci } = await admin.from("invoices").insert({ quote_id: cq, amount: total([li("x", "labour", 1, "d", 1)]) * 0 + 1344, status: "sent", due_date: new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10) }).select("id").single();
  (seed.contract as Record<string, unknown>).contractId = ct!.id;
  (seed.contract as Record<string, unknown>).invoiceId = ci!.id;
  mkdirSync("harness/results/production", { recursive: true });
  writeFileSync("harness/results/production/_seed.json", JSON.stringify(seed, null, 1));
  console.log("seeded", tag);
})().catch((e) => { console.error(JSON.stringify(e)); process.exit(1); });
