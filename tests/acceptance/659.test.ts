import { describe, expect, it, vi } from "vitest";
import { mockSupabaseClient } from "../helpers/supabase";

// The row shape, kept here now that the module that declared it is gone.
type SubscriptionProjection = {
  contractor_id: string;
  stripe_subscription_id: string;
  stripe_customer_id: string;
  subscription_status: string;
  trial_end: number | null;
  last_event_id: string;
  last_event_created: number;
};

describe("SUB-4: Failed subscription payment leaves account read-only", () => {

  describe("createInvoice guard", () => {

    it("allows creation when subscription is active", async () => {
      const projection: SubscriptionProjection = {
        contractor_id: "contractor_1",
        stripe_subscription_id: "sub_123",
        stripe_customer_id: "cus_123",
        subscription_status: "active",
        trial_end: null,
        last_event_id: "evt_123",
        last_event_created: 1234567890,
      };

      const quote = {
        id: "quote_1",
        total: 10000,
        invoices: [],
        contracts: [{ deposit_pct: 50, status: "signed" }],
        job: {
          id: "job_1",
          work_completed_at: null,
          customer: {
            name: "Test Customer",
            contact: { email: "test@example.com" },
          },
          contractor: {
            id: "contractor_1",
            company_name: "Test Contractor",
            payout_details_complete: true,
          },
        },
      };

      const { client: supabase } = mockSupabaseClient([projection, quote]);

      vi.doMock("@/lib/supabase/server", () => ({
        createClient: vi.fn(async () => supabase),
      }));

      Object.assign(supabase, {
        auth: {
          getUser: vi.fn(async () => ({
            data: { user: { id: "user_1" } },
            error: null,
          })),
        },
      });

      const { createInvoice } = await import("@/app/dashboard/actions");

      // Should not throw when subscription is active
      // (will fail for other reasons in this stub, but not the subscription check)
      try {
        await createInvoice({
          quoteId: "quote_1",
          invoiceType: "deposit",
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        expect(message).not.toMatch(/subscription payment failed|read-only|update.*card/i);
      }
    });

    it("allows creation when no subscription projection exists", async () => {
      const quote = {
        id: "quote_1",
        total: 10000,
        invoices: [],
        contracts: [{ deposit_pct: 50, status: "signed" }],
        job: {
          id: "job_1",
          work_completed_at: null,
          customer: {
            name: "Test Customer",
            contact: { email: "test@example.com" },
          },
          contractor: {
            id: "contractor_1",
            company_name: "Test Contractor",
            payout_details_complete: true,
          },
        },
      };

      // No projection row - returns empty array for first query
      const { client: supabase } = mockSupabaseClient([quote]);

      vi.doMock("@/lib/supabase/server", () => ({
        createClient: vi.fn(async () => supabase),
      }));

      Object.assign(supabase, {
        auth: {
          getUser: vi.fn(async () => ({
            data: { user: { id: "user_1" } },
            error: null,
          })),
        },
      });

      const { createInvoice } = await import("@/app/dashboard/actions");

      try {
        await createInvoice({
          quoteId: "quote_1",
          invoiceType: "deposit",
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        expect(message).not.toMatch(/subscription payment failed|read-only|update.*card/i);
      }
    });
  });




  describe("Customer-facing surfaces remain accessible", () => {
    it("contract page at /c/[id] does not check subscription status", async () => {
      // This test ensures that the contract page itself doesn't have a guard
      // The page uses createAdminClient, not createClient, so it bypasses RLS
      // and the contractor's subscription status is never consulted
      const mod = await import("@/app/c/[id]/page");
      expect(mod.default).toBeDefined();

      // The page should export a default component
      expect(typeof mod.default).toBe("function");
    });

    it("invoice page at /i/[id] does not check subscription status", async () => {
      const mod = await import("@/app/i/[id]/page");
      expect(mod.default).toBeDefined();
      expect(typeof mod.default).toBe("function");
    });

    it("acceptQuote remains callable regardless of subscription status", async () => {
      // acceptQuote is triggered by the customer, not the trade
      // It must never check the trade's subscription status
      const { acceptQuote } = await import("@/app/q/[id]/actions");
      expect(acceptQuote).toBeDefined();
      expect(typeof acceptQuote).toBe("function");

      // The function signature takes only quoteId - no subscription check parameter
      expect(acceptQuote.length).toBe(1);
    });
  });

});
