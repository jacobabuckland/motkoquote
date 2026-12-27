// Finishing setup used to create a Stripe customer and a £9.99 subscription
// whenever STRIPE_SUBSCRIPTION_PRICE_ID was set. There is no subscription now,
// so it must make no Stripe call of any kind, even with that variable still set
// in the environment.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockSupabaseClient } from "../helpers/supabase";

const stripeCalls: string[] = [];

afterEach(() => {
  delete process.env.STRIPE_SUBSCRIPTION_PRICE_ID;
  vi.doUnmock("@/lib/supabase/server");
});

describe("finishing setup, with the old price id still configured", () => {
  it("creates no Stripe customer and no subscription", async () => {
    process.env.STRIPE_SUBSCRIPTION_PRICE_ID = "price_leftover";
    process.env.STRIPE_SECRET_KEY = "sk_test_x";

    const { client } = mockSupabaseClient([{ id: "contractor_1", business_profile: {} }]);
    Object.assign(client, {
      auth: {
        getUser: vi.fn(async () => ({
          data: { user: { id: "user_1", email: "owner@example.com", user_metadata: {} } },
          error: null,
        })),
        updateUser: vi.fn(async () => ({ data: {}, error: null })),
      },
    });

    vi.resetModules();
    vi.doMock("@/lib/supabase/server", () => ({ createClient: async () => client }));
    vi.doMock("@/lib/supabase/admin", () => ({ createAdminClient: () => client }));
    vi.doMock("@/lib/referral-signup", () => ({ provisionNewContractor: async () => {} }));
    vi.doMock("next/navigation", () => ({
      redirect: (to: string) => {
        throw new Error(`NEXT_REDIRECT ${to}`);
      },
    }));
    const handler = (name: string) => ({
      create: async () => void stripeCalls.push(`${name}.create`),
      update: async () => void stripeCalls.push(`${name}.update`),
    });
    const fakeStripe = { customers: handler("customers"), subscriptions: handler("subscriptions") };
    vi.doMock("stripe", () => ({ default: class { constructor() { Object.assign(this, fakeStripe); } } }));
    vi.doMock("@/lib/stripe-client", () => ({ getStripeClient: () => fakeStripe }));

    const { saveContractorSetup } = await import("@/app/setup/actions");
    await expect(saveContractorSetup({ company_name: "Acme Plumbing" })).rejects.toThrow(
      /NEXT_REDIRECT/,
    );

    expect(stripeCalls).toEqual([]);
  });
});
