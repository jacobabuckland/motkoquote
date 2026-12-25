import { isDateOverdue } from "@/lib/overdue";

// The Money tab's three figures, from invoice rows alone. Read-only: nothing
// here writes, and it adds no new definition of "owed" — an invoice is owed when
// it has been SENT and not paid, the same rule as the dashboard's unpaid list.
// A draft invoice is not owed because the customer has not been asked yet.

export type MoneyInvoice = {
  id: string;
  amount: number; // pounds
  status: string; // draft | sent | paid
  due_date: string | null;
  paid_at: string | null;
};

export type MoneySummary = {
  owed: number;
  overdue: number;
  paidLast30Days: number;
  owedCount: number;
  overdueCount: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const pennies = (pounds: number): number => Math.round(pounds * 100);

export const summariseMoney = (invoices: MoneyInvoice[], now: number): MoneySummary => {
  let owed = 0;
  let overdue = 0;
  let paid = 0;
  let owedCount = 0;
  let overdueCount = 0;
  for (const inv of invoices) {
    if (inv.status === "sent") {
      owed += pennies(inv.amount);
      owedCount += 1;
      if (isDateOverdue(inv.due_date, now)) {
        overdue += pennies(inv.amount);
        overdueCount += 1;
      }
    } else if (inv.status === "paid" && inv.paid_at) {
      const at = Date.parse(inv.paid_at);
      if (!Number.isNaN(at) && now - at >= 0 && now - at <= 30 * DAY_MS) paid += pennies(inv.amount);
    }
  }
  return {
    owed: owed / 100,
    overdue: overdue / 100,
    paidLast30Days: paid / 100,
    owedCount,
    overdueCount,
  };
};
