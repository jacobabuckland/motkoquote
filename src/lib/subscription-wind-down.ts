// Winds down the £9.99 subscriptions that were created before the subscription
// was removed. Nothing has ever been charged, and this exists to keep it so:
// if ANY subscription has taken a payment, it changes nothing and says so, because
// cancelling one of those is a refund decision for a person, not a script.
//
// Pure of I/O beyond the two clients it is handed, so the rules are tested with
// stubs. The command-line wrapper is scripts/cancel-subscriptions.ts.

import type { SupabaseClient } from "@supabase/supabase-js";

/** The slice of the Stripe client this uses, so a test can supply a stub. */
export type WindDownStripe = {
  invoices: {
    list: (params: {
      subscription: string;
      status: "paid";
      limit: number;
      starting_after?: string;
    }) => Promise<{ data: { id: string; amount_paid: number }[]; has_more: boolean }>;
  };
  subscriptions: {
    retrieve: (id: string) => Promise<{ status: string }>;
    cancel: (id: string, params: { invoice_now: boolean; prorate: boolean }) => Promise<unknown>;
  };
  paymentMethods: {
    list: (params: { customer: string; type: "card"; limit: number }) => Promise<{
      data: { id: string }[];
    }>;
    detach: (id: string) => Promise<unknown>;
  };
};

export type SubscriptionRow = {
  contractor_id: string;
  stripe_subscription_id: string;
  stripe_customer_id: string;
  subscription_status: string | null;
};

export type WindDownLine = {
  contractorId: string;
  company: string;
  subscriptionId: string;
  customerId: string;
  /** The status in our projection; Stripe's own is read again before cancelling. */
  status: string;
  totalPaidPennies: number;
};

export type WindDownReport = {
  lines: WindDownLine[];
  /** Subscriptions that have ever taken a payment. Non-empty means nothing was changed. */
  hasTakenPayment: WindDownLine[];
  executed: boolean;
  cancelled: string[];
  alreadyCancelled: string[];
  cardsDetached: number;
};

const totalEverPaid = async (stripe: WindDownStripe, subscriptionId: string): Promise<number> => {
  let total = 0;
  let startingAfter: string | undefined;
  for (;;) {
    const page = await stripe.invoices.list({
      subscription: subscriptionId,
      status: "paid",
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    for (const invoice of page.data) total += invoice.amount_paid;
    const last = page.data[page.data.length - 1];
    if (!page.has_more || !last) return total;
    startingAfter = last.id;
  }
};

export const windDownSubscriptions = async (
  admin: SupabaseClient,
  stripe: WindDownStripe,
  options: { execute: boolean },
): Promise<WindDownReport> => {
  const { data: rows, error } = await admin
    .from("subscription_projection")
    .select("contractor_id, stripe_subscription_id, stripe_customer_id, subscription_status");
  if (error) throw new Error(`Could not read subscription_projection: ${error.message}`);

  const { data: contractors } = await admin.from("contractors").select("id, company_name");
  const names = new Map<string, string>(
    ((contractors ?? []) as { id: string; company_name: string | null }[]).map((c) => [
      c.id,
      c.company_name ?? "(unnamed)",
    ]),
  );

  const lines: WindDownLine[] = [];
  for (const row of (rows ?? []) as SubscriptionRow[]) {
    lines.push({
      contractorId: row.contractor_id,
      company: names.get(row.contractor_id) ?? "(unknown)",
      subscriptionId: row.stripe_subscription_id,
      customerId: row.stripe_customer_id,
      status: row.subscription_status ?? "unknown",
      totalPaidPennies: await totalEverPaid(stripe, row.stripe_subscription_id),
    });
  }

  const hasTakenPayment = lines.filter((line) => line.totalPaidPennies > 0);
  const report: WindDownReport = {
    lines,
    hasTakenPayment,
    executed: false,
    cancelled: [],
    alreadyCancelled: [],
    cardsDetached: 0,
  };

  // A payment has been taken somewhere: change nothing, in either mode.
  if (hasTakenPayment.length > 0 || !options.execute) return report;

  for (const line of lines) {
    // Stripe's own state, not our projection's: the projection can lag.
    let live: string;
    try {
      live = (await stripe.subscriptions.retrieve(line.subscriptionId)).status;
    } catch {
      live = "missing";
    }

    if (live === "canceled" || live === "missing") {
      report.alreadyCancelled.push(line.subscriptionId);
    } else {
      // No final invoice and no proration: nothing has been charged, and
      // cancelling must not be the thing that starts charging.
      await stripe.subscriptions.cancel(line.subscriptionId, {
        invoice_now: false,
        prorate: false,
      });
      report.cancelled.push(line.subscriptionId);
    }

    // Saved cards were collected only for this subscription.
    const cards = await stripe.paymentMethods.list({
      customer: line.customerId,
      type: "card",
      limit: 100,
    });
    for (const card of cards.data) {
      await stripe.paymentMethods.detach(card.id);
      report.cardsDetached += 1;
    }
  }

  report.executed = true;
  return report;
};
