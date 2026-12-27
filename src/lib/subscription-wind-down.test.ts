import { describe, expect, it, vi } from "vitest";
import { mockSupabaseClient } from "../../tests/helpers/supabase";
import { windDownSubscriptions, type WindDownStripe } from "./subscription-wind-down";

type World = {
  paid: Record<string, number[]>;
  live: Record<string, string>;
  cards: Record<string, string[]>;
};

const stripeFor = (world: World) => {
  const cancel = vi.fn(async (id?: string, _params?: { invoice_now: boolean; prorate: boolean }) => {
    world.live[id ?? ""] = "canceled";
  });
  const detach = vi.fn(async (id?: string) => {
    for (const customer of Object.keys(world.cards)) {
      world.cards[customer] = (world.cards[customer] ?? []).filter((card) => card !== id);
    }
  });
  const stripe: WindDownStripe = {
    invoices: {
      list: async (params) => ({
        data: (world.paid[params.subscription] ?? []).map((amount_paid, i) => ({
          id: `in_${params.subscription}_${i}`,
          amount_paid,
        })),
        has_more: false,
      }),
    },
    subscriptions: {
      retrieve: async (id) => ({ status: world.live[id] ?? "trialing" }),
      cancel,
    },
    paymentMethods: {
      list: async (params) => ({
        data: (world.cards[params.customer] ?? []).map((id) => ({ id })),
      }),
      detach,
    },
  };
  return { stripe, cancel, detach };
};

// mockSupabaseClient returns the same rows for every query, so one fixture
// serves both tables: the subscription columns and the company name.
const rows = [
  {
    contractor_id: "c1",
    id: "c1",
    company_name: "Acme Plumbing",
    stripe_subscription_id: "sub_1",
    stripe_customer_id: "cus_1",
    subscription_status: "trialing",
  },
  {
    contractor_id: "c2",
    id: "c2",
    company_name: "Beta Electrics",
    stripe_subscription_id: "sub_2",
    stripe_customer_id: "cus_2",
    subscription_status: "past_due",
  },
];

const freshWorld = (): World => ({
  paid: { sub_1: [], sub_2: [] },
  live: { sub_1: "trialing", sub_2: "past_due" },
  cards: { cus_1: ["pm_1"], cus_2: ["pm_2", "pm_3"] },
});

describe("windDownSubscriptions", () => {
  it("lists every subscription with what it has ever paid, and changes nothing by default", async () => {
    const world = freshWorld();
    world.paid.sub_2 = [];
    const { client } = mockSupabaseClient(rows);
    const { stripe, cancel, detach } = stripeFor(world);

    const report = await windDownSubscriptions(client, stripe, { execute: false });

    expect(report.lines.map((l) => [l.company, l.subscriptionId, l.totalPaidPennies])).toEqual([
      ["Acme Plumbing", "sub_1", 0],
      ["Beta Electrics", "sub_2", 0],
    ]);
    expect(report.executed).toBe(false);
    expect(cancel).not.toHaveBeenCalled();
    expect(detach).not.toHaveBeenCalled();
  });

  it("cancels immediately with no invoice and no proration, and detaches the cards", async () => {
    const world = freshWorld();
    const { client } = mockSupabaseClient(rows);
    const { stripe, cancel, detach } = stripeFor(world);

    const report = await windDownSubscriptions(client, stripe, { execute: true });

    expect(report.cancelled).toEqual(["sub_1", "sub_2"]);
    expect(cancel).toHaveBeenCalledWith("sub_1", { invoice_now: false, prorate: false });
    expect(cancel).toHaveBeenCalledWith("sub_2", { invoice_now: false, prorate: false });
    expect(detach).toHaveBeenCalledTimes(3);
    expect(report.cardsDetached).toBe(3);
  });

  it("is safe to run twice: the second run cancels nothing", async () => {
    const world = freshWorld();
    const { client } = mockSupabaseClient(rows);
    const first = stripeFor(world);
    await windDownSubscriptions(client, first.stripe, { execute: true });

    const second = stripeFor(world);
    const report = await windDownSubscriptions(client, second.stripe, { execute: true });

    expect(report.cancelled).toEqual([]);
    expect(report.alreadyCancelled).toEqual(["sub_1", "sub_2"]);
    expect(second.cancel).not.toHaveBeenCalled();
    expect(second.detach).not.toHaveBeenCalled();
  });

  it("changes nothing, even with --execute, if any subscription has ever taken a payment", async () => {
    const world = freshWorld();
    world.paid.sub_2 = [999];
    const { client } = mockSupabaseClient(rows);
    const { stripe, cancel, detach } = stripeFor(world);

    const report = await windDownSubscriptions(client, stripe, { execute: true });

    expect(report.hasTakenPayment.map((l) => l.subscriptionId)).toEqual(["sub_2"]);
    expect(report.hasTakenPayment[0]?.totalPaidPennies).toBe(999);
    expect(report.executed).toBe(false);
    expect(cancel).not.toHaveBeenCalled();
    expect(detach).not.toHaveBeenCalled();
  });
});
