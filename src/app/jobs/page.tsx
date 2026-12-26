import Link from "next/link";
import { redirect } from "next/navigation";
import { Plus, Search } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { AppHeader } from "@/components/ui/app-header";
import { EmptyState } from "@/components/ui/empty-state";
import { PipelineRow } from "@/components/ui/pipeline-row";
import { buttonClass } from "@/components/ui/button";
import { formatRelative } from "@/lib/format";
import {
  normalizeHistoryJob,
  filterByView,
  searchJobs,
  sortByRecency,
  sortByUrgency,
  rowAmount,
  parseJobsView,
  needsYouActionLabel,
  JOBS_VIEWS,
  JOBS_PER_PAGE,
  type RawHistoryJob,
  type HistoryJob,
  type JobsView,
} from "@/lib/job-history";
import { FilterPersistence } from "./filter-persistence";
import { DraftRow } from "./draft-row";
import { requireContractor } from "@/lib/require-contractor";

// A high cap: counts and search cover the whole account, not a page's worth.
const HISTORY_CAP = 2000;

const EMPTY_COPY: Record<JobsView, { title: string; description: string }> = {
  "needs-you": {
    title: "Nothing needs you right now",
    description: "Drafts to send, contracts to raise and invoices to chase will show up here.",
  },
  "with-customer": {
    title: "Nothing is waiting on a customer",
    description: "Quotes, contracts and invoices you have sent will show up here until they answer or pay.",
  },
  signed: {
    title: "No signed jobs in progress",
    description: "Jobs with a signed contract that are not paid yet will show up here.",
  },
  done: {
    title: "No paid jobs yet",
    description: "Jobs you have been paid for are kept here.",
  },
  archived: {
    title: "Nothing archived",
    description: "Jobs you archive from the job page are kept here.",
  },
  all: {
    title: "No jobs yet",
    description: "Quotes you start will show up here, from first draft to paid.",
  },
};

const buildHref = (view: JobsView, query: string, show?: number) => {
  const params = new URLSearchParams();
  if (view !== "needs-you") params.set("filter", view);
  if (query) params.set("q", query);
  if (show) params.set("show", String(show));
  const qs = params.toString();
  return qs ? `/jobs?${qs}` : "/jobs";
};

export default async function JobsHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string; q?: string; show?: string }>;
}) {
  const { filter: filterRaw, q: qRaw, show: showRaw } = await searchParams;
  const filter = parseJobsView(filterRaw);
  const query = (qRaw ?? "").slice(0, 100);
  const show = Math.max(JOBS_PER_PAGE, Number.parseInt(showRaw ?? "", 10) || JOBS_PER_PAGE);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const contractor = await requireContractor<{ id: string; company_name: string }>(
    supabase,
    user.id,
    "id, company_name",
  );

  const { data: rows } = await supabase
    .from("jobs")
    .select(
      "id, created_at, archived_at, extracted_json, sow_json, customer:customers(name), quotes(total, status, sent_at, viewed_at, accepted_at, declined_at, created_at, contracts(id, status, sent_at, signed_at, deposit_pct), invoices(id, amount, status, invoice_type, due_date, created_at, paid_at))",
    )
    .order("created_at", { ascending: false })
    .limit(HISTORY_CAP);

  type RawRow = Omit<RawHistoryJob, "quote"> & {
    quotes: NonNullable<RawHistoryJob["quote"]>[];
  };
  const raw = (rows ?? []) as unknown as RawRow[];

  // One normalized row per job, then filter → search → sort. Totals are over
  // the full filtered+searched set; pagination only limits what's rendered.
  const allJobs = raw.map(({ quotes, ...rest }) =>
    normalizeHistoryJob({ ...rest, quote: quotes?.[0] ?? null }),
  );
  const counts = Object.fromEntries(
    JOBS_VIEWS.map(({ key }) => [key, filterByView(allJobs, key).length]),
  ) as Record<JobsView, number>;
  const filteredAndSearched = searchJobs(filterByView(allJobs, filter), query);
  const matched =
    filter === "needs-you" || filter === "with-customer"
      ? sortByUrgency(filteredAndSearched)
      : sortByRecency(filteredAndSearched);
  const visible = matched.slice(0, show);
  const hasMore = matched.length > visible.length;

  const empty = EMPTY_COPY[filter];

  const renderJobRow = (j: HistoryJob) => {
    // Under unpaid and overdue invoices this is what is outstanding, not what
    // the job is worth: see rowAmount.
    const shown = rowAmount(j);
    const yourMove = filter === "needs-you";
    const row = (
      <PipelineRow
        key={j.jobId}
        customerName={j.customerName}
        href={`/jobs/${j.jobId}`}
        descriptor={j.title}
        amount={shown > 0 ? shown : undefined}
        status={j.status}
        dateLabel={
          j.paidAt ? `paid ${formatRelative(j.paidAt)}` : `updated ${formatRelative(j.sortAt)}`
        }
        forcedStages={j.forcedStages}
        action={
          yourMove ? (
            <span className="text-sm font-semibold text-green">{needsYouActionLabel(j.situation)}</span>
          ) : undefined
        }
      />
    );
    if (j.situation !== "draft_quote" || j.bucket !== "in_progress") return row;
    return (
      <DraftRow key={j.jobId} jobId={j.jobId} label={j.customerName}>
        {row}
      </DraftRow>
    );
  };

  return (
    <div className="flex flex-1 flex-col">
      <FilterPersistence currentFilter={filter} />
      <AppHeader companyName={contractor.company_name} />
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-5 px-5 pb-8">
        <div className="flex items-center justify-between gap-3">
          <h1 className="display text-3xl">Jobs</h1>
          <Link href="/jobs/new" className={buttonClass("primary", "gap-2")}>
            <Plus aria-hidden className="h-5 w-5" strokeWidth={2.5} />
            New quote
          </Link>
        </div>

        {/* Search covers every job, not the tab you are on: a name is a name.
            Searching "Megan" from Done used to say "No completed jobs yet",
            from which a trade concludes the customer is not in the app. */}
        <form action="/jobs" method="get" className="relative">
          <input type="hidden" name="filter" value="all" />
          <Search
            aria-hidden
            className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-2"
          />
          <input
            type="search"
            name="q"
            defaultValue={query}
            placeholder="Search by customer or job"
            aria-label="Search jobs"
            enterKeyHint="search"
            className="h-14 w-full rounded-control border-2 border-line-control bg-canvas pl-12 pr-4 text-base text-ink"
          />
        </form>

        <nav aria-label="Filter jobs" className="-mx-5 overflow-x-auto px-5">
          <ul className="flex gap-2">
            {JOBS_VIEWS.map(({ key, label }) => {
              const active = key === filter && !query;
              return (
                <li key={key} className="shrink-0">
                  <Link
                    href={buildHref(key, "")}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex min-h-12 items-center gap-2 rounded-pill px-5 text-base font-semibold ${
                      active ? "bg-ink text-white" : "bg-surface text-ink"
                    }`}
                  >
                    {label}
                    {counts[key] > 0 && (
                      <span className={`text-sm tabular-nums ${active ? "text-white" : "text-ink-2"}`}>
                        {counts[key]}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        {filter === "archived" && (
          <Link
            href="/dashboard/archived-contracts"
            className="inline-flex min-h-12 items-center self-start text-base font-semibold text-green underline underline-offset-4"
          >
            Archived contracts
          </Link>
        )}

        {visible.length === 0 ? (
          query ? (
            <EmptyState
              title={`No jobs matching "${query}"`}
              description="Check the spelling, or clear the search to see everything."
              action={
                <Link href="/jobs?filter=all" className={buttonClass("secondary")}>
                  Clear search
                </Link>
              }
            />
          ) : (
            <EmptyState
              title={empty.title}
              description={empty.description}
              action={
                filter === "needs-you" ? (
                  <Link href="/jobs/new" className={buttonClass("primary")}>
                    Start a quote
                  </Link>
                ) : undefined
              }
            />
          )
        ) : (
          <div className="flex flex-col">{visible.map(renderJobRow)}</div>
        )}

        {hasMore && (
          <Link
            href={buildHref(filter, query, show + JOBS_PER_PAGE)}
            className={`${buttonClass("secondary")} self-center`}
          >
            Load more ({matched.length - visible.length} more)
          </Link>
        )}
      </main>
    </div>
  );
}
