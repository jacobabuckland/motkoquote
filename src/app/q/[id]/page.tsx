import { brandColorReadableAsText } from "@/lib/color-contrast";
import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { isPubliclyUnavailable } from "@/lib/erased-artefact";
import { createClient } from "@/lib/supabase/server";
import { track } from "@/lib/analytics";
import { lineItemTotal } from "@/lib/quote-math";
import { quoteTotalsForDisplay } from "@/lib/vat-record";
import { depositLine } from "@/lib/quote-deposit";
import type { LineItem } from "@/lib/schemas/job";
import { notifyContractorOfCustomerAction } from "@/lib/notify-contractor";
import { QuoteResponse } from "./quote-response";
import { Card } from "@/components/ui/card";
import { QuoteScopeSection } from "@/components/customer/quote-scope-section";
import { buildQuoteScope } from "@/lib/pdf/quote-payload";
import { sowStateSchema } from "@/lib/schemas/sow";
import { InlineLink } from "@/components/ui/inline-link";
import { MadeWithMotko } from "@/components/ui/made-with-motko";
import { Monogram } from "@/components/ui/monogram";
import { BackToDashboard } from "@/components/ui/back-to-dashboard";
import { formatGBP } from "@/lib/format";
import { Money } from "@/components/ui/money";
import {
  incompleteQuoteNote,
  PARTIAL_TOTAL_LABEL,
  UNPRICED_AMOUNT_LABEL,
  UNPRICED_LINE_NOTE,
} from "@/lib/unpriced-quote-copy";
import { sentQuoteDivergence } from "@/lib/sent-quote-disclosure";
import { throwIfQueryFailed } from "@/lib/query-error";
import {
  SENT_QUOTE_CHANGED_HEADING,
  sentQuoteChangedNote,
} from "@/lib/sent-quote-copy";

type QuoteWithRelations = {
  id: string;
  job_id: string;
  line_items_json: LineItem[];
  status: string;
  viewed_at: string | null;
  sent_total: number | null;
  // The recorded totals (migration 80). Null on quotes written before it —
  // unknown, never zero — which is why quoteTotalsForDisplay falls back rather
  // than treating a missing split as "no VAT".
  total: number;
  subtotal: number | null;
  vat_amount: number | null;
  job: {
    id?: string;
    sow_json: unknown;
    customer: { name: string } | null;
    contractor: {
      company_name: string;
      erased_at: string | null;
      vat_registered: boolean;
      branding: { brand_color?: string; footer_terms?: string; logo_url?: string } | null;
    };
  };
};

export default async function PublicQuotePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const admin = createAdminClient();

  const { data: quote, error: quoteError } = await admin
    .from("quotes")
    .select(
      "id, job_id, line_items_json, status, viewed_at, sent_total, total, subtotal, vat_amount, deposit_pennies, job:jobs(id, sow_json, customer:customers(name), contractor:contractors(company_name, vat_registered, branding, erased_at))",
    )
    .eq("id", id)
    .maybeSingle();

  // A rejected query must not become a 404. When `sent_total` was named here
  // ahead of its migration, PostgREST rejected the select and every customer
  // quote link that had already been sent returned "not found" — a quote that
  // exists, told it does not. Fail loudly instead; notFound() below is reserved
  // for a link that genuinely points at nothing.
  await throwIfQueryFailed(quoteError, "Loading the public quote");

  if (!quote) notFound();

  const {
    id: quoteId,
    job_id: jobId,
    line_items_json: lineItems,
    status,
    viewed_at: viewedAt,
    sent_total: sentTotal,
    job,
  } = quote as unknown as QuoteWithRelations;

  // An erased trade's documents stop resolving (D6 / §4.2). The customer gets
  // the same neutral not-found page as a mistyped id — nothing here discloses
  // that an account was deleted, or whose.
  if (isPubliclyUnavailable({ erasedAt: job.contractor.erased_at, status })) notFound();

  // "Viewed" only means anything once a quote has actually been sent. A draft
  // reached through its share link (contractor previewing, a crawler, a re-open)
  // must NOT be stamped as viewed — otherwise a never-sent job shows a spurious
  // "Quote viewed" in its timeline and a "Viewed" status. Guard the stamp and
  // the analytics event on the quote having left draft.
  const isSent = status !== "draft";
  if (isSent && !viewedAt) {
    await admin
      .from("quotes")
      .update({ viewed_at: new Date().toISOString() })
      .eq("id", id);

    const customerName = job.customer?.name ?? "Your customer";
    await notifyContractorOfCustomerAction(admin, {
      jobId: job.id ?? jobId ?? quoteId,
      event: "quote_viewed",
      subject: `${customerName} viewed your quote`,
      heading: `${customerName} viewed your quote.`,
      nextStep: "They're reviewing it now — you'll be notified when they respond.",
    });
  }

  // Customer viewing a shared link is unauthenticated — record with user_id null.
  if (isSent) {
    await track("quote_viewed", { quote_id: id }, { allowAnonymous: true });
  }

  // Public capability URL; separately detect an authenticated contractor
  // previewing the quote so we can offer a way back to the dashboard. The
  // customer (unauthenticated) sees nothing new.
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();

  // THE RECORDED FIGURES, not a fresh computation from today's VAT flag.
  //
  // This page recomputed while the job page read the stored `quotes.total`, so
  // one quote showed £6,000 here and £7,200 there the moment registration was
  // toggled without a re-save — the customer's copy and the trade's copy
  // disagreeing by exactly the VAT rate. Reported 13 Sep; the stored,
  // VAT-inclusive total is the one that applies (Jacob, 14 Sep).
  //
  // Quotes written before migration 80 have nothing recorded and fall back to
  // the old computation, which is the best answer available for them.
  const totals = quoteTotalsForDisplay(quote, lineItems, job.contractor.vat_registered);
  const depositNote = depositLine(
    (quote as { deposit_pennies?: number | null }).deposit_pennies,
  );

  // What the work IS, on the page the Accept button is on. Parsed rather than
  // cast, and degrading to no section rather than to a 500: a malformed
  // sow_json must never take down the page a customer is trying to respond on
  // — the same call render-quote.ts makes for the PDF.
  const sowParsed = job.sow_json ? sowStateSchema.safeParse(job.sow_json) : null;
  const scope = sowParsed?.success ? buildQuoteScope(sowParsed.data, lineItems) : null;

  // A line the compiler could not price carries no figure at all. It must not
  // render as £0.00 here: the total below already excludes it, so a zero in the
  // line and a confident "Total" underneath together describe a complete quote
  // that this isn't. The PDF has said so since it was written — this is the
  // same document, said the same way.
  // What the customer was told at send, against what this page is about to
  // show them. Null unless the two actually disagree — see sentQuoteDivergence
  // for why a pre-migration quote (sent_total null) deliberately says nothing.
  const divergence = sentQuoteDivergence(sentTotal, totals.total);

  const unpricedCount = lineItems.filter((item) => item.unpriced).length;
  const hasUnpriced = unpricedCount > 0;
  const brandColor = job.contractor.branding?.brand_color ?? "#004225";
  const logoUrl = job.contractor.branding?.logo_url;

  return (
    <main className="flex flex-1 justify-center p-6">
      <div className="flex w-full max-w-xl flex-col gap-6">
        {user && <BackToDashboard />}
        <div className="flex items-center gap-3">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- contractor-uploaded logo from Supabase storage
            <img src={logoUrl} alt={job.contractor.company_name} className="h-12 w-12 rounded-md object-contain" />
          ) : (
            <Monogram companyName={job.contractor.company_name} brandColor={brandColor} size={48} />
          )}
          <div>
            {/* The one place the brand colour paints TEXT on this page, and
                the one place it can fail — #FEF7B8 on the near-white surface
                is 1.1:1, so the trade's own name is invisible to the customer
                and the trade never sees the customer's copy. Constrain the
                design, not the input (decision, 2026-08-25): the colour is
                stored as set and still paints the monogram; this role declines
                it and inherits the page's ink instead. */}
            <h1
              className="display mb-1 text-2xl"
              style={
                brandColorReadableAsText(brandColor) ? { color: brandColor } : undefined
              }
            >
              {job.contractor.company_name}
            </h1>
            <p className="text-sm text-ink-2">
              Quote for {job.customer?.name ?? "you"}
            </p>
          </div>
        </div>

        {/* Who it is from, what it is for, and what it costs: the three things
            a customer wants before anything else. The detail follows. */}
        <div className="flex flex-col gap-1">
          <span className="text-base text-ink-2">
            {hasUnpriced ? PARTIAL_TOTAL_LABEL : "Total"}
            {totals.vat > 0 ? " incl. VAT" : ""}
          </span>
          <Money amount={totals.total} size="large" />
        </div>

        {/* Before the price, not after it. The customer meets what they are
            buying, then what it costs — which is also the order the quote PDF
            states it in ("What the work IS, before what it costs"). */}
        {scope && <QuoteScopeSection scope={scope} />}

        <div className="flex flex-col divide-y divide-line rounded-xl bg-surface text-base">
          {lineItems.map((item, index) => (
            <div key={index} className="flex justify-between gap-4 px-4 py-3">
              <div className="flex flex-col gap-1">
                <span>{item.description}</span>
                {item.people && item.people.length > 1 && (
                  <ul className="flex flex-col gap-0.5 text-xs text-ink-2">
                    {item.people.map((person, pi) => (
                      <li key={pi}>
                        {person.label} — {person.days} {person.days === 1 ? "day" : "days"}
                      </li>
                    ))}
                  </ul>
                )}
                {item.includes_tasks && item.includes_tasks.length > 0 && (
                  <ul className="flex flex-col gap-0.5 text-xs text-ink-2">
                    {item.includes_tasks.map((task, ti) => (
                      <li key={ti}>{task}</li>
                    ))}
                  </ul>
                )}
                {item.customer_note && (
                  <span className="text-xs text-ink-2">{item.customer_note}</span>
                )}
                {item.unpriced && (
                  <span className="text-xs font-medium">{UNPRICED_LINE_NOTE}</span>
                )}
              </div>
              <span className={item.unpriced ? "font-medium" : "tabular-nums"}>
                {item.unpriced ? UNPRICED_AMOUNT_LABEL : formatGBP(lineItemTotal(item))}
              </span>
            </div>
          ))}
        </div>

        <div className="flex flex-col gap-1 border-t border-line pt-3 text-sm">
          {totals.subtotal !== totals.total && (
            <div className="flex justify-between">
              <span className="text-ink-2">Subtotal</span>
              <span className="tabular-nums">{formatGBP(totals.subtotal)}</span>
            </div>
          )}
          {/* The row follows the MONEY, not the setting.
              Gated on `vat_registered` this went wrong in both directions at
              once. A quote recorded WITH VAT lost its row the moment the trade
              deregistered, leaving the customer an unexplained £603.38 between
              subtotal and total. A quote recorded WITHOUT it gained a
              "VAT (20%) £0.00" row, quoting a rate against a registration that
              does not exist. `totals.vat` is the recorded figure where there is
              one, so both cases now say what actually happened. */}
          {totals.vat > 0 && (
            <div className="flex justify-between">
              <span className="text-ink-2">VAT (20%)</span>
              <span className="tabular-nums">{formatGBP(totals.vat)}</span>
            </div>
          )}
          <div className="mt-1 flex items-baseline justify-between">
            <span className="font-medium">{hasUnpriced ? PARTIAL_TOTAL_LABEL : "Total"}</span>
            <span className="text-2xl font-semibold tabular-nums">
              {formatGBP(totals.total)}
            </span>
          </div>
          {hasUnpriced && (
            <p className="mt-2 text-xs font-medium">{incompleteQuoteNote(unpricedCount)}</p>
          )}
          {/* THE DEPOSIT, ON THE DOCUMENT THE CUSTOMER IS BEING ASKED TO ACCEPT.
              Directly under the total it is a proportion of, and above the
              accept control, because accepting is what makes it due. Seven live
              contracts carry a deposit and not one of their quotes mentioned
              one — every one was agreed after acceptance or not at all, which
              is how two of them ended up at 1% of a £7-8k job.
              Nothing renders where no deposit was agreed, or where one was
              agreed at nothing. See depositLine. */}
          {depositNote && (
            <p className="mt-2 text-sm text-ink-2">{depositNote}</p>
          )}
        </div>

        {/* Between the figures and the accept/decline control, deliberately:
            the customer meets it after the total it refers to and before the
            only action that binds them to it. Above the line items it would be
            a notice about a number they have not seen yet. */}
        {divergence && (
          <div
            role="status"
            className="rounded-md border border-line-control bg-hivis-soft p-4 text-sm text-ink"
          >
            <p className="font-medium">{SENT_QUOTE_CHANGED_HEADING}</p>
            <p className="mt-1">
              {sentQuoteChangedNote(
                job.contractor.company_name,
                divergence.sentTotal,
                divergence.currentTotal,
              )}
            </p>
          </div>
        )}

        <QuoteResponse quoteId={id} status={status} fullyPriced={!hasUnpriced} />

        <InlineLink
          href={`/api/quotes/${id}/pdf`}
          external
          target="_blank"
          className="self-start"
        >
          Download PDF
        </InlineLink>

        {job.contractor.branding?.footer_terms && (
          <p className="text-xs text-ink-3">
            {job.contractor.branding.footer_terms}
          </p>
        )}

        <MadeWithMotko />
      </div>
    </main>
  );
}
