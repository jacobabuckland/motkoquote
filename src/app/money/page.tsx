import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { HeroBlock } from "@/components/ui/hero-block";
import { Monogram } from "@/components/ui/monogram";
import { MoneyPosition } from "../jobs/money-position";
import { EmptyState } from "@/components/ui/empty-state";
import { Money } from "@/components/ui/money";
import { PipelineRow } from "@/components/ui/pipeline-row";
import { formatRelative } from "@/lib/format";
import { isDateOverdue } from "@/lib/overdue";
import { requireContractor } from "@/lib/require-contractor";
import { summariseMoney, type MoneyInvoice } from "@/lib/money-summary";

type InvoiceRow = MoneyInvoice & {
  invoice_type: string;
  quote: { job: { id: string; customer: { name: string } | null } | null } | null;
};

// Outside the component: React's purity lint rejects a clock read during render.
const nowMs = (): number => Date.now();

const typeLabel: Record<string, string> = { deposit: "Deposit", final: "Final invoice" };

// Money: what you are owed, what is late, what came in. Read-only. The place to
// act on an invoice (mark paid, chase) is the job page, so every row goes there.
export default async function MoneyPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const contractor = await requireContractor<{ company_name: string }>(
    supabase,
    user.id,
    "company_name",
  );

  const { data } = await supabase
    .from("invoices")
    .select(
      "id, amount, status, invoice_type, due_date, paid_at, quote:quotes(job:jobs(id, customer:customers(name)))",
    )
    .in("status", ["sent", "paid"])
    .order("created_at", { ascending: false })
    .limit(200);

  const invoices = (data ?? []) as unknown as InvoiceRow[];
  const now = nowMs();
  const summary = summariseMoney(invoices, now);
  const open = invoices.filter((i) => i.status === "sent");
  const overdue = open.filter((i) => isDateOverdue(i.due_date, now));
  const upcoming = open.filter((i) => !isDateOverdue(i.due_date, now));
  const paid = invoices.filter((i) => i.status === "paid").slice(0, 10);

  const row = (invoice: InvoiceRow, late: boolean) => (
    <PipelineRow
      key={invoice.id}
      customerName={invoice.quote?.job?.customer?.name ?? "Customer"}
      href={invoice.quote?.job?.id ? `/jobs/${invoice.quote.job.id}` : undefined}
      descriptor={typeLabel[invoice.invoice_type] ?? invoice.invoice_type}
      amount={invoice.amount}
      status={late ? "Overdue" : invoice.status === "paid" ? "Paid" : "Awaiting payment"}
      dateLabel={
        invoice.status === "paid"
          ? invoice.paid_at
            ? `paid ${formatRelative(invoice.paid_at)}`
            : undefined
          : invoice.due_date
            ? `due ${formatRelative(invoice.due_date)}`
            : undefined
      }
      action={
        late && invoice.quote?.job?.id ? (
          // The reminder itself lives on the job page, with the chase history
          // it depends on: this takes you straight to it.
          <Link
            href={`/jobs/${invoice.quote.job.id}#job-actions`}
            className="relative z-10 inline-flex min-h-12 items-center text-base font-semibold text-red-ink underline underline-offset-4"
          >
            Chase the payment
          </Link>
        ) : undefined
      }
    />
  );

  return (
    <div className="flex flex-1 flex-col">
      <HeroBlock>
        <div className="mb-6 flex items-center justify-between gap-4">
          <h1 className="display text-lg">Money</h1>
          <Link href="/settings" aria-label="Settings" className="inline-flex h-12 w-12 items-center justify-center">
            <Monogram companyName={contractor.company_name} brandColor="#ffffff" size={40} />
          </Link>
        </div>
        <p className="text-base text-on-green-2">Owed to you</p>
        <Money amount={summary.owed} size="hero" data-testid="money-owed" />
        <p className="mt-1 text-base text-on-green-2">
          {summary.owedCount === 0
            ? "Nothing waiting on a customer."
            : `owed across ${summary.owedCount} invoice${summary.owedCount === 1 ? "" : "s"}`}
        </p>
      </HeroBlock>

      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-5 py-6">
        <dl className="grid grid-cols-2 gap-4">
          <div className="flex flex-col gap-1 rounded-xl bg-red-soft p-4">
            <dt className="text-sm font-semibold text-red-ink">Overdue</dt>
            <dd className="text-red-ink">
              <Money amount={summary.overdue} size="figure" data-testid="money-overdue" />
            </dd>
          </div>
          <div className="flex flex-col gap-1 rounded-xl bg-paid-soft p-4">
            <dt className="text-sm font-semibold text-paid">Paid, last 30 days</dt>
            <dd className="text-paid">
              <Money amount={summary.paidLast30Days} size="figure" data-testid="money-paid" />
            </dd>
          </div>
        </dl>

        {overdue.length > 0 && (
          <section className="flex flex-col gap-1" aria-labelledby="overdue-heading">
            <h2 id="overdue-heading" className="text-xl font-bold text-red-ink">
              Overdue
            </h2>
            {overdue.map((i) => row(i, true))}
          </section>
        )}

        <section className="flex flex-col gap-1" aria-labelledby="upcoming-heading">
          <h2 id="upcoming-heading" className="text-xl font-bold text-ink">
            Waiting to be paid
          </h2>
          {upcoming.length === 0 ? (
            <EmptyState
              title={overdue.length === 0 ? "No unpaid invoices" : "Nothing else is waiting"}
              description="Invoices you send will show here until they are paid."
            />
          ) : (
            upcoming.map((i) => row(i, false))
          )}
        </section>

        {paid.length > 0 && (
          <section className="flex flex-col gap-1" aria-labelledby="paid-heading">
            <h2 id="paid-heading" className="text-xl font-bold text-ink">
              Paid
            </h2>
            {paid.map((i) => row(i, false))}
          </section>
        )}

        {/* This period's position: collected, set aside for VAT, and so on. */}
        <section className="flex flex-col gap-3" aria-labelledby="position-heading">
          <h2 id="position-heading" className="text-xl font-bold text-ink">
            Where you stand
          </h2>
          <MoneyPosition />
        </section>

        <nav aria-label="More money" className="flex flex-col">
          {[
            { href: "/ledger/query", label: "Ask about your money" },
            { href: "/settings#payout-details", label: "Payouts" },
          ].map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="flex min-h-14 items-center justify-between border-b border-line text-lg font-semibold text-ink last:border-b-0"
            >
              {link.label}
              <ChevronRight aria-hidden className="h-5 w-5 text-ink-2" />
            </Link>
          ))}
        </nav>
      </main>
    </div>
  );
}
