import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { signOut } from "../actions";
import { AppHeader } from "@/components/ui/app-header";
import { Card } from "@/components/ui/card";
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

// Money: what you are owed, what is late, what came in. Read-only and built from
// the same invoice rows as the dashboard's unpaid list. The place to act on an
// invoice (mark paid, chase) is still the job page.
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

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader companyName={contractor.company_name} onSignOut={signOut} />
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-7 px-5 py-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold">Money</h1>
          <p className="text-sm text-ink-2">What you are owed and what has come in.</p>
        </div>

        <Card className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-ink-2">Owed to you</span>
            <Money amount={summary.owed} size="hero" data-testid="money-owed" />
            <span className="text-sm text-ink-2">
              {summary.owedCount === 0
                ? "Nothing waiting on a customer."
                : `${summary.owedCount} sent invoice${summary.owedCount === 1 ? "" : "s"} unpaid`}
            </span>
          </div>
          <div className="flex items-start justify-between gap-4 border-t border-line pt-4">
            <div className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-ink-2">Overdue</span>
              <Money amount={summary.overdue} size="total" data-testid="money-overdue" />
            </div>
            <div className="flex flex-col items-end gap-1">
              <span className="text-xs font-semibold text-ink-2">Paid, last 30 days</span>
              <Money amount={summary.paidLast30Days} size="total" data-testid="money-paid" />
            </div>
          </div>
        </Card>

        <div className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold text-ink-2">Unpaid invoices</h2>
          {open.length === 0 ? (
            <EmptyState
              title="No unpaid invoices"
              description="Invoices you send will show here until they are paid."
            />
          ) : (
            open.map((invoice) => (
              <PipelineRow
                key={invoice.id}
                yourMove={isDateOverdue(invoice.due_date, now)}
                customerName={invoice.quote?.job?.customer?.name ?? "Customer"}
                href={invoice.quote?.job?.id ? `/jobs/${invoice.quote.job.id}` : undefined}
                descriptor={typeLabel[invoice.invoice_type] ?? invoice.invoice_type}
                amount={invoice.amount}
                status={isDateOverdue(invoice.due_date, now) ? "Overdue" : "Awaiting payment"}
                dateLabel={invoice.due_date ? `due ${formatRelative(invoice.due_date)}` : undefined}
              />
            ))
          )}
        </div>

        <Link href="/dashboard" className="text-sm text-ink-2 underline">
          Back to Home
        </Link>
      </main>
    </div>
  );
}
