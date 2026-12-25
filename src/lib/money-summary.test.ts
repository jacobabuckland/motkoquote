import { describe, expect, it } from "vitest";
import { summariseMoney, type MoneyInvoice } from "./money-summary";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const inv = (over: Partial<MoneyInvoice>): MoneyInvoice => ({
  id: "i",
  amount: 100,
  status: "sent",
  due_date: null,
  paid_at: null,
  ...over,
});

describe("summariseMoney", () => {
  it("counts only sent invoices as owed, never drafts", () => {
    const s = summariseMoney([inv({ amount: 250 }), inv({ status: "draft", amount: 999 })], NOW);
    expect(s.owed).toBe(250);
    expect(s.owedCount).toBe(1);
  });
  it("splits out what is overdue", () => {
    const s = summariseMoney(
      [inv({ amount: 100, due_date: "2026-12-01" }), inv({ amount: 50, due_date: "2027-01-10" })],
      NOW,
    );
    expect(s.owed).toBe(150);
    expect(s.overdue).toBe(100);
    expect(s.overdueCount).toBe(1);
  });
  it("sums paid invoices from the last 30 days only", () => {
    const s = summariseMoney(
      [
        inv({ status: "paid", amount: 40, paid_at: "2026-12-20T09:00:00Z" }),
        inv({ status: "paid", amount: 70, paid_at: "2026-10-01T09:00:00Z" }),
        inv({ status: "paid", amount: 5, paid_at: null }),
      ],
      NOW,
    );
    expect(s.paidLast30Days).toBe(40);
  });
  it("adds to the penny with no float drift", () => {
    const s = summariseMoney([inv({ amount: 0.1 }), inv({ amount: 0.2 })], NOW);
    expect(s.owed).toBe(0.3);
  });
});
