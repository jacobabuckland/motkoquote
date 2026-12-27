import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { jobQuoteHref } from "@/lib/job-routes";
import { buildSentBanner } from "./sent-banner";
import { PushPrompt } from "./push-prompt";
import { InconsistencyTracker } from "./inconsistency-tracker";
import { IncompleteCaptureCard } from "./incomplete-capture-card";
import { CreateContractForm } from "@/app/dashboard/create-contract-form";
import { CreateInvoiceForm } from "@/app/dashboard/create-invoice-form";
import { previewInvoiceAmount } from "@/lib/invoice-amount";
import { SendReminderButton } from "./send-reminder-button";
import { planManualReminder } from "@/lib/manual-reminder";
import {
  contractPrefillFromJob,
  contractTimingFromJob,
  contractToInheritFrom,
  withPreviousContractInput,
} from "@/lib/contract-prefill";
import {
  deriveJobTitle,
  synthesizeTimeline,
  sowStateSchema,
} from "@/lib/schemas/sow";
import { isEditableQuoteStatus } from "@/lib/quote-send-guards";
import { currentContract, embeddedMany, type Embedded } from "@/lib/postgrest-embed";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { InlineLink } from "@/components/ui/inline-link";
import { StatusChip } from "@/components/ui/status-chip";
import { JobTimeline } from "@/components/ui/job-timeline";
import { buildJobTimeline } from "@/lib/job-timeline";
import { buildStatusPanel } from "@/lib/job-status-panel";
import { ActivityTimeline } from "@/components/ui/activity-timeline";
import { ShareLinkButton } from "@/components/ui/share-link-button";
import { BlockedAction } from "@/components/ui/blocked-action";
import {
  formatGBP,
  formatMaterialsSentence,
  formatScopeLine,
  getRenderTime,
} from "@/lib/format";
import { computeQuoteTotals, lineItemTotal, displayedUnitRate } from "@/lib/quote-math";
import { quoteTotalsForDisplay } from "@/lib/vat-record";
import { paymentTermDays } from "@/lib/payment-term-days";
import { labourCrewSize } from "@/lib/quote-math";
import type { LineItem } from "@/lib/schemas/job";
import {
  deriveJobState,
  buildTimeline,
  type QuoteState,
  type ContractState,
  type InvoiceState,
} from "@/lib/job-stages";
import { throwIfQueryFailed } from "@/lib/query-error";
import { MarkAsPaidButton } from "./mark-as-paid-button";
import { MarkCompleteButton } from "./mark-complete-button";
import RefundButton from "./refund-button";
import { projectedFeeLine } from "@/lib/fee-copy";
import { getJobCosts } from "./cost-actions";
import { getJobPnL } from "./pnl-actions";
import { CostsSection } from "./costs-section";
import { ArchiveJobButton } from "./archive-job-button";
import { RestoreJobButton } from "@/app/jobs/archived/restore-job-button";
import { PaymentStagesSection } from "./payment-stages-section";
import { InvoicesSection } from "./invoices-section";
import type { PaymentStage } from "@/lib/payment-stages";
import { WithdrawContractButton } from "./withdraw-contract-button";
import { JobActionBar } from "@/components/ui/job-action-bar";
import { jobBarPrimaryLabel, smsHref, telHref } from "@/lib/job-action-bar";
import { Money } from "@/components/ui/money";

const jobStatusLabel: Record<string, string> = {
  sow_in_progress: "Gathering details",
  extracted: "Working out your quote",
  drafted: "Quote ready",
};

const jobStatusTone: Record<string, "neutral" | "warning" | "success"> = {
  sow_in_progress: "warning",
  extracted: "warning",
  drafted: "success",
};

type QuoteRow = {
  id: string;
  line_items_json: unknown;
  contractor_flags_json: string[] | null;
  // VAT-inclusive, and always present.
  total: number;
  // Migration 80's split of it. Null on a quote written before that, which is
  // what quoteTotalsForDisplay treats as "not recorded" rather than as zero.
  subtotal: number | null;
  vat_amount: number | null;
  // Migration 81. Null where no deposit was agreed; 0 where one was agreed at
  // nothing, which is an answer and stops signature falling through to
  // contracts.deposit_pct.
  deposit_pennies: number | null;
  sent_total: number | null;
  status: string;
  sent_at: string | null;
  viewed_at: string | null;
  accepted_at: string | null;
  declined_at: string | null;
  created_at: string;
  // One row per acceptance (migration 85). Always a to-MANY embed — there is no
  // unique constraint on `quote_id`, deliberately, because the whole point is
  // that a quote can be accepted more than once.
  quote_acceptances: Embedded<{
    accepted_at: string;
    accepted_total: number | null;
  }>;
  // to-one embed: PostgREST returns an OBJECT here, not an array. See
  // postgrest-embed.ts — `Embedded` is what stops `?.[0]` compiling.
  contracts: Embedded<{
    id: string;
    status: string;
    sent_at: string | null;
    signed_at: string | null;
    declined_at: string | null;
    withdrawn_at: string | null;
    // The contract form's own submitted shape, kept so a re-issue can inherit
    // the words the contractor typed (pass-13 SERIOUS 4). `unknown` rather than
    // the schema's type: this crosses an `as unknown as` cast out of the
    // Supabase client like every other embed here, so a precise annotation
    // would be asserted rather than checked.
    job_input_json: unknown;
    deposit_pct: number | null;
  }>;
  invoices: {
    id: string;
    amount: number;
    status: string;
    invoice_type: string;
    due_date: string | null;
    created_at: string;
    paid_at: string | null;
    chase_events: { channel: string; sent_at: string; template_used: string | null }[];
  }[];
};

export default async function JobPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    sent?: string;
    channels?: string;
    delivered?: string;
    payout?: string;
    already?: string;
  }>;
}) {
  const { id } = await params;
  const { sent, channels, delivered, payout, already } = await searchParams;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) notFound();

  const { data: job, error: jobError } = await supabase
    .from("jobs")
    .select(
      "id, created_at, transcript, extracted_json, sow_json, status, fee_amount_pennies, fee_status, fee_waived_reason, work_completed_at, settlement_state, payment_provider_ref, archived_at, customer:customers(name, contact), contractor:contractors(vat_registered, free_jobs_remaining, business_profile)",
    )
    .eq("id", id)
    .maybeSingle();

  // A rejected query is not a missing job. Without this, a select naming a
  // column production does not have 404s a job that exists.
  await throwIfQueryFailed(jobError, "Loading the job");

  if (!job) notFound();

  const { data: quoteRaw, error: quoteError } = await supabase
    .from("quotes")
    .select(
      "id, line_items_json, contractor_flags_json, total, subtotal, vat_amount, deposit_pennies, sent_total, status, sent_at, viewed_at, accepted_at, accepted_first_at, accepted_total, reissued_at, declined_at, created_at, quote_acceptances(accepted_at, accepted_total), contracts(id, status, sent_at, signed_at, declined_at, withdrawn_at, deposit_pct, job_input_json), invoices(id, amount, status, invoice_type, due_date, created_at, paid_at, chase_events(channel, sent_at, template_used))",
    )
    .eq("job_id", id)
    .maybeSingle();

  // This is the one that took production down. `sent_total` was added by a
  // migration that had never been applied, so PostgREST rejected the select,
  // `quoteRaw` came back null, and the page rendered "Your quote is on its way
  // — refresh in a moment" beside a "Quote ready" badge. Nothing said a query
  // had failed. No error and no row is still a real answer — a job whose quote
  // has not been drafted yet — and keeps the placeholder below.
  await throwIfQueryFailed(quoteError, "Loading the quote for this job");

  const quote = (quoteRaw as unknown as QuoteRow | null) ?? null;

  // Fetch payment stages for this job
  const { data: paymentStagesRaw, error: stagesError } = await supabase
    .from("payment_stages")
    .select("id, job_id, stage_number, amount_pennies, invoice_id, settled_at, payment_provider_ref, settlement_state, total_refunded_pennies, created_at, updated_at")
    .eq("job_id", id);

  await throwIfQueryFailed(stagesError, "Loading payment stages for this job");

  // Sort in memory to avoid breaking tests with mocked clients that don't support .order()
  const paymentStages = paymentStagesRaw?.sort((a, b) => a.stage_number - b.stage_number) ?? null;

  const contractor = job.contractor as unknown as {
    vat_registered: boolean;
    free_jobs_remaining: number | null;
    business_profile: {
      default_warranty_period?: string | null;
      default_payment_terms?: string | null;
    } | null;
  } | null;

  // Fetch costs and P&L data
  const costsResult = await getJobCosts(id);
  const costs = costsResult.ok ? costsResult.data : [];
  const pnlData = await getJobPnL(id);

  // Get unique counterparty names for type-ahead
  const existingCounterparties = Array.from(
    new Set(costs.map((c) => c.counterpartyName).filter((n): n is string => n !== null))
  );
  const freeJobsRemaining = Math.max(0, contractor?.free_jobs_remaining ?? 0);
  // The trade's own terms, for the invoice form's due-date default. Undefined
  // where they have set none, or typed prose paymentTermDays refuses to read a
  // number out of — both keep the 14-day fallback.
  const invoiceTermDays =
    paymentTermDays(contractor?.business_profile?.default_payment_terms) ?? undefined;

  const customer = job.customer as unknown as {
    name: string;
    // `address` is the site address as confirmed at send time — the quote
    // editor's "Site address" input writes it here. It was missing from this
    // type, so the contract prefill below could not see it.
    contact: { email?: string; phone?: string; address?: string } | null;
  } | null;
  const extraction = job.extracted_json as {
    job_type?: string;
    scope_items?: string[];
    access_issues?: string;
    timeline?: string;
    notes?: string;
  } | null;
  // Parse (not just cast) sow_json: older jobs were written under an earlier
  // SoW shape (e.g. a flat `assumptions: string[]` instead of today's
  // `assumptions_and_unknowns`). Parsing through the schema lets missing
  // fields fall back to their defaults instead of throwing at render time.
  const sowParsed = job.sow_json ? sowStateSchema.safeParse(job.sow_json) : null;
  const sow = sowParsed?.success ? sowParsed.data : null;

  // `??` let a captured-but-empty job_type through, so the job page's h1
  // could render blank; deriveJobTitle falls back through the captured work
  // items before it settles for "Job".
  const descriptor = deriveJobTitle(sow, extraction?.job_type);
  const customerName = customer?.name ?? sow?.customer_name ?? "your customer";
  const customerEmail = customer?.contact?.email ?? sow?.customer_email ?? undefined;
  const firstName = customerName.split(" ")[0] || "your customer";

  // Prefill the contract form from the structured SoW (falling back to the
  // legacy extraction for older jobs), so a SoW-captured job carries its
  // materials/duration/access straight into the contract instead of arriving
  // blank. Every field stays editable in the form — this is a starting point,
  // not a lock. Warranty seeds from the contractor's standard workmanship
  // guarantee (business_profile.default_warranty_period); build-variables
  // applies the same default as a fallback, so surfacing it here just makes it
  // visible and editable.
  const contractorMaterials = sow?.materials_supply?.contractor_supplied ?? [];
  const customerMaterials = sow?.materials_supply?.customer_supplied ?? [];
  const materialsBy =
    contractorMaterials.length && !customerMaterials.length
      ? "Contractor"
      : customerMaterials.length && !contractorMaterials.length
        ? "Customer"
        : contractorMaterials.length && customerMaterials.length
          ? "Split"
          : "";
  const materialsNotes = [
    contractorMaterials.length ? `Contractor supplies: ${contractorMaterials.join(", ")}.` : null,
    customerMaterials.length ? `Customer supplies: ${customerMaterials.join(", ")}.` : null,
  ]
    .filter((line): line is string => Boolean(line))
    .join(" ");
  // Seed the structured duration ONLY from a real working-day count; a prose
  // timeline (e.g. "To be confirmed before work begins.") must never become the
  // input value — that was the leak. When only prose was captured, surface it as
  // a hint under the field so the contractor fills a number in from the call.
  // Duration, start date and their two fallback hints, from the same helper the
  // dashboard's copy of this form uses. Derived there rather than here because
  // this page passed a structured duration and the dashboard passed none — the
  // same form, reached two ways, starting with different amounts of what the
  // contractor had already said.
  const contractTiming = contractTimingFromJob({
    sow_json: job.sow_json,
    extracted_json: extraction,
  });
  // Built ON TOP of the shared helper rather than beside it. This is the only
  // route to "Send a contract to sign", and it used to construct its own
  // prefill from scratch — one that passed neither the client address nor the
  // phone, while the dashboard's copy of the identical form went through
  // contractPrefillFromJob and passed both. So the surface that matters was
  // the poorer of the two, and a contractor reaching a contract the normal way
  // retyped an address the app was already holding. Two constructions of one
  // thing is how that happens; there is now one, with SOW-derived overrides
  // layered on where the SOW knows better than the legacy extraction.
  const contractPrefill = withPreviousContractInput(
    {
      ...contractPrefillFromJob({ customer, extracted_json: extraction, sow }),
      access_arrangements: sow?.access_issues ?? extraction?.access_issues ?? "",
      materials_by: materialsBy,
      materials_notes: materialsNotes,
      warranty_period: contractor?.business_profile?.default_warranty_period ?? "",
    },
    // Pass-13 SERIOUS 4. A re-issue used to come back with the scope of works
    // blank, because everything here is derived from the JOB and none of it
    // from the contract being replaced. The words the contractor typed are on
    // that contract, and losing them turns a thirty-second correction into
    // retyping the scope of a large job.
    //
    // The most recently SENT contract, whatever its status — a re-issue is
    // drafted precisely because the last one was withdrawn or declined, so the
    // dead one is the one worth inheriting from.
    contractToInheritFrom(embeddedMany(quote?.contracts))?.job_input_json as
      | Record<string, unknown>
      | null
      | undefined,
  );

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";
  const quoteUrl = quote ? `${appUrl}/q/${quote.id}` : null;
  // Timeline crew size comes from the priced labour line when a quote exists,
  // so it can't understate the crew (the Fenland "1-person team" bug).
  const quoteLineItems = (quote?.line_items_json as LineItem[] | null) ?? [];
  // The fee ladder rates the NET job value, so the mark-as-paid sheet is told
  // the subtotal, not quote.total, which is VAT-inclusive. computeQuoteTotals
  // derives the subtotal from the line items alone, so the VAT flag is
  // irrelevant here and false is passed deliberately.
  const quoteNetSubtotal = computeQuoteTotals(quoteLineItems, false).subtotal;
  // What this quote's three figures ACTUALLY are — recorded where migration 80
  // has them, computed only where it doesn't. The trade's copy and the
  // customer's copy at /q/[id] now derive from the same function, which is the
  // only way they can be relied on to agree.
  const quoteDisplayTotals = quoteTotalsForDisplay(
    {
      total: quote?.total ?? 0,
      subtotal: (quote?.subtotal as number | null) ?? null,
      vat_amount: (quote?.vat_amount as number | null) ?? null,
    },
    quoteLineItems,
    contractor?.vat_registered ?? false,
  );
  // The quote card now renders in every state, so the pill has to name all
  // four rather than the two the read-only view used to see. Unknown statuses
  // fall back to the raw value rather than to "Declined", which is the wrong
  // thing to tell a contractor about a quote that is merely unrecognised.
  const quoteStatusLabel =
    quote == null
      ? ""
      : quote.status === "draft"
        ? "Draft"
        : quote.status === "sent"
          ? "Sent"
          : quote.status === "accepted"
            ? "Accepted"
            : quote.status === "declined"
              ? "Declined"
              : quote.status;
  const timelineCrewSize = labourCrewSize(quoteLineItems);

  // Derive the whole pipeline from existing rows — no new state storage.
  const quoteState: QuoteState = quote
    ? {
        status: quote.status,
        sent_at: quote.sent_at,
        viewed_at: quote.viewed_at,
        accepted_at: quote.accepted_at,
        declined_at: quote.declined_at,
        // Needed for the 100%-deposit rule: without these, deriveJobState
        // falls back to contracts.deposit_pct, which is null on every deposit
        // agreed on the quote — and a job paid in full up front then never
        // reaches Paid.
        total: quote.total,
        deposit_pennies: quote.deposit_pennies,
        // The acceptance the Activity panel reads. Without it the timeline
        // falls back to accepted_at, which a re-issue clears.
        accepted_first_at: (quote as { accepted_first_at?: string | null }).accepted_first_at ?? null,
        // WHAT was accepted, and WHEN it was last re-issued (migration 84).
        // Both are read from the row rather than derived: `total` is the
        // CURRENT figure, and after a re-issue that is not the accepted one.
        accepted_total: (quote as { accepted_total?: number | null }).accepted_total ?? null,
        reissued_at: (quote as { reissued_at?: string | null }).reissued_at ?? null,
      }
    : null;
  const contractRow = currentContract(quote?.contracts);
  const contractState: ContractState = contractRow ?? null;
  // Every contract this quote has had, for the Activity panel. `contractState`
  // stays the CURRENT one and still decides the pipeline; the log is the one
  // surface that must show all of them, because a replacement erasing its
  // predecessor's send and withdrawal is what pass-14 SERIOUS 2 found.
  const allContracts: ContractState[] = embeddedMany(quote?.contracts);
  // Every acceptance (migration 85). A to-MANY embed, so it is already an
  // array; `embeddedMany` is here for the null case and for symmetry with the
  // line above.
  const acceptances = embeddedMany(quote?.quote_acceptances);
  const invoices: InvoiceState[] = quote?.invoices ?? [];

  // Captured once per request. This is a server component, so the value is
  // stable for the render; hoisting it also satisfies react-hooks/purity.
  const renderedAt = getRenderTime();
  const workCompletedAt = (job.work_completed_at as string | null) ?? null;
  const archivedAt = (job.archived_at as string | null) ?? null;
  const paymentStageStates = (paymentStages ?? []).map((s) => ({
    stage_number: s.stage_number,
    settled_at: s.settled_at,
  }));
  const jobState = quote ? deriveJobState(quoteState, contractState, invoices, renderedAt, workCompletedAt, paymentStageStates, archivedAt) : null;
  const timeline = quote
    ? buildTimeline(
        quoteState,
        contractState,
        invoices,
        workCompletedAt,
        allContracts,
        acceptances,
      )
    : [];
  const contractUrl = jobState?.contract ? `${appUrl}/c/${jobState.contract.id}` : null;
  const paymentUrl = jobState?.activeInvoice ? `${appUrl}/i/${jobState.activeInvoice.id}` : null;
  const daysOutstanding = jobState?.activeInvoice
    ? Math.max(
        0,
        Math.floor(
          (renderedAt - new Date(jobState.activeInvoice.created_at).getTime()) / 86_400_000,
        ),
      )
    : 0;

  // Celebratory confirmation after a send routes back here with ?sent=… —
  // states what went out, to whom, over which channels, what happens next,
  // and an explicit release so the contractor knows nothing more is needed.
  const sentChannelLabels: Record<string, string> = { email: "email", sms: "text" };
  const sentChannels = (channels ?? "")
    .split(",")
    .map((c) => sentChannelLabels[c])
    .filter((c): c is string => Boolean(c));
  const channelSuffix = sentChannels.length ? ` (${sentChannels.join(" · ")})` : "";

  // The five rows a contractor reads, collapsed from the six the machine
  // derives — see lib/job-timeline.ts for why the machine keeps its six.
  const timelineRows = jobState
    ? buildJobTimeline({
        stages: jobState.stages,
        move: jobState.move,
        customerFirstName: firstName,
        capturedAt: job.created_at,
        overdue: jobState.situation === "invoice_overdue",
      })
    : [];

  // Tone → surface. Kept beside the panel rather than inside the shared
  // component because these are page-level tints, and the inks are the darker
  // siblings: --amber on --amber-tint is 4.18:1 and fails AA for body text.
  const statusPanelClasses = {
    amber: "bg-hivis-soft text-ink",
    neutral: "bg-surface text-ink",
    green: "bg-paid-soft text-green",
    red: "bg-red-soft text-red",
  } as const;

  const sentBanner = buildSentBanner({
    sent,
    delivered,
    payout,
    already,
    firstName,
    channelSuffix,
    quoteUrl,
    contractUrl,
    paymentUrl,
    // The job's own verdict, so a recorded deposit cannot announce a closure.
    jobClosed: jobState?.situation === "paid",
  });

  const statusPanel = jobState
    ? buildStatusPanel({
        situation: jobState.situation,
        move: jobState.move,
        firstName,
        sentTitle: sentBanner?.title,
        sentBody: sentBanner?.body,
      })
    : null;


  // The projected fee line for quotes sent / invoices unpaid — what the
  // contractor will be charged when this job is paid. Forward-looking, so it
  // appears before payment is attempted, not after.
  const projectedFeeText = quote
    ? projectedFeeLine({
        freeJobsRemaining,
        netSubtotalPounds: quoteNetSubtotal,
      })
    : null;

  let nextStepBody: ReactNode = null;

  if (jobState && quote) {
    switch (jobState.situation) {
      case "draft_quote":
        nextStepBody = (
          <div className="flex flex-col items-start gap-2">
            {/* Primary → the quote editor (#quote), NOT the statement of
                work. The SoW is the secondary text link below. Only offered
                when a statement of work actually exists, so a draft without
                one never shows a link that would 404 — this keeps the control
                set identical to the Scope card's download for the same job. */}
            {sow && sow.rooms.length > 0 && (
              /* In-app viewer, NOT the PDF route directly. The PDF route is
                 authenticated, and target="_blank" inside the WKWebView hands
                 the navigation to Safari, which has no session cookie — the
                 contractor lands on /login while signed in. */
              <InlineLink href={`/jobs/${job.id}/sow`}>
                View statement of work
              </InlineLink>
            )}
          </div>
        );
        break;
      case "quote_sent":
        nextStepBody = (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-ink-2">
              {quote.viewed_at ? "They've opened it." : "They haven't opened it yet."} You&apos;ll
              get an email the moment they accept.
            </p>
            {projectedFeeText && (
              <p className="text-sm text-ink-2">{projectedFeeText}</p>
            )}
            {quoteUrl && <ShareLinkButton url={quoteUrl} title={`Quote for ${firstName}`} label="Copy quote link" />}
            <BlockedAction
              label="Send contract"
              reason={`Available once ${firstName} accepts the quote.`}
            />
          </div>
        );
        break;
      case "quote_declined":
        nextStepBody = (
          <p className="text-sm text-ink-2">
            Nothing needs you here. Start a new quote if things change.
          </p>
        );
        break;
      case "accepted_need_contract":
        nextStepBody = (
          <CreateContractForm
            quoteId={quote.id}
            jobId={job.id}
            customerName={customer?.name}
            customerEmail={customerEmail}
            initialJobInput={contractPrefill}
            // The deposit the customer already accepted. Where it is set the
            // form states it instead of asking again — one deposit, agreed
            // once, on the document the customer actually signed.
            quoteDepositPennies={quote.deposit_pennies}
            quoteTotal={quote.total}
            {...contractTiming}
          />
        );
        break;
      case "contract_sent":
        nextStepBody = (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-ink-2">
              You&apos;ll get an email as soon as it&apos;s signed.
            </p>
            <BlockedAction label="Raise an invoice" reason="Available once the contract is signed." />
            {contractUrl && jobState.contract && (
              <>
                <ShareLinkButton url={contractUrl} title={`Contract for ${firstName}`} label="Copy contract link" />
                <InlineLink href={`/api/contracts/${jobState.contract.id}/pdf`} external target="_blank">
                  Download contract
                </InlineLink>
                {contractRow?.status === "sent" && (
                  <WithdrawContractButton
                    contractId={jobState.contract.id}
                    // The FULL name, matching the send confirmation directly
                    // above it — "Send this contract to QA P15 Alpha Lifecycle
                    // at …?" over "QA won't be able to sign it" was one record
                    // named two ways in two consecutive dialogs (pass 15).
                    //
                    // `customer?.name` rather than the `customerName` derived
                    // above, whose fallback is the lower-case "your customer" —
                    // fine mid-sentence, wrong as the first word of one. Absent,
                    // the dialog says "The customer", which reads correctly.
                    customerName={customer?.name}
                  />
                )}
              </>
            )}
          </div>
        );
        break;
      case "contract_declined":
        // "Nothing needs you here." was false, and it was the whole defect.
        //
        // deriveJobState has said `move: "contractor"` for a declined contract
        // since pass 12 closed the dead end — the customer refused THIS
        // contract, not the job, and the contractor's next move is to correct
        // it and send another. This panel never got the message: it rendered
        // the sentence for a finished job and no form, so the two surfaces
        // contradicted each other and the panel won.
        //
        // Pass 14 found what that costs. CONTRACT-3 made the quote editable
        // again after a decline, so the contractor edits the price, the job
        // moves to "Waiting on X to accept", the Actions panel promises "Send
        // contract — available once X accepts the quote", the customer accepts
        // a SECOND time — and the job lands back here, on "Nothing needs you
        // here", with no form. A wall became a trap: the recovery path looks
        // like it works, spends the customer's goodwill, and throws the work
        // away. £1,320 of accepted work with no way to contract or invoice it,
        // and invisible in the dashboard pipeline besides.
        //
        // The quote is still ACCEPTED here — declining a contract does not
        // un-accept the quote — so a replacement can go out immediately, and
        // migration 83's partial index excludes 'declined' exactly as it
        // excludes 'withdrawn', so the insert behind it simply succeeds. This
        // is the same form the withdrawal path has always rendered; the only
        // reason it was not here is that nobody wrote it.
        //
        // The situation stays `contract_declined` rather than collapsing into
        // `accepted_need_contract`: the red badge and the "X declined the
        // contract" headline are TRUE and worth keeping. It is the body that
        // was wrong.
        nextStepBody = (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-ink-2">
              {firstName} turned down these terms — the quote is still accepted, so you
              can change what needs changing and send a replacement to sign.
            </p>
            <CreateContractForm
              quoteId={quote.id}
              jobId={job.id}
              customerName={customer?.name}
              customerEmail={customerEmail}
              initialJobInput={contractPrefill}
              quoteDepositPennies={quote.deposit_pennies}
              quoteTotal={quote.total}
              {...contractTiming}
            />
            {contractUrl && jobState.contract && (
              <>
                <ShareLinkButton url={contractUrl} title={`Contract for ${firstName}`} label="Copy contract link" />
                {/* "Download contract", verbatim. tests/acceptance/776.test.tsx
                    is frozen and matches /download contract/i, which "Download
                    the declined contract" does not satisfy. The clarification
                    was not worth anything and the contract is. */}
                <InlineLink href={`/api/contracts/${jobState.contract.id}/pdf`} external target="_blank">
                  Download contract
                </InlineLink>
              </>
            )}
          </div>
        );
        break;
      case "signed_need_invoice":
        // A SIGNED CONTRACT IS AUTHORITY TO INVOICE, and this state offered no
        // way to do it. Four surfaces named the action — the badge, the
        // headline "Raise an invoice to get paid", the tracker's "Invoiced —
        // Your move", and the disabled control one state earlier promising
        // "Available once the contract is signed" — and on signing the control
        // did not enable, it DISAPPEARED. Enumerating every button and link in
        // <main> on 14 Sep returned six items and no invoice control among
        // them.
        //
        // A trade whose customer wants a deposit invoice before work starts
        // was stuck, and the only way through was to mark work complete on a
        // job that had not been started. The app already agrees a signature is
        // enough: signContract raises the deposit invoice automatically on the
        // same event.
        //
        // Mark complete stays, and stays FIRST in reading order, because it is
        // still the ordinary next step on most jobs — this adds a door, it does
        // not redirect the traffic.
        nextStepBody = (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-ink-2">
              Once you&apos;ve finished the job, mark it complete to keep your pipeline accurate.
            </p>
            <MarkCompleteButton jobId={job.id} isComplete={!!workCompletedAt} />
            <div className="border-t border-line pt-3">
              <p className="mb-2 text-sm text-ink-2">
                Need paying before then? Raise an invoice now.
              </p>
              <CreateInvoiceForm
                quoteId={quote.id}
                jobId={job.id}
                quoteTotal={quote.total}
                previewAmounts={{
                  deposit: previewInvoiceAmount("deposit", quote.total, quote.invoices ?? [], contractRow ? [contractRow] : [], { workCompletedAt }),
                  final: previewInvoiceAmount("final", quote.total, quote.invoices ?? [], contractRow ? [contractRow] : [], { workCompletedAt }),
                }}
                customerName={customerName}
                termDays={invoiceTermDays}
                quoteNetSubtotal={quoteNetSubtotal}
                freeJobsRemaining={freeJobsRemaining}
                paymentStages={paymentStages?.map((s) => ({
                  id: s.id,
                  stage_number: s.stage_number,
                  invoice_id: s.invoice_id,
                }))}
              />
            </div>
            {contractUrl && jobState.contract && (
              <>
                <ShareLinkButton url={contractUrl} title={`Contract for ${firstName}`} label="Copy contract link" />
                <InlineLink href={`/api/contracts/${jobState.contract.id}/pdf`} external target="_blank">
                  Download contract
                </InlineLink>
              </>
            )}
          </div>
        );
        break;
      case "work_complete":
        nextStepBody = (
          <div className="flex flex-col gap-3">
            <CreateInvoiceForm
              quoteId={quote.id}
              jobId={job.id}
              quoteTotal={quote.total}
              // The figure the server will actually raise, from the same
              // `deriveInvoiceAmount` it calls. Without this the Amount box
              // showed the whole quote total on every final invoice — £1,440.00
              // against a job whose £360 deposit had already settled and whose
              // customer was about to receive £1,080.00 (reported 13 Sep).
              previewAmounts={{
                deposit: previewInvoiceAmount("deposit", quote.total, quote.invoices ?? [], contractRow ? [contractRow] : [], { workCompletedAt }),
                final: previewInvoiceAmount("final", quote.total, quote.invoices ?? [], contractRow ? [contractRow] : [], { workCompletedAt }),
              }}
              customerName={customerName}
              termDays={invoiceTermDays}
              quoteNetSubtotal={quoteNetSubtotal}
              freeJobsRemaining={freeJobsRemaining}
              paymentStages={paymentStages?.map((s) => ({
                id: s.id,
                stage_number: s.stage_number,
                invoice_id: s.invoice_id,
              }))}
            />
            <MarkCompleteButton jobId={job.id} isComplete={!!workCompletedAt} />
            {contractUrl && jobState.contract && (
              <>
                <ShareLinkButton url={contractUrl} title={`Contract for ${firstName}`} label="Copy contract link" />
                <InlineLink href={`/api/contracts/${jobState.contract.id}/pdf`} external target="_blank">
                  Download contract
                </InlineLink>
              </>
            )}
          </div>
        );
        break;
      case "invoice_unpaid":
        nextStepBody = (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-ink-2">
              Sent {daysOutstanding === 0 ? "today" : `${daysOutstanding} days ago`}. You&apos;ll
              get an email the moment it&apos;s paid.
            </p>
            {projectedFeeText && (
              <p className="text-sm text-ink-2">{projectedFeeText}</p>
            )}
            {paymentUrl && (
              <div className="flex flex-wrap items-center gap-3">
                <InlineLink href={paymentUrl} external>
                  Payment link
                </InlineLink>
                <ShareLinkButton url={paymentUrl} title={`Payment link for ${firstName}`} label="Copy payment link" />
              </div>
            )}
            {jobState.activeInvoice && (
              <MarkAsPaidButton
                invoiceId={jobState.activeInvoice.id}
                jobId={job.id}
                customerName={firstName}
                freeJobsRemaining={freeJobsRemaining}
                quoteTotal={quote.total}
                netSubtotal={quoteNetSubtotal}
                // What is actually being settled. Without these the dialog
                // said "This closes the job (£1,440.00)" over a £360 deposit.
                invoiceType={jobState.activeInvoice.invoice_type}
                invoiceAmount={
                  quote.invoices?.find((inv) => inv.id === jobState.activeInvoice?.id)?.amount
                }
              />
            )}
            {contractUrl && jobState.contract && (
              <>
                <ShareLinkButton url={contractUrl} title={`Contract for ${firstName}`} label="Copy contract link" />
                <InlineLink href={`/api/contracts/${jobState.contract.id}/pdf`} external target="_blank">
                  Download contract
                </InlineLink>
              </>
            )}
          </div>
        );
        break;
      case "invoice_overdue": {
        // Offered only while a wave remains. Once the cap is spent the control
        // disappears and the copy-link route below is what is left — which is
        // exactly what the cap already promises happens: we stop contacting
        // them, and chasing becomes the trade's own.
        //
        // Read off the page's own `invoices` rows rather than
        // jobState.activeInvoice: the state machine's Invoice type carries
        // chase_events without template_used, and widening it there would
        // force the field into fixtures in frozen tests that build stages.
        // The id is the same row either way.
        // `invoices` above is annotated InvoiceState[], which erases
        // template_used, so this reads the raw quote rows.
        const activeInvoiceRow = jobState.activeInvoice
          ? quote?.invoices?.find((inv) => inv.id === jobState.activeInvoice?.id)
          : undefined;
        const reminderPlan = activeInvoiceRow
          ? planManualReminder(
              (activeInvoiceRow.chase_events ?? []).map((e) => ({
                channel: e.channel,
                template_used: e.template_used,
              })),
            )
          : null;
        nextStepBody = (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-red">
              This invoice is past its due date. Chase {firstName} for payment.
            </p>
            {jobState.activeInvoice && reminderPlan?.action === "send" && (
              <SendReminderButton
                invoiceId={jobState.activeInvoice.id}
                customerName={firstName}
                wavesRemaining={reminderPlan.wavesRemaining}
              />
            )}
            {projectedFeeText && (
              <p className="text-sm text-ink-2">{projectedFeeText}</p>
            )}
            {paymentUrl && (
              <div className="flex flex-wrap items-center gap-3">
                <InlineLink href={paymentUrl} external>
                  Payment link
                </InlineLink>
                <ShareLinkButton url={paymentUrl} title={`Payment link for ${firstName}`} label="Copy payment link" />
              </div>
            )}
            {jobState.activeInvoice && (
              <MarkAsPaidButton
                invoiceId={jobState.activeInvoice.id}
                jobId={job.id}
                customerName={firstName}
                freeJobsRemaining={freeJobsRemaining}
                quoteTotal={quote.total}
                netSubtotal={quoteNetSubtotal}
                // What is actually being settled. Without these the dialog
                // said "This closes the job (£1,440.00)" over a £360 deposit.
                invoiceType={jobState.activeInvoice.invoice_type}
                invoiceAmount={
                  quote.invoices?.find((inv) => inv.id === jobState.activeInvoice?.id)?.amount
                }
              />
            )}
            {contractUrl && jobState.contract && (
              <>
                <ShareLinkButton url={contractUrl} title={`Contract for ${firstName}`} label="Copy contract link" />
                <InlineLink href={`/api/contracts/${jobState.contract.id}/pdf`} external target="_blank">
                  Download contract
                </InlineLink>
              </>
            )}
          </div>
        );
        break;
      }
      case "paid": {
        // Find the paid invoice to display the payment receipt
        // Access directly from quote.invoices which includes the amount field
        // EVERY settled invoice, summed — not the first one found.
        //
        // `.find()` returned the DEPOSIT on any job that took one, so a fully
        // settled £1,440 job reported "Customer paid: £360.00 / You receive:
        // £360.00 / Everything's settled" while the P&L on the same page read
        // £1,440.00 (reported 13 Sep). A single-invoice job was unaffected,
        // which is why it read correctly everywhere else.
        const settledInvoices =
          quote?.invoices?.filter((inv) => inv.status === "paid" || inv.paid_at !== null) ?? [];
        const customerPaidPounds =
          Math.round(settledInvoices.reduce((sum, inv) => sum + inv.amount, 0) * 100) / 100;
        // Deliberately still ONE invoice, and not the sum: the refund below is
        // against a single Stripe payment intent (`job.payment_provider_ref`),
        // so the amount it may reverse is that payment's, never the job's
        // total. Summing here would offer a refund larger than the charge.
        const paidInvoice = settledInvoices[0];

        // Check raw null state before any conversion - legacy jobs may have null in either column
        const rawFeeAmount = job.fee_amount_pennies as number | null;
        const rawFeeStatus = job.fee_status as string | null;
        const feeWaivedReason = (job.fee_waived_reason as string | null) ?? null;

        // Build the fee line description based on fee state
        let feeDescription: string;
        let feeDeductedPennies: number; // How much was actually taken from the payment

        if (rawFeeAmount === null || rawFeeStatus === null) {
          // Legacy jobs with missing fee columns - check this first
          feeDescription = "£0.00 — not recorded";
          feeDeductedPennies = 0;
          console.warn(`Job ${job.id}: missing fee columns on paid job`);
        } else {
          // Both columns exist - use them
          const feeAmountPennies = rawFeeAmount;
          const feeStatus = rawFeeStatus;

          if (feeWaivedReason === "free_allowance") {
            feeDescription = `Waived — ${freeJobsRemaining} free jobs left`;
            feeDeductedPennies = 0;
          } else if (feeAmountPennies === 0 && feeStatus !== "not_applicable") {
            // CLEAN-6 holding: zero fee but not a waiver
            feeDescription = "£0.00 — no fee while in early access";
            feeDeductedPennies = 0;
          } else if (feeAmountPennies === 0 && feeStatus === "not_applicable") {
            // Nothing was charged, and that is a fact about the payment rather
            // than a gap in the record — so say so, instead of falling through
            // to "not recorded" at the bottom, which is what a job with missing
            // columns says and reads as "we lost this".
            //
            // Three ways to land here, all of them "you owe nothing": an
            // off-rail payment (cash, bank transfer — motko has no Stripe cost
            // to recover), a fee too small to fit inside the payment, and a
            // free credit spent between the intent and the settlement. The
            // trade's question is the same in all three, and it is not "which
            // branch produced this".
            feeDescription = "£0.00 — nothing charged on this payment";
            feeDeductedPennies = 0;
          } else if (feeStatus === "collected" && feeAmountPennies > 0) {
            feeDescription = `${formatGBP(feeAmountPennies / 100)} — taken at payment`;
            feeDeductedPennies = feeAmountPennies;
          } else if (feeStatus === "accrued" && feeAmountPennies > 0) {
            feeDescription = `${formatGBP(feeAmountPennies / 100)} — recorded, not charged`;
            feeDeductedPennies = 0; // Accrued means not taken from this payment
          } else {
            // Fallback for any other state
            feeDescription = "£0.00 — not recorded";
            feeDeductedPennies = 0;
          }
        }

        const youReceivePounds = customerPaidPounds - (feeDeductedPennies / 100);

        // REFUND-1. The control shows only for a payment Stripe can actually
        // return: a `pi_…` provider ref. A TrueLayer settlement (`tl_…`) and a
        // manual "mark as paid" (null) are not refundable through Stripe, and
        // offering a button that can only explain itself away is worse than no
        // button. A settlement already reversed or fully refunded is finished.
        //
        // NOT gated on `settlement_state === "settled"`: nothing writes that
        // value, so the button would never appear. See refund-settlement.ts.
        const settlementState = (job.settlement_state as string | null) ?? null;
        const paymentProviderRef = (job.payment_provider_ref as string | null) ?? null;
        // `invoices.amount` is numeric POUNDS; the refund path is in pennies.
        const settledAmountPennies = Math.round((paidInvoice?.amount ?? 0) * 100);
        const canRefund =
          paymentProviderRef?.startsWith("pi_") === true &&
          settledAmountPennies > 0 &&
          settlementState !== "refunded" &&
          !settlementState?.startsWith("reversed_");

        nextStepBody = (
          <div className="flex flex-col gap-2">
            <div className="flex flex-col gap-1 text-sm" data-testid="paid-fee-line">
              <div className="flex justify-between">
                <span className="text-ink-2">Customer paid:</span>
                <span className="font-medium">{formatGBP(customerPaidPounds)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-2">Motko payment fee:</span>
                <span className="font-medium">{feeDescription}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-2">You receive:</span>
                <span className="font-medium">{formatGBP(youReceivePounds)}</span>
              </div>
            </div>
            <p className="text-sm text-ink-2">
              Everything&apos;s settled. Nothing else to do.
            </p>
            {canRefund && (
              <RefundButton
                jobId={job.id}
                customerName={firstName}
                settledAmountPennies={settledAmountPennies}
                paymentStages={(paymentStages as PaymentStage[] | null) ?? []}
              />
            )}
            {contractUrl && jobState.contract && (
              <>
                <ShareLinkButton url={contractUrl} title={`Contract for ${firstName}`} label="Copy contract link" />
                <InlineLink href={`/api/contracts/${jobState.contract.id}/pdf`} external target="_blank">
                  Download contract
                </InlineLink>
              </>
            )}
          </div>
        );
        break;
      }
    }
  }

  const paidSoFar = (quote?.invoices ?? [])
    .filter((i) => i.status === "paid" || i.paid_at !== null)
    .reduce((sum, i) => sum + i.amount, 0);
  const stillToPay = Math.max(0, (quote?.total ?? 0) - paidSoFar);

  return (
    <div className="flex flex-1 flex-col">
      {/* Track stepper inconsistency with deduplication */}
      {jobState && jobState.inconsistentStages.length > 0 && jobState.inconsistencyKey && (
        <InconsistencyTracker
          jobId={job.id}
          quoteId={quote?.id}
          situation={jobState.situation}
          forcedStages={jobState.inconsistentStages}
          inconsistencyKey={jobState.inconsistencyKey}
        />
      )}
      <PageHeader backHref="/jobs" backLabel="Jobs" />

      <main className="flex flex-1 justify-center px-5 pb-6 pt-2">
        <div className="flex w-full max-w-xl flex-col gap-6">
          {/* The notification ask, at the moment it makes sense: a quote is out
              and there is now an answer worth being told about. Only after a
              QUOTE send — a contract or invoice send lands here too, but by
              then the contractor has been through this once already. Renders
              nothing unless this is the iOS app with the permission still
              undecided; see push-prompt.tsx. */}
          {sent === "quote" && <PushPrompt />}
          {quote ? (
            <>
              <header className="flex flex-col gap-4">
                <div className="flex flex-col gap-1">
                  <h1 className="display text-3xl leading-tight">{customerName}</h1>
                  <p className="text-lg text-ink-2">{descriptor}</p>
                  <Money amount={quote.total} size="total" className="mt-2" />
                  {customer?.contact?.address && (
                    <p className="text-base text-ink-2">{customer.contact.address}</p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {/* An archived job says so once, in the panel below. */}
                  {jobState && jobState.situation !== "quote_archived" && (
                    <StatusChip status={jobState.overallStatus} />
                  )}
                  {telHref(customer?.contact?.phone) && (
                    <a
                      href={telHref(customer?.contact?.phone) ?? undefined}
                      className="inline-flex min-h-12 items-center rounded-pill bg-surface px-5 text-base font-semibold text-ink"
                    >
                      Call
                    </a>
                  )}
                  {smsHref(customer?.contact?.phone) && (
                    <a
                      href={smsHref(customer?.contact?.phone) ?? undefined}
                      className="inline-flex min-h-12 items-center rounded-pill bg-surface px-5 text-base font-semibold text-ink"
                    >
                      Message
                    </a>
                  )}
                </div>
                {/* The figure: what the job is worth, what has arrived, and
                    what is still to come. */}
                <dl className="grid grid-cols-2 gap-3 rounded-xl bg-surface p-4">
                  <div className="flex flex-col gap-1">
                    <dt className="text-sm text-ink-2">Paid</dt>
                    <dd><Money amount={paidSoFar} size="row" /></dd>
                  </div>
                  <div className="flex flex-col gap-1">
                    <dt className="text-sm text-ink-2">Still to pay</dt>
                    <dd><Money amount={stillToPay} size="row" /></dd>
                  </div>
                </dl>
              </header>

              {jobState && (
                <>
                  {/* ONE place this job says what is happening — the chip, the
                      situation and the detail together, tinted by whose move it
                      is. It replaces the green "sent" banner, which said the same
                      thing a second time and floated above the job it described.
                      The banner's copy-link fallback moves into Actions below, so
                      a send that reached no channel still has its route out. */}
                  {statusPanel && (
                    <div
                      className={`flex flex-col items-start gap-2 rounded-card p-4 ${statusPanelClasses[statusPanel.tone]}`}
                    >
                      {/* Archived jobs show only the headline without the chip to
                          avoid redundancy — the headline already says "You archived
                          this quote/job" which makes the chip's "Archived" label
                          repetitive. */}
                      <p className="text-base font-semibold">{statusPanel.headline}</p>
                      {statusPanel.detail && (
                        <p className="text-sm">{statusPanel.detail}</p>
                      )}
                    </div>
                  )}


                  {/* What this job needs, as CONTROLS rather than as a third
                      announcement of its status.

                      This was a "Next step" card carrying an text-xs font-semibold text-ink-2, a "Your
                      move" pill and a restated title — the third telling of one
                      fact, after the banner and the chip (DEFECTS #13). All three
                      are gone. The chip says the state, the timeline says where it
                      got to, and this says what to do about it.

                      The card itself STAYS, because it never was an announcement:
                      MarkAsPaidButton, MarkCompleteButton, RefundButton and every
                      copy-link live here and nowhere else on the page. */}
                  {/* Labelled, so a card of controls is not just loose buttons
                      under a timeline. The text-xs font-semibold text-ink-2 is the Label token. */}
                  <section
                    id="job-actions"
                    aria-labelledby="next-step-heading"
                    className={`flex scroll-mt-24 flex-col gap-3 rounded-xl p-5 ${
                      jobState.move === "contractor" ? "bg-hivis text-ink" : "bg-surface text-ink"
                    }`}
                  >
                    <h2 id="next-step-heading" className="text-xl font-bold">
                      {jobState.move === "contractor" ? "Your next step" : "Actions"}
                    </h2>
                    {nextStepBody}
                  </section>

                  <Card>
                    <JobTimeline rows={timelineRows} />
                  </Card>

                  {/* The copy-link fallback the green banner used to carry. It is
                      the whole reason that banner was kept when the spec wanted it
                      deleted: a send that reached NO channel still has to leave the
                      contractor a link they can paste somewhere. It belongs with
                      the other actions now rather than in a panel about status. */}
                  {sentBanner?.link && (
                    <Card className="flex flex-col gap-2">
                      <h2 className="text-xs font-semibold text-ink-2">Send it another way</h2>
                      <ShareLinkButton
                        url={sentBanner.link}
                        title={
                          sent === "quote"
                            ? `Quote for ${firstName}`
                            : sent === "contract"
                              ? `Contract for ${firstName}`
                              : `Payment link for ${firstName}`
                        }
                        label={sentBanner.linkLabel}
                      />
                    </Card>
                  )}
                </>
              )}
            </>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <h1 className="text-2xl font-semibold">{descriptor}</h1>
              <Badge tone={jobStatusTone[job.status] ?? "neutral"}>
                {jobStatusLabel[job.status] ?? job.status}
              </Badge>
            </div>
          )}

          <h2 className="display mt-4 text-2xl">Work</h2>

          {/* What the call did not come away with, said ONCE and without
              claiming a cause the data cannot support. See
              incomplete-capture-card.tsx for the four defects this replaces. */}
          <IncompleteCaptureCard
            unaskedRequired={sow?.wrap_incomplete ? (sow.unasked_required ?? []) : []}
            capEnded={sow?.cap_ended ?? false}
            href={jobQuoteHref(job.id)}
            situation={jobState?.situation ?? null}
          />

          {sow && sow.rooms.length > 0 ? (
            <Card className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-xs font-medium   text-ink-2">
                  Scope
                </h2>
                <InlineLink href={`/jobs/${job.id}/sow`}>
                  View statement of work
                </InlineLink>
              </div>
              <ul className="flex flex-col gap-2 text-sm">
                {sow.rooms.map((room, i) => (
                  <li key={i}>
                    <span className="font-medium">{room.name}</span>
                    {room.dimensions ? ` (${room.dimensions})` : ""}
                    {room.work_items.length > 0 && (
                      <ul className="ml-2 list-inside list-disc text-ink-2">
                        {room.work_items.map((item, j) => (
                          <li key={j}>{formatScopeLine(item)}</li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          ) : (
            extraction?.scope_items &&
            extraction.scope_items.length > 0 && (
              <Card className="flex flex-col gap-2">
                <h2 className="text-xs font-medium   text-ink-2">
                  Scope
                </h2>
                <ul className="list-inside list-disc text-sm">
                  {extraction.scope_items.map((item, i) => (
                    <li key={i}>{formatScopeLine(item)}</li>
                  ))}
                </ul>
              </Card>
            )
          )}

          {sow && sow.additional_items.length > 0 && (
            <Card className="flex flex-col gap-2">
              <h2 className="text-xs font-medium   text-ink-2">
                Additional work
              </h2>
              <ul className="list-inside list-disc text-sm text-ink-2">
                {sow.additional_items.map((item, i) => (
                  <li key={i}>{formatScopeLine(item)}</li>
                ))}
              </ul>
            </Card>
          )}

          {sow?.overview_narrative && (
            <Card className="flex flex-col gap-2">
              <h2 className="text-xs font-medium   text-ink-2">
                Overview
              </h2>
              <p className="text-sm text-ink-2">{sow.overview_narrative}</p>
            </Card>
          )}

          {sow && (
            <Card className="flex flex-col gap-3">
              <div>
                <h3 className="text-xs font-medium   text-ink-2">
                  Timeline
                </h3>
                <p className="text-sm">{synthesizeTimeline(sow, timelineCrewSize)}</p>
              </div>
              {sow.access_issues && (
                <div>
                  <h3 className="text-xs font-medium   text-ink-2">
                    Access &amp; working constraints
                  </h3>
                  <p className="text-sm">{sow.access_issues}</p>
                </div>
              )}
              {sow.existing_conditions && (
                <div>
                  <h3 className="text-xs font-medium   text-ink-2">
                    Existing conditions
                  </h3>
                  <p className="text-sm">{sow.existing_conditions}</p>
                </div>
              )}
            </Card>
          )}

          {sow && (sow.inclusions.length > 0 || sow.exclusions.length > 0) && (
            <Card className="grid grid-cols-2 gap-4">
              <div>
                <h3 className="text-xs font-medium   text-ink-2">
                  Included
                </h3>
                <ul className="mt-1 list-inside list-disc text-sm text-ink-2">
                  {sow.inclusions.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="text-xs font-medium   text-ink-2">
                  Not included
                </h3>
                <ul className="mt-1 list-inside list-disc text-sm text-ink-2">
                  {sow.exclusions.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            </Card>
          )}

          {sow && sow.materials_mentioned.length > 0 && (
            <Card className="flex flex-col gap-2">
              <h2 className="text-xs font-medium   text-ink-2">
                Materials
              </h2>
              <p className="text-sm text-ink-2">
                {formatMaterialsSentence(sow.materials_mentioned)}
              </p>
            </Card>
          )}

          {sow && sow.assumptions_and_unknowns.length > 0 && (
            <Card className="flex flex-col gap-2">
              <h2 className="text-xs font-medium   text-ink-2">
                Assumptions
              </h2>
              <ul className="flex flex-col gap-1 text-sm">
                {sow.assumptions_and_unknowns.map((assumption, i) => (
                  <li key={i} className="flex items-baseline justify-between gap-2">
                    <span>{assumption.description}</span>
                    <span className="shrink-0 text-xs  text-ink-3">
                      {assumption.treatment.replace("_", " ")}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {job.transcript && (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium text-ink-2">
                Transcript
              </summary>
              <p className="mt-2 whitespace-pre-wrap text-ink-2">
                {job.transcript}
              </p>
            </details>
          )}

          <h2 className="display mt-4 text-2xl">Money</h2>

          {quote ? (
            <>
              {/* ONE CARD, EVERY STATUS. #750 moves the editor to its own
                  route; it does NOT take the figures with it. A job page that
                  cannot tell you what the quote came to is not the single
                  source of truth CLAUDE.md says it is, and the branch's first
                  shape hid the line items and the total on a draft or sent
                  job entirely — you opened a job and there were no numbers at
                  all until you tapped through. Showing the summary
                  unconditionally removes a branch rather than adding one, and
                  keeps two frozen assertions in 732.test.tsx alive. Decision
                  recorded in areas/motko.md, 15 Sep. */}
              <div id="quote">
                <Card className="flex flex-col gap-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-medium   text-ink-2">
                      Quote
                    </h2>
                    <span className="text-sm font-medium">{quoteStatusLabel}</span>
                  </div>
                  {quoteLineItems.length > 0 ? (
                    <>
                      <div className="flex flex-col gap-2">
                        {quoteLineItems.map((item, i) => {
                          const itemTotal = lineItemTotal(item);
                          const rate = displayedUnitRate(item);
                          return (
                            <div key={i} className="flex flex-col gap-1">
                              <div className="flex items-start justify-between gap-3">
                                <span className="text-sm">{item.description}</span>
                                <span className="shrink-0 text-sm font-medium tabular-nums">
                                  {formatGBP(itemTotal)}
                                </span>
                              </div>
                              <div className="text-xs text-ink-2">
                                {item.quantity} × {formatGBP(rate)}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {/* THE SAME THREE FIGURES THE CUSTOMER SEES.
                          This block recomputed all of it from the live
                          registration while printing the STORED total beside
                          it, so the three numbers did not reconcile: an
                          unregistered trade's £740 quote read
                          "Subtotal £740 · VAT (20%) £148 · Total £740" once
                          registration was switched on, with the £148 coming
                          from nowhere and belonging to nothing. The VAT row
                          was hard-coded to `true` besides, so it computed 20%
                          whatever the quote had actually charged.
                          quoteDisplayTotals reads migration 80's columns and
                          falls back to computing only where a quote predates
                          them — and the row prints only when there is VAT to
                          print. */}
                      <div className="flex flex-col gap-1 border-t pt-3">
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-ink-2">Subtotal</span>
                          <span className="font-medium tabular-nums">
                            {formatGBP(quoteDisplayTotals.subtotal)}
                          </span>
                        </div>
                        {quoteDisplayTotals.vat > 0 && (
                          <div className="flex items-center justify-between text-sm">
                            <span className="text-ink-2">VAT (20%)</span>
                            <span className="font-medium tabular-nums">
                              {formatGBP(quoteDisplayTotals.vat)}
                            </span>
                          </div>
                        )}
                        <div className="flex items-center justify-between text-base font-semibold">
                          <span>Total</span>
                          <span className="tabular-nums">{formatGBP(quoteDisplayTotals.total)}</span>
                        </div>
                      </div>
                    </>
                  ) : (
                    <p className="text-sm text-ink-2">No line items</p>
                  )}
                  {/* The way IN to the editor, on the card that shows what
                      is being edited. Only where the quote may still be
                      rewritten — an accepted or declined quote has no
                      editor to reach. */}
                  {isEditableQuoteStatus(quote.status) && (
                    <InlineLink href={jobQuoteHref(job.id)} className="self-start text-sm font-medium">
                      {quote.status === "draft" ? "Price it up" : "Review the quote"}
                    </InlineLink>
                  )}
                </Card>
              </div>
              <InlineLink
                href={`/api/quotes/${quote.id}/pdf`}
                external
                target="_blank"
                className="self-start"
              >
                Download quote
              </InlineLink>
            </>
          ) : job.transcript || job.sow_json ? (
            <p className="text-sm text-ink-2">
              Your quote is on its way — refresh in a moment.
            </p>
          ) : (
            /* NOTHING IS ON ITS WAY. A job row is created when "Start talking"
               is pressed, before the microphone is even granted — so denying it
               left a stub with no transcript, no scope and no quote, sitting in
               the pipeline promising a draft that no process was producing.
               Reported 15 Sep; job 90CC6E54 had been saying it since the tap.

               Evidence, not a timer: the conversation writes `sow_json` as it
               goes and `transcript` when it ends, so a job with neither never
               got started. A job that IS mid-draft has at least one of them and
               keeps the message above. */
            <p className="text-sm text-ink-2">
              This one never got started — nothing was recorded, so there is no quote to
              draft. Start a new quote when you are ready; you can delete this draft from
              the dashboard.
            </p>
          )}

          {/* D12: the way back to what was billed. Every invoice, at every
              state — a settled job had no route to its own invoices at all. */}
          {quote && (
            <InvoicesSection
              invoices={quote.invoices ?? []}
              appUrl={appUrl}
              customerFirstName={firstName}
            />
          )}

          {paymentStages && paymentStages.length > 0 && (
            <PaymentStagesSection stages={paymentStages as PaymentStage[]} />
          )}

          {quote && (
            <CostsSection
              jobId={id}
              userId={user.id}
              costs={costs}
              existingCounterparties={existingCounterparties}
              contractorVatRegistered={contractor?.vat_registered ?? false}
              pnlData={pnlData}
            />
          )}

          <h2 className="display mt-4 text-2xl">Documents and activity</h2>

          {timeline.length > 0 && (
            <Card className="flex flex-col gap-3">
              <h2 className="text-xs font-medium   text-ink-2">
                Activity
              </h2>
              <ActivityTimeline events={timeline} />
            </Card>
          )}

          <details className="rounded-xl bg-surface">
            <summary className="flex min-h-14 cursor-pointer items-center px-5 text-base font-semibold text-ink">
              More options
            </summary>
            <div className="flex flex-col items-start gap-3 px-5 pb-5">
              {/* The way in to the run viewer. Deliberately plain: it is a
                  diagnostic, the route by which a contractor who thinks a quote
                  is wrong can show us the call that produced it. */}
              <InlineLink href={`/jobs/${job.id}/run`} className="self-start">
                How this quote was built
              </InlineLink>

              {archivedAt || quote?.status === "archived" ? (
                <RestoreJobButton jobId={job.id} customerName={customerName} />
              ) : (
                <ArchiveJobButton jobId={job.id} customerName={customerName} />
              )}
            </div>
          </details>
        </div>
      </main>

      {/* The bottom is the action. One primary, the same next step the Actions
          card holds, made reachable; the card keeps every form and control.
          A draft's primary is the quote editor (the old sticky "Price it up"
          bar, now this one), everything else takes you to the card. */}
      <JobActionBar
        primaryLabel={jobState ? jobBarPrimaryLabel(jobState.situation) : null}
        primaryHref={jobState?.situation === "draft_quote" ? jobQuoteHref(job.id) : undefined}
        targetId="job-actions"
        telHref={telHref(customer?.contact?.phone)}
        customerFirstName={firstName}
      />
    </div>
  );
}
