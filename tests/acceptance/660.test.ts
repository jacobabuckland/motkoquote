import { describe, it, expect } from "vitest";
import type { PaidJobFacts } from "@/lib/paid-job-settlement";

describe("REF-3: Five activations credit one banked month", () => {

  describe("Banking credits — integration with settlement", () => {
    it("does not replace referral_unlock on fifth activation", async () => {
      const settlement = await import("@/lib/paid-job-settlement");

      const facts: PaidJobFacts = {
        jobId: "job_1",
        contractorId: "contractor_1",
        jobValuePennies: 50000,
        freeJobsRemaining: 5,
        isFirstPaidJob: true,
        pendingReferral: {
          referralId: "referral_1",
          referrerContractorId: "referrer_1",
        },
        activatedReferralCount: 5,
      };

      const plan = settlement.planPaidJobSettlement(facts);

      // The existing referral_unlock behavior must be preserved
      const unlockEntries = plan.ledger.filter((e) => e.reason === "referral_unlock");
      expect(unlockEntries.length).toBeGreaterThan(0);
    });
  });



  describe("Migration 75: referral_credits table", () => {
    it("exists at expected path", async () => {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");

      const migrationPath = path.join(
        process.cwd(),
        "supabase/migrations/00000000000075_referral_credits.sql"
      );

      await expect(fs.access(migrationPath)).resolves.not.toThrow();
    });

    it("creates referral_credits table with required columns", async () => {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");

      const migrationPath = path.join(
        process.cwd(),
        "supabase/migrations/00000000000075_referral_credits.sql"
      );

      const content = await fs.readFile(migrationPath, "utf-8");

      expect(content).toMatch(/create table.*referral_credits/i);
      expect(content).toMatch(/contractor_id.*uuid/i);
      expect(content).toMatch(/consumed.*boolean/i);
      expect(content).toMatch(/created_at/i);
    });

    it("enables RLS on referral_credits", async () => {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");

      const migrationPath = path.join(
        process.cwd(),
        "supabase/migrations/00000000000075_referral_credits.sql"
      );

      const content = await fs.readFile(migrationPath, "utf-8");

      expect(content).toMatch(/alter table.*referral_credits.*enable row level security/i);
    });

    it("creates contractor ownership policy", async () => {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");

      const migrationPath = path.join(
        process.cwd(),
        "supabase/migrations/00000000000075_referral_credits.sql"
      );

      const content = await fs.readFile(migrationPath, "utf-8");

      expect(content).toMatch(/create policy.*referral_credits/i);
      expect(content).toMatch(
        /contractor_id in [\s\S]*select id from contractors where owner_user_id = auth\.uid\(\)/i
      );
    });

    it("does not grant insert, update, or delete to anon or authenticated", async () => {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");

      const migrationPath = path.join(
        process.cwd(),
        "supabase/migrations/00000000000075_referral_credits.sql"
      );

      const content = await fs.readFile(migrationPath, "utf-8");

      // Should NOT have grants for insert/update/delete to anon/authenticated
      const dangerousGrants = [
        /grant[\s\S]*insert[\s\S]*referral_credits[\s\S]*to[\s\S]*(anon|authenticated)/i,
        /grant[\s\S]*update[\s\S]*referral_credits[\s\S]*to[\s\S]*(anon|authenticated)/i,
        /grant[\s\S]*delete[\s\S]*referral_credits[\s\S]*to[\s\S]*(anon|authenticated)/i,
      ];

      for (const pattern of dangerousGrants) {
        expect(content).not.toMatch(pattern);
      }
    });
  });
});
