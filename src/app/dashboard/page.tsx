import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { HeroBlock } from "@/components/ui/hero-block";
import { InlineLink } from "@/components/ui/inline-link";
import { DashboardHero } from "@/components/ui/dashboard-hero";
import { Monogram } from "@/components/ui/monogram";
import { isDateOverdue } from "@/lib/overdue";
import { type InvoiceState } from "@/lib/job-stages";
import { currentContract, type Embedded } from "@/lib/postgrest-embed";
import { isEmptyDraft, totalUninvoicedBalance } from "@/lib/uninvoiced-balance";
import type { BusinessProfile } from "@/lib/schemas/contract";
import { requireContractor } from "@/lib/require-contractor";
import {
  allowanceSpentUnbilled,
  hasPaymentMethodOnFile,
  isAccessRestricted,
  shouldShowAllowanceSpentPanel,
} from "@/lib/subscription";
import { AllowanceSpentPanel } from "./allowance-spent-panel";
import { headlineDrafts } from "@/lib/headline-drafts";
import { getRenderTime } from "@/lib/format";
import { createAnthropicClient } from "@/lib/pa/anthropic-client";
import { realActions } from "@/lib/pa/real-actions";
import { loadNeedsAttention, type AttentionItem } from "@/lib/pa/needs-attention";
import {
  loadLatestThreadId,
  loadThread,
  type ChatMessageView,
  type PaServiceContext,
} from "@/lib/pa/service";
import { ChatClient } from "../chat/chat-client";

// The headline filter takes its clock as an input; this is the one place it is read.
const wallClock = (): number => Date.now();

type AcceptedQuote = {
  id: string;
  total: number;
  deposit_pennies: number | null;
  accepted_at: string | null;
  status: string;
  invoices: (InvoiceState & { amount: number })[];
  contracts: Embedded<{
    id: string;
    status: string;
    sent_at: string | null;
    signed_at: string | null;
    deposit_pct: number | null;
  }>;
};

type OpenInvoice = {
  id: string;
  amount: number;
  status: string;
  due_date: string | null;
};

type DraftQuote = {
  id: string;
  total: number;
  created_at: string;
  job: { id: string; customer: { name: string } | null; sow_json: unknown } | null;
};

// Home: the assistant. The green block is the money, the Needs you panel is
// what is waiting, and the conversation sits beneath. The money and the Needs
// you list load WITHOUT the model: if the assistant is down, this page still
// says what is owed and what needs doing.
export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ listen?: string }>;
}) {
  const { listen } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  const contractor = await requireContractor<{
    id: string;
    company_name: string;
    vat_registered: boolean;
    business_profile: BusinessProfile;
    free_jobs_remaining: number;
  }>(supabase, user.id, "id, company_name, vat_registered, business_profile, free_jobs_remaining");
  const freeJobsRemaining = Math.max(0, contractor.free_jobs_remaining ?? 0);

  // Restricted when a payment failed OR the subscription has ended. The second
  // was gated nowhere until 10 Sep, so a cancelled trade kept creating work.
  const { data: subscriptionProjection } = await supabase
    .from("subscription_projection")
    .select("subscription_status, stripe_customer_id")
    .eq("contractor_id", contractor.id)
    .maybeSingle();

  const subscriptionStatus = subscriptionProjection?.subscription_status ?? null;
  const stripeCustomerId = subscriptionProjection?.stripe_customer_id ?? null;
  const accountReadOnly = isAccessRestricted(subscriptionStatus);
  const subscriptionEnded = subscriptionStatus === "canceled";

  // The allowance is spent and there is no subscription yet paying for what
  // comes next — the moment the overlay exists for. A trade who has never
  // settled a job never sees it, and neither does one already billing.
  //
  // The status is NOT enough on its own. Adding a card leaves the subscription
  // `trialing` — the trial ends on the settlement path, not at card-add — so
  // gating on status alone kept asking for a card that was already on file. Hence
  // the Stripe read, which costs one call and only for a trade who has actually
  // run out; everyone with free jobs left short-circuits above it.
  let cardOnFile = false;
  if (allowanceSpentUnbilled({ freeJobsRemaining, subscriptionStatus }) && stripeCustomerId) {
    try {
      const { default: Stripe } = await import("stripe");
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "", {
        apiVersion: "2026-07-29.dahlia",
      });
      cardOnFile = await hasPaymentMethodOnFile(stripe, stripeCustomerId);
    } catch (err) {
      // The dashboard must still render if Stripe is briefly unreachable. Failing
      // closed shows the panel, which invites a harmless re-add rather than
      // silently dropping the one prompt that collects a card.
      console.error("Failed to read the payment method on file:", err);
    }
  }

  const allowanceSpent = shouldShowAllowanceSpentPanel({
    freeJobsRemaining,
    subscriptionStatus,
    cardOnFile,
  });


  // Money. The same reads, and the same arithmetic, the old dashboard did: only
  // what the hero and the first-run check need. Rows live on Jobs now.
  const PIPELINE_LIMIT = 100;
  const [
    { data: acceptedQuotesRaw },
    { count: sentContractCount },
    { count: resolvedContractCount },
    { count: sentQuoteCount },
    { data: openInvoicesRaw },
    { data: draftQuotesRaw },
  ] = await Promise.all([
    supabase
      .from("quotes")
      .select(
        "id, total, deposit_pennies, status, sent_at, viewed_at, accepted_at, declined_at, invoices(id, amount, status, invoice_type, due_date, created_at, paid_at), contracts(id, status, sent_at, signed_at, deposit_pct)",
      )
      .eq("status", "accepted")
      .order("accepted_at", { ascending: false })
      .limit(PIPELINE_LIMIT),
    supabase.from("contracts").select("id", { count: "exact", head: true }).eq("status", "sent"),
    supabase
      .from("contracts")
      .select("id", { count: "exact", head: true })
      .in("status", ["signed", "declined"]),
    supabase.from("quotes").select("id", { count: "exact", head: true }).eq("status", "sent"),
    supabase
      .from("invoices")
      .select("id, amount, status, due_date")
      .neq("status", "paid")
      .order("created_at", { ascending: false }),
    supabase
      .from("quotes")
      .select("id, total, created_at, job:jobs(id, customer:customers(name), sow_json)")
      .eq("status", "draft")
      .order("created_at", { ascending: false })
      .limit(PIPELINE_LIMIT),
  ]);

  const acceptedQuotes = (acceptedQuotesRaw ?? []) as unknown as AcceptedQuote[];
  const openInvoices = (openInvoicesRaw ?? []) as unknown as OpenInvoice[];
  const outstandingTotal = openInvoices.reduce((sum, invoice) => sum + invoice.amount, 0);

  // Agreed on a signed contract and not yet billed. Kept SEPARATE from
  // `outstandingTotal`: it is not a receivable, but the zero state must not
  // read "nothing outstanding" over money nobody has been asked for yet.
  const uninvoicedTotal = totalUninvoicedBalance(
    acceptedQuotes.map((quote) => ({
      total: quote.total,
      invoices: quote.invoices ?? [],
      contractSigned: currentContract(quote.contracts)?.status === "signed",
    })),
  );

  const draftQuotes = ((draftQuotesRaw ?? []) as unknown as DraftQuote[]).filter(
    (draft) => !isEmptyDraft(draft),
  );
  // Priced, recent drafts only: a £0 draft is not money the contractor is
  // sitting on, and neither is one nobody has touched in a month.
  const pricedDrafts = headlineDrafts(draftQuotes, wallClock());
  const draftsTotal = pricedDrafts.reduce((sum, d) => sum + d.total, 0);

  const isFirstRun =
    (sentQuoteCount ?? 0) === 0 &&
    acceptedQuotes.length === 0 &&
    (sentContractCount ?? 0) === 0 &&
    (resolvedContractCount ?? 0) === 0 &&
    openInvoices.length === 0 &&
    draftQuotes.length === 0;

  // What needs the trade, and the conversation. Both are allowed to fail on
  // their own: Home must work when the assistant does not.
  const renderTime = getRenderTime();
  let attention: AttentionItem[] = [];
  try {
    attention = await loadNeedsAttention(supabase, contractor, renderTime);
  } catch (error) {
    console.error("Home: needs-you could not be loaded:", error);
  }

  let threadId: string | null = null;
  let messages: ChatMessageView[] = [];
  let assistantUnavailable = false;
  try {
    const ctx: PaServiceContext = {
      db: supabase,
      contractor,
      llm: createAnthropicClient(),
      actions: realActions,
      now: () => new Date(),
    };
    threadId = await loadLatestThreadId(supabase, contractor.id);
    messages = threadId ? await loadThread(ctx, threadId) : [];
  } catch (error) {
    console.error("Home: the conversation could not be loaded:", error);
    assistantUnavailable = true;
  }

  return (
    <div className="flex flex-1 flex-col">
      <HeroBlock>
        <div className="mb-6 flex items-center justify-between gap-4">
          <Link href="/settings" aria-label="Settings" className="flex min-h-12 min-w-0 items-center gap-3">
            <Monogram companyName={contractor.company_name} brandColor="#ffffff" size={40} />
            <span className="display truncate text-lg">{contractor.company_name}</span>
          </Link>
        </div>
        {!isFirstRun && (
          <Link href="/money" className="block rounded-lg">
            <DashboardHero
              outstandingTotal={outstandingTotal}
              uninvoicedTotal={uninvoicedTotal}
              draftsTotal={draftsTotal}
              draftsCount={pricedDrafts.length}
              invoiceCount={openInvoices.length}
            />
          </Link>
        )}
        {isFirstRun && (
          <p className="display text-3xl">Welcome to motko</p>
        )}
        {freeJobsRemaining > 0 && (
          <Link
            href="/settings"
            className="mt-4 inline-flex min-h-12 w-fit items-center gap-1 text-base font-semibold text-white underline underline-offset-4"
          >
            {freeJobsRemaining} free job{freeJobsRemaining === 1 ? "" : "s"} left
            <ChevronRight aria-hidden className="h-4 w-4" />
          </Link>
        )}
      </HeroBlock>

      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-5">
        {/* Read-only: a failed payment, or a subscription that has ended. */}
        {accountReadOnly && (
          <div className="mt-6 rounded-xl bg-hivis-soft p-4 text-base text-ink">
            {subscriptionEnded ? (
              <>
                Your subscription has ended. You can still view and download
                everything you have already sent, but cannot create new quotes,
                contracts, or invoices.{" "}
                <InlineLink href="/settings#subscription" inProse>
                  Restart your subscription in Settings
                </InlineLink>{" "}
                to pick up where you left off.
              </>
            ) : (
              <>
                Your subscription payment failed. You can view existing work but cannot create new quotes,
                contracts, or invoices.{" "}
                <InlineLink href="/settings#billing" inProse>Update your card details in Settings</InlineLink>{" "}
                to restore full access.
              </>
            )}
          </div>
        )}

        {/* The allowance is spent. Three doors, and one of them is "carry on
            read-only": this never blocks the page. */}
        {allowanceSpent && (
          <div className="mt-6">
            <AllowanceSpentPanel />
          </div>
        )}

        <ChatClient
          initialThreadId={threadId}
          initialMessages={messages}
          attention={attention}
          nowMs={renderTime}
          firstRun={isFirstRun}
          assistantUnavailable={assistantUnavailable}
          autoListen={listen === "1"}
        />
      </main>
    </div>
  );
}
