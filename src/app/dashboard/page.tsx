import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { signOut } from "../actions";
import { CreateInvoiceForm } from "./create-invoice-form";
import { MarkCompleteButton } from "@/app/jobs/[id]/mark-complete-button";
import { CreateContractForm } from "./create-contract-form";
import { ArchiveQuoteButton } from "./archive-quote-button";
import { ResolvedContractRow } from "./resolved-contract-row";
import { AppHeader } from "@/components/ui/app-header";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { InlineLink } from "@/components/ui/inline-link";
import { PipelineRow } from "@/components/ui/pipeline-row";
import { type StatusLabel } from "@/components/ui/status-chip";
import { buttonClass } from "@/components/ui/button";
import { Money } from "@/components/ui/money";
import { formatRelative } from "@/lib/format";
import { isDateOverdue } from "@/lib/overdue";
import { type InvoiceState } from "@/lib/job-stages";
import { currentContract, embeddedOne, type Embedded } from "@/lib/postgrest-embed";
import {
  isEmptyDraft,
  totalUninvoicedBalance,
  unpaidInvoicesEmptyDescription,
} from "@/lib/uninvoiced-balance";
import { sectionForQuoteRow, type DashboardSection } from "@/lib/dashboard-sections";
import { draftQuoteName } from "@/lib/draft-quote-name";
import { contractPrefillFromJob, contractTimingFromJob } from "@/lib/contract-prefill";
import { MarkAsPaidButton } from "../jobs/[id]/mark-as-paid-button";
import type { BusinessProfile } from "@/lib/schemas/contract";
import {
  SETUP_LEGAL_SECTION_HREF,
  SETUP_LEGAL_SECTION_TITLE,
  businessProfileGapMessage,
  missingContractProfileFields,
} from "@/lib/business-profile-gaps";
import { DashboardHero } from "@/components/ui/dashboard-hero";
import { requireContractor } from "@/lib/require-contractor";
import { computeQuoteTotals } from "@/lib/quote-math";
import { canRaiseFinalInvoice } from "@/lib/invoice-amount";
import type { LineItem } from "@/lib/schemas/job";
import {
  allowanceSpentUnbilled,
  hasPaymentMethodOnFile,
  isAccessRestricted,
  shouldShowAllowanceSpentPanel,
} from "@/lib/subscription";
import { AllowanceSpentPanel } from "./allowance-spent-panel";
import { jobQuoteHref } from "@/lib/job-routes";
import { headlineDrafts } from "@/lib/headline-drafts";

// The headline filter takes its clock as an input; this is the one place it is read.
const wallClock = (): number => Date.now();

type AcceptedQuote = {
  id: string;
  total: number;
  // Migration 81. The deposit the customer accepted, and the winner over
  // contracts.deposit_pct — so the contract form states it rather than asking
  // a second time on a field that did not talk to this one.
  deposit_pennies: number | null;
  accepted_at: string | null;
  job: {
    id: string;
    // Null until the trade marks the work finished. A FINAL invoice is refused
    // until it is set (deriveInvoiceAmount), so the awaiting-invoice card reads
    // it to decide whether to offer invoicing or completion.
    work_completed_at: string | null;
    customer: { name: string; contact: { email?: string; phone?: string; address?: string } } | null;
    extracted_json: {
      scope_items?: string[];
      access_issues?: string;
      timeline?: string;
    } | null;
    // Selected so this form gets the same timing carry-over the job page's copy
    // of it gets. It used to receive no duration at all — only a hint — so the
    // dashboard route to a contract started blank where the job-page route did
    // not. Two constructions of one form is how that happens.
    sow_json: unknown;
  } | null;
  status: string;
  sent_at: string | null;
  viewed_at: string | null;
  declined_at: string | null;
  // `amount` alongside InvoiceState: the shared type is about job STAGE and
  // deliberately carries no figure, but the uninvoiced-balance derivation needs
  // one. Widened here rather than on InvoiceState, which a dozen unrelated
  // callers share.
  invoices: (InvoiceState & { amount: number })[];
  // to-one embed: PostgREST returns an OBJECT here, not an array. See
  // postgrest-embed.ts — `Embedded` is what stops `?.[0]` compiling.
  contracts: Embedded<{
    id: string;
    status: string;
    sent_at: string | null;
    signed_at: string | null;
    deposit_pct: number | null;
  }>;
};

type SentContract = {
  id: string;
  status: string;
  sent_at: string | null;
  quote: { total: number; job: { id: string; customer: { name: string } | null } | null } | null;
};

type ResolvedContract = {
  id: string;
  status: string;
  signed_at: string | null;
  declined_at: string | null;
  /** Generated: coalesce(signed_at, declined_at). What the list sorts and
   *  labels by, because a signature and a decline are the same kind of event
   *  here and only differ in which column holds the date. */
  status_changed_at: string | null;
  sent_at: string | null;
  quote: { job: { id: string; customer: { name: string } | null } | null } | null;
};

type SentQuote = {
  id: string;
  total: number;
  sent_at: string | null;
  viewed_at: string | null;
  job: { id: string; customer: { name: string } | null } | null;
};

type OpenInvoice = {
  id: string;
  amount: number;
  status: string;
  invoice_type: string;
  due_date: string | null;
  created_at: string;
  quote: {
    total: number;
    line_items_json: unknown;
    job: { id: string; customer: { name: string } | null } | null;
  } | null;
};

type DraftQuote = {
  id: string;
  total: number;
  created_at: string;
  job: { id: string; customer: { name: string } | null; sow_json: unknown } | null;
};

const invoiceTypeLabel: Record<string, string> = {
  deposit: "Deposit",
  final: "Final invoice",
};

const isOverdue = (invoice: OpenInvoice) =>
  invoice.status === "sent" && isDateOverdue(invoice.due_date, Date.now());

const invoiceStatus = (invoice: OpenInvoice): StatusLabel => {
  if (isOverdue(invoice)) return "Overdue";
  if (invoice.status === "sent") return "Awaiting payment";
  return "Draft";
};

export default async function DashboardPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  const contractor = await requireContractor<{
    id: string;
    company_name: string;
    business_profile: BusinessProfile;
    free_jobs_remaining: number;
  }>(supabase, user.id, "id, company_name, business_profile, free_jobs_remaining");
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

  // Fields a contract can't state without. The list, the wording and the link
  // all live in lib/business-profile-gaps.ts — see the note there on why the
  // old copy ("Your business details are missing: …") sent a trade looking for
  // a Setup section that does not exist.
  const missingProfileFields = missingContractProfileFields(contractor.business_profile);
  const profileGapMessage = businessProfileGapMessage(missingProfileFields);

  // The six pipeline reads are independent, so fire them concurrently rather
  // than awaiting each in series (L5). Every list query is also capped
  // (PIPELINE_LIMIT) so one busy trade can't pull an unbounded result set — the
  // one exception is open invoices, which feeds the outstanding-total aggregate
  // below and must stay complete (the new (status, due_date) index keeps it
  // cheap).
  const PIPELINE_LIMIT = 100;
  const [
    { data: acceptedQuotesRaw },
    { data: sentContractsRaw },
    { data: resolvedContractsRaw },
    { count: archivedContractCountRaw },
    { data: sentQuotesRaw },
    { data: openInvoicesRaw },
    { data: draftQuotesRaw },
  ] = await Promise.all([
    supabase
      .from("quotes")
      .select(
        // work_completed_at is load-bearing, not decoration. deriveInvoiceAmount
        // refuses a FINAL invoice until it is set, and this section renders a
        // form whose type defaults to "final" — so without it the dashboard
        // offered an action the server refuses every time. Production: 63 jobs,
        // none with the column set, against 10 final invoices raised before the
        // guard existed and none since.
        "id, total, deposit_pennies, status, sent_at, viewed_at, accepted_at, declined_at, job:jobs(id, work_completed_at, customer:customers(name, contact), extracted_json, sow_json), invoices(id, amount, status, invoice_type, due_date, created_at, paid_at), contracts(id, status, sent_at, signed_at, deposit_pct)",
      )
      .eq("status", "accepted")
      .order("accepted_at", { ascending: false })
      .limit(PIPELINE_LIMIT),
    supabase
      .from("contracts")
      .select("id, status, sent_at, quote:quotes(total, job:jobs(id, customer:customers(name)))")
      .eq("status", "sent")
      .order("sent_at", { ascending: false })
      .limit(PIPELINE_LIMIT),
    supabase
      .from("contracts")
      .select(
        "id, status, signed_at, declined_at, status_changed_at, sent_at, quote:quotes(job:jobs(id, customer:customers(name)))",
      )
      .in("status", ["signed", "declined"])
      // Archived rows are excluded HERE, not in the component. The limit below
      // counts rows the query returns, so filtering downstream would shrink the
      // visible list every time something was archived — ten fetched, three
      // hidden, seven shown — and get worse as the archive grew.
      .is("archived_at", null)
      .order("status_changed_at", { ascending: false, nullsFirst: false })
      .limit(10),
    // Count only — the rows themselves live behind the Archived link. `head`
    // means no rows cross the wire, just the count, so an archive of any size
    // costs the dashboard one number.
    supabase
      .from("contracts")
      .select("id", { count: "exact", head: true })
      .in("status", ["signed", "declined"])
      .not("archived_at", "is", null),
    supabase
      .from("quotes")
      .select("id, total, sent_at, viewed_at, job:jobs(id, customer:customers(name))")
      .eq("status", "sent")
      .order("sent_at", { ascending: false })
      .limit(PIPELINE_LIMIT),
    supabase
      .from("invoices")
      .select(
        "id, amount, status, invoice_type, due_date, created_at, quote:quotes(total, line_items_json, job:jobs(id, customer:customers(name)))",
      )
      .neq("status", "paid")
      .order("created_at", { ascending: false }),
    supabase
      .from("quotes")
      // sow_json, whole, as the broad quotes query above already does: a draft's
      // name may only exist there (see draft-quote-name.ts). A JSON-path select
      // would be lighter but is syntax this page has no precedent for, and a
      // PostgREST error here would empty the whole draft list.
      .select("id, total, created_at, job:jobs(id, customer:customers(name), sow_json)")
      .eq("status", "draft")
      .order("created_at", { ascending: false })
      .limit(PIPELINE_LIMIT),
  ]);

  const acceptedQuotes = (acceptedQuotesRaw ?? []) as unknown as AcceptedQuote[];

  // Section membership is derived (see dashboard-sections.ts), never
  // re-inferred here from row counts — that is what let one job appear in two
  // contradictory sections at once.
  // The mapping lives in dashboard-sections.ts, where it can be tested. It
  // used to live here, handed `dashboardSection` fewer arguments than
  // /jobs/[id] did, and filed a job paid in full under "awaiting invoice".
  const sectionOf = (quote: AcceptedQuote): DashboardSection =>
    sectionForQuoteRow({
      status: quote.status,
      sent_at: quote.sent_at,
      viewed_at: quote.viewed_at,
      accepted_at: quote.accepted_at,
      declined_at: quote.declined_at,
      total: quote.total,
      deposit_pennies: quote.deposit_pennies,
      contract: currentContract(quote.contracts),
      invoices: quote.invoices ?? [],
      work_completed_at: embeddedOne(quote.job)?.work_completed_at ?? null,
    });

  const sections = new Map<string, DashboardSection>(
    acceptedQuotes.map((quote) => [quote.id, sectionOf(quote)]),
  );
  const quotesNeedingInvoice = acceptedQuotes.filter(
    (q) => sections.get(q.id) === "awaiting_invoice",
  );
  const quotesNeedingContract = acceptedQuotes.filter(
    (q) => sections.get(q.id) === "awaiting_contract",
  );

  const sentContracts = (sentContractsRaw ?? []) as unknown as SentContract[];
  const resolvedContracts = (resolvedContractsRaw ?? []) as unknown as ResolvedContract[];
  const archivedContractCount = archivedContractCountRaw ?? 0;
  const sentQuotes = (sentQuotesRaw ?? []) as unknown as SentQuote[];

  const openInvoices = (openInvoicesRaw ?? []) as unknown as OpenInvoice[];
  const outstandingTotal = openInvoices.reduce((sum, invoice) => sum + invoice.amount, 0);

  // Agreed on a signed contract and not yet billed. Kept SEPARATE from
  // `outstandingTotal` — the ledger figure is what the contractor is waiting to
  // be paid, and a balance nobody has been asked for is not that. It exists so
  // the zero state stops reading "Nothing outstanding" over money the
  // contractor has not invoiced: a £1,440 job whose £360 deposit had settled
  // said all square while £1,080 sat uninvoiced and on no screen (13 Sep).
  const uninvoicedTotal = totalUninvoicedBalance(
    acceptedQuotes.map((quote) => ({
      total: quote.total,
      invoices: quote.invoices ?? [],
      contractSigned: currentContract(quote.contracts)?.status === "signed",
    })),
  );

  // A draft the contractor never entered anything into is not work waiting on
  // them — "Type the quote in instead" persists on click, so an abandoned tap
  // leaves a row. See isEmptyDraft for why this filters rather than deletes,
  // and why it is only the both-empty case.
  const draftQuotes = ((draftQuotesRaw ?? []) as unknown as DraftQuote[]).filter(
    (draft) => !isEmptyDraft(draft),
  );

  // Priced, recent drafts only: a £0 draft is not money the contractor is
  // sitting on, and neither is one nobody has touched in a month (Jacob, 15
  // Dec). Old drafts stay in the list below; they just stay out of the headline.
  const pricedDrafts = headlineDrafts(draftQuotes, wallClock());
  const draftsTotal = pricedDrafts.reduce((sum, d) => sum + d.total, 0);
  const oldestDraftJobId = pricedDrafts[0]?.job?.id;

  // "Your move" = everything the contractor has to act on next.
  const yourMoveCount =
    draftQuotes.length + quotesNeedingContract.length + quotesNeedingInvoice.length;

  const isFirstRun =
    sentQuotes.length === 0 &&
    acceptedQuotes.length === 0 &&
    sentContracts.length === 0 &&
    resolvedContracts.length === 0 &&
    openInvoices.length === 0 &&
    draftQuotes.length === 0;

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader companyName={contractor.company_name} onSignOut={signOut} />
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-7 px-5 py-6">
        {/* The ledger figure is the headline. "Your work" is the h1 for
            structure but is set as an text-xs font-semibold text-ink-2 — nothing on this screen is
            allowed to compete with the amount. */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col">
            <h1 className="text-xs font-semibold text-ink-2 mb-3">Your work</h1>
            {!isFirstRun && (
              <DashboardHero
                outstandingTotal={outstandingTotal}
                uninvoicedTotal={uninvoicedTotal}
                draftsTotal={draftsTotal}
                draftsCount={pricedDrafts.length}
                oldestDraftHref={oldestDraftJobId ? jobQuoteHref(oldestDraftJobId) : undefined}
              />
            )}
            {freeJobsRemaining > 0 && (
              <Link
                href="/settings"
                className="mt-3 inline-flex min-h-11 w-fit items-center gap-1 text-sm font-semibold text-green underline underline-offset-4"
              >
                {freeJobsRemaining} free job{freeJobsRemaining === 1 ? "" : "s"} left
              </Link>
            )}
          </div>
          <Link
            href="/jobs/new"
            className={buttonClass("primary", "shrink-0")}
          >
            New quote
          </Link>
        </div>

        {/* Read-only: a failed payment, or a subscription that has ended. */}
        {accountReadOnly && (
          <div className="rounded-card border border-line bg-hivis-soft p-3 text-sm text-ink">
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

        {/* Step 3: the allowance is spent. Three doors, and one of them is
            "carry on read-only" — this never blocks the page. */}
        {allowanceSpent && <AllowanceSpentPanel />}

        {isFirstRun ? (
          <Card className="flex flex-col items-start gap-3">
            <h2 className="display text-xl font-bold">Send your first quote</h2>
            <p className="max-w-prose text-sm text-ink-2">
              Talk through a job and Motko turns it into a priced quote you can
              send in minutes. Everything you send shows up here to track.
            </p>
            <Link href="/jobs/new" className={buttonClass("primary", "mt-1")}>
              New quote
            </Link>
          </Card>
        ) : (
          <>

            {/* YOUR MOVE — everything the contractor has to act on, first.
                This is the only section allowed to use amber. */}
            <section className="flex flex-col gap-3">
              <h2 className="display flex items-baseline gap-2 text-lg font-bold">
                Your move
                {yourMoveCount > 0 && (
                  <span className="text-sm font-bold text-ink">
                    {yourMoveCount}
                  </span>
                )}
              </h2>

              {yourMoveCount === 0 ? (
                <EmptyState
                  title="Nothing needs you right now"
                  description="When a customer accepts a quote or a job is ready to invoice, it'll show up here."
                />
              ) : (
                <>
                  {draftQuotes.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <h3 className="text-xs font-semibold text-ink-2">Draft quotes to finish</h3>
                      {draftQuotes.map((quote) => (
                        <PipelineRow
                          key={quote.id}
                          yourMove
                          customerName={
                            draftQuoteName(quote.job?.customer?.name, quote.job?.sow_json) ??
                            "Untitled quote"
                          }
                          href={quote.job?.id ? jobQuoteHref(quote.job.id) : undefined}
                          amount={quote.total > 0 ? quote.total : undefined}
                          status="Draft"
                          dateLabel={`started ${formatRelative(quote.created_at)}`}
                          action={<ArchiveQuoteButton quoteId={quote.id} />}
                        />
                      ))}
                    </div>
                  )}

                  {quotesNeedingContract.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <h3 className="text-xs font-semibold text-ink-2">Accepted quotes awaiting contract</h3>
                      {profileGapMessage && (
                        <div className=" rounded-card border border-line bg-hivis-soft p-3 text-sm text-ink">
                          {profileGapMessage}{" "}
                          {/* The link carries the SECTION, not the page. Setup
                              is six collapsed Disclosures and none of them is
                              called "business details", so "Add them in Setup"
                              was the end of the trail rather than the way to
                              the field. */}
                          <InlineLink href={SETUP_LEGAL_SECTION_HREF} inProse>
                            {SETUP_LEGAL_SECTION_TITLE} in Setup
                          </InlineLink>
                        </div>
                      )}
                      {quotesNeedingContract.map((quote) => (
                        <Card
                          key={quote.id}
                          className=" flex flex-col gap-3"
                        >
                          <div className="flex items-center justify-between gap-3">
                            {quote.job?.id ? (
                              <Link
                                href={`/jobs/${quote.job.id}`}
                                className="truncate text-sm font-semibold text-ink underline underline-offset-4 decoration-line"
                              >
                                {quote.job?.customer?.name ?? "Customer"}
                              </Link>
                            ) : (
                              <span className="truncate text-sm font-semibold">
                                {quote.job?.customer?.name ?? "Customer"}
                              </span>
                            )}
                            <Money amount={quote.total} />
                          </div>
                          <CreateContractForm
                            quoteId={quote.id}
                            jobId={quote.job?.id}
                            customerName={quote.job?.customer?.name}
                            customerEmail={quote.job?.customer?.contact?.email}
                            initialJobInput={contractPrefillFromJob(quote.job)}
                            quoteDepositPennies={quote.deposit_pennies}
                            quoteTotal={quote.total}
                            {...contractTimingFromJob(quote.job)}
                          />
                        </Card>
                      ))}
                    </div>
                  )}

                  {quotesNeedingInvoice.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <h3 className="text-xs font-semibold text-ink-2">Accepted quotes awaiting invoice</h3>
                      {quotesNeedingInvoice.map((quote) => (
                        <Card
                          key={quote.id}
                          className=" flex flex-col gap-3"
                        >
                          <div className="flex items-center justify-between gap-3">
                            {quote.job?.id ? (
                              <Link
                                href={`/jobs/${quote.job.id}`}
                                className="truncate text-sm font-semibold text-ink underline underline-offset-4 decoration-line"
                              >
                                {quote.job?.customer?.name ?? "Customer"}
                              </Link>
                            ) : (
                              <span className="truncate text-sm font-semibold">
                                {quote.job?.customer?.name ?? "Customer"}
                              </span>
                            )}
                            <Money amount={quote.total} />
                          </div>
                          {/* A FINAL invoice is refused until the work is marked
                              complete, and this form's type defaults to "final".
                              Offering it on a job that isn't finished put the
                              trade one tap from a refusal with no way to satisfy
                              it: the completion control lives on the job page,
                              and nothing on this card mentioned it or linked to
                              it. Production bore that out — 63 jobs, not one
                              with work_completed_at set, while the job page's
                              own copy of this section has sequenced it correctly
                              all along ("Mark the work complete, then invoice").

                              So this card now offers the same two steps in the
                              same order. The button is the job page's, not a
                              second implementation of it. */}
                          {quote.job && !canRaiseFinalInvoice({ workCompletedAt: quote.job.work_completed_at }) ? (
                            <div className="flex flex-col gap-2">
                              <p className="text-sm text-ink-2">
                                Mark the work complete to raise the final invoice. You can
                                raise a deposit invoice on the{" "}
                                <Link
                                  href={`/jobs/${quote.job.id}`}
                                  className="underline underline-offset-4 decoration-line"
                                >
                                  job page
                                </Link>{" "}
                                before then.
                              </p>
                              <MarkCompleteButton jobId={quote.job.id} isComplete={false} />
                            </div>
                          ) : (
                            <CreateInvoiceForm
                              quoteId={quote.id}
                              jobId={quote.job?.id}
                              quoteTotal={quote.total}
                              customerName={quote.job?.customer?.name}
                            />
                          )}
                        </Card>
                      ))}
                    </div>
                  )}
                </>
              )}
            </section>

            {/* WAITING ON CUSTOMERS — nothing here needs the contractor, so
                nothing here is amber. Quiet by design. */}
            <section className="flex flex-col gap-3">
              <h2 className="display text-lg font-bold">Waiting on customers</h2>

              <div className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold text-ink-2">Outstanding quotes</h3>
                {sentQuotes.length === 0 ? (
                  <EmptyState
                    title="Nothing waiting on a customer"
                    description="Quotes you've sent will sit here until they're viewed or accepted."
                  />
                ) : (
                  sentQuotes.map((quote) => (
                    <PipelineRow
                      key={quote.id}
                      customerName={quote.job?.customer?.name ?? "Customer"}
                      href={quote.job?.id ? `/jobs/${quote.job.id}` : undefined}
                      amount={quote.total}
                      status={quote.viewed_at ? "Viewed" : "Sent"}
                      dateLabel={
                        quote.sent_at ? `sent ${formatRelative(quote.sent_at)}` : undefined
                      }
                      action={<ArchiveQuoteButton quoteId={quote.id} />}
                    />
                  ))
                )}
              </div>

              <div className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold text-ink-2">Contracts awaiting signature</h3>
                {sentContracts.length === 0 ? (
                  <EmptyState
                    title="No contracts out for signature"
                    description="Once you send a contract, it'll wait here until it's signed."
                  />
                ) : (
                  sentContracts.map((contract) => (
                    <PipelineRow
                      key={contract.id}
                      customerName={contract.quote?.job?.customer?.name ?? "Customer"}
                      href={contract.quote?.job?.id ? `/jobs/${contract.quote.job.id}` : undefined}
                      amount={contract.quote?.total}
                      status="Awaiting signature"
                      dateLabel={
                        contract.sent_at ? `sent ${formatRelative(contract.sent_at)}` : undefined
                      }
                      action={
                        <InlineLink href={`/c/${contract.id}`}>View contract</InlineLink>
                      }
                    />
                  ))
                )}
              </div>

              <div className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold text-ink-2">Unpaid invoices</h3>
                {openInvoices.length === 0 ? (
                  // THE SAME FIX THE HERO GOT ON 13 SEP, which this section
                  // never received.
                  //
                  // "Every invoice you've sent has been paid" is literally
                  // true — every invoice that exists is settled — and it is
                  // still the wrong sentence, because it reads as "you are all
                  // square" while the panel directly above is telling the
                  // contractor to mark work complete and raise the final
                  // invoice on three jobs. Two sections of one screen
                  // disagreeing about whether there is anything left to do.
                  //
                  // `uninvoicedTotal` is agreed work on a SIGNED contract that
                  // no invoice has asked for yet. It is not a receivable and
                  // never joins the ledger figure — see uninvoiced-balance.ts —
                  // but it is exactly the reason the contractor is not
                  // finished, so it belongs in the sentence that claims they
                  // are.
                  <EmptyState
                    title="No outstanding invoices"
                    description={unpaidInvoicesEmptyDescription(uninvoicedTotal)}
                  />
                ) : (
                  openInvoices.map((invoice) => (
                    <PipelineRow
                      key={invoice.id}
                      // An overdue invoice needs chasing — that's the
                      // contractor's move, so it earns the amber keyline even
                      // though it sits in the "waiting" section.
                      yourMove={isOverdue(invoice)}
                      customerName={invoice.quote?.job?.customer?.name ?? "Customer"}
                      href={invoice.quote?.job?.id ? `/jobs/${invoice.quote.job.id}` : undefined}
                      descriptor={invoiceTypeLabel[invoice.invoice_type] ?? invoice.invoice_type}
                      amount={invoice.amount}
                      status={invoiceStatus(invoice)}
                      dateLabel={
                        invoice.due_date ? `due ${formatRelative(invoice.due_date)}` : undefined
                      }
                      action={
                        <div className="flex flex-col items-end gap-1">
                          <InlineLink href={`/i/${invoice.id}`} external>
                            Payment link
                          </InlineLink>
                          {invoice.status === "sent" && (
                            <MarkAsPaidButton
                              asLink
                              invoiceId={invoice.id}
                              jobId={invoice.quote?.job?.id}
                              customerName={
                                invoice.quote?.job?.customer?.name?.split(" ")[0] ?? "your customer"
                              }
                              freeJobsRemaining={freeJobsRemaining}
                              quoteTotal={invoice.quote?.total ?? invoice.amount}
                              netSubtotal={
                                computeQuoteTotals(
                                  (invoice.quote?.line_items_json as LineItem[] | null) ?? [],
                                  false,
                                ).subtotal
                              }
                            />
                          )}
                        </div>
                      }
                    />
                  ))
                )}
              </div>
            </section>

            {/* HISTORY — resolved contracts, neither move. The quietest thing
                on the screen: no card, no fill, just a ruled list. Terminal
                states carry the stamp. */}
            {/* `|| archivedContractCount > 0` so archiving the LAST visible
                contract does not take the way back to the archive with it. The
                section would otherwise vanish the moment it emptied, stranding
                everything the contractor had just tidied away with no route to
                it. */}
            {(resolvedContracts.length > 0 || archivedContractCount > 0) && (
              <section className="flex flex-col gap-2">
                <h2 className="text-xs font-semibold text-ink-2">Signed &amp; declined contracts</h2>
                {/* overflow-hidden so the revealed Archive track is clipped by
                    the card's rounded edge rather than escaping it. */}
                <div className="flex flex-col overflow-hidden rounded-card border border-line bg-canvas">
                  {resolvedContracts.map((contract) => (
                    <ResolvedContractRow
                      key={contract.id}
                      contractId={contract.id}
                      customerName={contract.quote?.job?.customer?.name ?? "Customer"}
                      status={contract.status}
                      statusDate={contract.status_changed_at}
                      jobId={contract.quote?.job?.id}
                    />
                  ))}
                </div>
                {/* Only once there is an archive to look at. An empty view
                    reached by a permanent link is a dead end that teaches the
                    contractor the link is not worth pressing. */}
                {archivedContractCount > 0 && (
                  <div className="flex justify-end">
                    <InlineLink href="/dashboard/archived-contracts">
                      Archived ({archivedContractCount})
                    </InlineLink>
                  </div>
                )}
              </section>
            )}

            {/* Completed and archived jobs have no home on the dashboard —
                they live in My work. Link straight to those filtered views. */}
            <nav className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-line pt-3 text-sm">
              <InlineLink href="/jobs">All jobs</InlineLink>
              <InlineLink href="/jobs?filter=completed">Completed</InlineLink>
              <InlineLink href="/jobs?filter=archived">Archived</InlineLink>
            </nav>
          </>
        )}
      </main>
    </div>
  );
}
