// There is no subscription, so no subscription status may stand between a trade
// and creating work. These run the real server actions against a stub that
// HOLDS a subscription_projection row in every state the old code treated
// differently, and assert two things:
//   - the action never asks the projection a question, and
//   - whatever it does throw is not a billing lock-out.

import { afterEach, describe, expect, it, vi } from "vitest";
import { mockSupabaseClient } from "../helpers/supabase";

const STATUSES = ["trialing", "past_due", "unpaid", "canceled", "active", null] as const;

const projectionRow = (status: string | null) => ({
  contractor_id: "contractor_1",
  stripe_subscription_id: "sub_1",
  stripe_customer_id: "cus_1",
  subscription_status: status,
  trial_end: null,
  last_event_id: "evt_1",
  last_event_created: 1,
});

const contractor = { id: "contractor_1", trade: "Plumber", first_name: "Sam", day_rate: 200 };

const LOCKOUT = /subscription|read-only|view existing work|update.*card|billing/i;

const setup = (status: string | null) => {
  const rows = status === null ? [contractor] : [projectionRow(status), contractor];
  const { client, from } = mockSupabaseClient(rows);
  Object.assign(client, {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: "user_1" } }, error: null })) },
  });
  vi.resetModules();
  vi.doMock("@/lib/supabase/server", () => ({ createClient: async () => client }));
  vi.doMock("next/cache", () => ({ revalidatePath: () => {} }));
  return { from };
};

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

afterEach(() => {
  vi.doUnmock("@/lib/supabase/server");
  vi.doUnmock("next/cache");
});

describe.each(STATUSES)("a trade whose subscription row says %s", (status) => {
  it("can start a manual job", async () => {
    const { from } = setup(status);
    const { createManualJob } = await import("@/app/jobs/actions");
    await createManualJob().catch((err: unknown) => expect(message(err)).not.toMatch(LOCKOUT));
    expect(from).not.toHaveBeenCalledWith("subscription_projection");
  });

  it("can start a voice session", async () => {
    const { from } = setup(status);
    const { createRealtimeSession } = await import("@/app/jobs/actions");
    await createRealtimeSession().catch((err: unknown) => expect(message(err)).not.toMatch(LOCKOUT));
    expect(from).not.toHaveBeenCalledWith("subscription_projection");
  });

  it("can create a contract", async () => {
    const { from } = setup(status);
    const { createContract } = await import("@/app/dashboard/actions");
    await createContract({ quoteId: "quote_1", depositPct: 0, templateKey: "standard" } as never).catch(
      (err: unknown) => expect(message(err)).not.toMatch(LOCKOUT),
    );
    expect(from).not.toHaveBeenCalledWith("subscription_projection");
  });

  it("can create an invoice", async () => {
    const { from } = setup(status);
    const { createInvoice } = await import("@/app/dashboard/actions");
    await createInvoice({ quoteId: "quote_1", invoiceType: "deposit" }).catch((err: unknown) =>
      expect(message(err)).not.toMatch(LOCKOUT),
    );
    expect(from).not.toHaveBeenCalledWith("subscription_projection");
  });
});
