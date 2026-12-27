// Subscriptions created before the subscription was removed will keep sending
// events until they are cancelled in Stripe. The endpoint must answer 200 and
// touch nothing: a non-2xx makes Stripe retry an event nobody will act on.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createNextRequest } from "../helpers/next-request";

const constructEvent = vi.fn();
const dbCalls: string[] = [];
const stripeCalls: string[] = [];

vi.mock("@/lib/stripe-client", () => ({
  getStripeClient: () => ({
    webhooks: { constructEvent },
    subscriptions: { update: async () => void stripeCalls.push("subscriptions.update") },
    setupIntents: { retrieve: async () => void stripeCalls.push("setupIntents.retrieve") },
    customers: { update: async () => void stripeCalls.push("customers.update") },
    paymentMethods: { attach: async () => void stripeCalls.push("paymentMethods.attach") },
  }),
}));

vi.mock("@/lib/settle-paid-job", () => ({ settlePaidJob: async () => {} }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      dbCalls.push(table);
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "update", "upsert", "insert", "delete"]) {
        chain[m] = () => chain;
      }
      chain.maybeSingle = async () => ({ data: null, error: null });
      chain.single = async () => ({ data: null, error: null });
      return chain;
    },
    rpc: async () => {
      dbCalls.push("rpc");
      return { data: null, error: null };
    },
  }),
}));

const post = async (type: string, id = "evt_1") => {
  constructEvent.mockReturnValue({ id, type, data: { object: { id: "sub_1", mode: "setup" } } });
  const { POST } = await import("@/app/api/stripe/webhook/route");
  return POST(
    createNextRequest({
      method: "POST",
      url: "https://motko.app/api/stripe/webhook",
      body: {},
      headers: { "stripe-signature": "sig" },
    }),
  );
};

beforeEach(() => {
  dbCalls.length = 0;
  stripeCalls.length = 0;
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
});

describe.each([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
  "checkout.session.completed",
  "setup_intent.succeeded",
])("%s", (type) => {
  it("answers 200 and changes nothing", async () => {
    const response = await post(type);
    expect(response.status).toBe(200);
    expect(dbCalls).toEqual([]);
    expect(stripeCalls).toEqual([]);
  });

  it("answers 200 again when Stripe replays it", async () => {
    await post(type, "evt_replay");
    const again = await post(type, "evt_replay");
    expect(again.status).toBe(200);
    expect(dbCalls).toEqual([]);
  });
});
