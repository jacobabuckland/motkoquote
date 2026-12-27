#!/usr/bin/env tsx

/**
 * Cancels the £9.99 subscriptions created before the subscription was removed.
 *
 * RUN THIS ONLY AFTER the release that removes the subscription is live. The old
 * code treated a cancelled subscription as a lock-out, so cancelling first would
 * stop those trades creating work.
 *
 * DRY RUN BY DEFAULT. Lists every subscription with its contractor, status and
 * the total it has ever taken. With --execute it:
 *   - cancels each one immediately, with no final invoice and no proration;
 *   - detaches the saved cards;
 *   - is safe to run twice (an already-cancelled subscription is skipped).
 *
 * If ANY subscription has ever taken a payment it changes nothing, in either
 * mode, and says which. That is a refund decision for a person.
 *
 * RUNNABLE: npx tsx scripts/cancel-subscriptions.ts
 *
 * Usage:
 *   npx tsx scripts/cancel-subscriptions.ts            # list only
 *   npx tsx scripts/cancel-subscriptions.ts --execute  # cancel
 *
 * Requires SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY
 * and STRIPE_SECRET_KEY. Applied by a human, like every production mutation.
 */

import { createClient } from "@supabase/supabase-js";
import { config } from "dotenv";
import { resolve } from "node:path";
import Stripe from "stripe";
import {
  windDownSubscriptions,
  type WindDownStripe,
} from "../src/lib/subscription-wind-down";

config({ path: resolve(process.cwd(), ".env.local") });

const need = (name: string, ...alternatives: string[]): string => {
  for (const key of [name, ...alternatives]) {
    const value = process.env[key];
    if (value) return value;
  }
  console.error(`Missing ${name}.`);
  process.exit(2);
};

const pounds = (pennies: number): string => `£${(pennies / 100).toFixed(2)}`;

const main = async () => {
  const execute = process.argv.includes("--execute");
  const admin = createClient(
    need("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"),
    need("SUPABASE_SERVICE_ROLE_KEY"),
  );
  const stripe = new Stripe(need("STRIPE_SECRET_KEY"), {
    apiVersion: "2026-07-29.dahlia",
  }) as unknown as WindDownStripe;

  const report = await windDownSubscriptions(admin, stripe, { execute });

  console.log(`${report.lines.length} subscription(s):\n`);
  for (const line of report.lines) {
    console.log(
      `  ${line.company}  contractor=${line.contractorId}  ${line.subscriptionId}  ` +
        `status=${line.status}  ever paid=${pounds(line.totalPaidPennies)}`,
    );
  }

  if (report.hasTakenPayment.length > 0) {
    console.error(
      `\nSTOPPED: ${report.hasTakenPayment.length} subscription(s) have taken a payment. ` +
        `Nothing was changed. Decide on those by hand first:`,
    );
    for (const line of report.hasTakenPayment) {
      console.error(`  ${line.company}  ${line.subscriptionId}  ${pounds(line.totalPaidPennies)}`);
    }
    process.exit(1);
  }

  if (!report.executed) {
    console.log("\nDry run. Nothing changed. Re-run with --execute to cancel them.");
    return;
  }

  console.log(
    `\nCancelled ${report.cancelled.length}, already cancelled ${report.alreadyCancelled.length}, ` +
      `cards detached ${report.cardsDetached}.`,
  );
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
