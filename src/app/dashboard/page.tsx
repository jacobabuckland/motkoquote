import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { HeroBlock } from "@/components/ui/hero-block";
import { DashboardHero } from "@/components/ui/dashboard-hero";
import { Monogram } from "@/components/ui/monogram";
import { isDateOverdue } from "@/lib/overdue";
import { type InvoiceState } from "@/lib/job-stages";
import { currentContract, type Embedded } from "@/lib/postgrest-embed";
import { isEmptyDraft, totalUninvoicedBalance } from "@/lib/uninvoiced-balance";
import type { BusinessProfile } from "@/lib/schemas/contract";
import { requireContractor } from "@/lib/require-contractor";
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
