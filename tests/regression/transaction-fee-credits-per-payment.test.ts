/**
 * Transaction-fee-only pricing: one free credit, used per Pay by Bank payment.
 *
 * Decisions 4 and 5 (Jacob, 26 Dec 2026):
 *   - a new trade gets ONE free credit, which waives the whole Motko fee on ONE
 *     Pay by Bank payment;
 *   - only a Pay by Bank payment uses it. Cash, cheque and ordinary bank
 *     transfer carry no fee and use no credit;
 *   - existing balances are honoured and never reduced.
 *
 * The settlement path is driven against an in-memory fake so the rows written
 * (invoice fee columns, job totals, ledger, cache) are asserted directly.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/notify-contractor", () => ({
  notifyContractorOfCustomerAction: vi.fn(),
}));

import { settlePaidJob } from "@/lib/settle-paid-job";
import { FREE_JOB_ALLOWANCE, motkoFeePennies } from "@/lib/motko-fee";
import { computeFreeJobsCorrections } from "@/lib/reconcile-free-jobs";

type Row = Record<string, unknown>;
type Db = Record<string, Row[]>;
type Filter = { op: string; col: string; val: unknown };

class Builder {
  private filters: Filter[] = [];
  private mode: "select" | "update" | "insert" = "select";
  private payload: Row | null = null;
  private counting = false;
  constructor(
    private db: Db,
    private table: string,
  ) {}
  select(_cols?: string, opts?: { count?: string }) {
    if (opts?.count) this.counting = true;
    return this;
  }
  update(p: Row) {
    this.mode = "update";
    this.payload = p;
    return this;
  }
  insert(p: Row) {
    this.mode = "insert";
    this.payload = p;
    return this;
  }
  eq(col: string, val: unknown) {
    this.filters.push({ op: "eq", col, val });
    return this;
  }
  neq(col: string, val: unknown) {
    this.filters.push({ op: "neq", col, val });
    return this;
  }
  is(col: string, val: unknown) {
    this.filters.push({ op: "is", col, val });
    return this;
  }
  in(col: string, val: unknown[]) {
    this.filters.push({ op: "in", col, val });
    return this;
  }
  not(col: string, _sub: string, val: unknown) {
    this.filters.push({ op: "not", col, val });
    return this;
  }
  private match(r: Row) {
    return this.filters.every((f) => {
      const v = r[f.col] ?? null;
      if (f.op === "eq") return v === f.val;
      if (f.op === "neq") return v !== f.val;
      if (f.op === "is") return v === f.val;
      if (f.op === "in") return (f.val as unknown[]).includes(v);
      return v !== f.val;
    });
  }
  private rows() {
    return (this.db[this.table] ??= []);
  }
  private run(): { data: Row[] | null; count?: number; error?: { code: string } } {
    if (this.mode === "insert") {
      const p = this.payload!;
      // The unique index on a credit used for one invoice.
      if (
        this.table === "credit_events" &&
        p.reason === "job_consumed" &&
        p.related_invoice_id &&
        this.rows().some(
          (r) => r.reason === "job_consumed" && r.related_invoice_id === p.related_invoice_id,
        )
      ) {
        return { data: null, error: { code: "23505" } };
      }
      this.rows().push({ ...p });
      return { data: null };
    }
    const matched = this.rows().filter((r) => this.match(r));
    if (this.mode === "update") for (const r of matched) Object.assign(r, this.payload);
    if (this.counting) return { data: null, count: matched.length };
    return { data: matched };
  }
  maybeSingle() {
    const r = this.run();
    return Promise.resolve({ data: r.data?.[0] ?? null, error: null });
  }
  single() {
    return this.maybeSingle();
  }
  then<T>(resolve: (v: ReturnType<Builder["run"]>) => T) {
    return Promise.resolve(this.run()).then(resolve);
  }
}

const admin = (db: Db) =>
  ({
    from: (t: string) => new Builder(db, t),
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === "increment_free_jobs_remaining") {
        const row = (db.contractors ??= []).find((c) => c.id === args.p_id);
        if (row) row.free_jobs_remaining = (row.free_jobs_remaining as number) + (args.p_delta as number);
      }
      return { data: null, error: null };
    },
  }) as never;

const TRADE = "trade-1";
const JOB = "job-1";

// One job, one quote, several invoices (stages). `net` is the whole job's net.
const makeDb = (o: { credits: number; stages: { id: string; type?: string }[]; net: number }): Db => ({
  quotes: [{ id: "q-1", job_id: JOB }],
  invoices: o.stages.map((s) => ({
    id: s.id,
    quote_id: "q-1",
    status: "sent",
    invoice_type: s.type ?? "final",
    amount: o.net / o.stages.length,
    fee_amount_pennies: null,
    quote: {
      total: o.net,
      line_items_json: [
        {
          description: "Work",
          category: "labour",
          quantity: 1,
          unit: "job",
          unit_price: o.net,
          multiplier: 1,
          people_count: 1,
          overtime: false,
          assumed: false,
        },
      ],
      job: { id: JOB, contractor_id: TRADE, customer: { name: "Alex" } },
    },
  })),
  jobs: [{ id: JOB, contractor_id: TRADE, paid_at: null }],
  contractors: [{ id: TRADE, free_jobs_remaining: o.credits, activated_referral_count: 0 }],
  referrals: [],
  credit_events: [],
  payment_stages: [],
});

const balance = (db: Db) => db.contractors[0]!.free_jobs_remaining;
const used = (db: Db) => db.credit_events.filter((e) => e.reason === "job_consumed");

// A Pay by Bank payment as the Stripe webhook reports it.
const bank = (db: Db, invoiceId: string, tookPennies: number, waivedByCredit: boolean, full = tookPennies) =>
  settlePaidJob(admin(db), {
    invoiceId,
    source: "stripe_webhook",
    paymentMethod: "stripe_bank",
    paymentProviderRef: `pi_${invoiceId}`,
    feeCollectedAtSource: tookPennies > 0,
    feeCollectedAtSourcePennies: tookPennies,
    feeWaivedByCredit: waivedByCredit,
    feeFullPennies: full,
  });

const cash = (db: Db, invoiceId: string) =>
  settlePaidJob(admin(db), {
    invoiceId,
    source: "manual",
    paymentMethod: "cash",
  });

describe("a new trade gets one credit", () => {
  it("is one, from one constant", () => {
    expect(FREE_JOB_ALLOWANCE).toBe(1);
  });

  it("the first Pay by Bank payment is free and the second is charged", async () => {
    const first = makeDb({ credits: 1, stages: [{ id: "i1" }], net: 50_000 });
    await bank(first, "i1", 0, true, motkoFeePennies(50_000, 0));
    expect(balance(first)).toBe(0);
    expect(used(first)).toHaveLength(1);
    expect(first.jobs[0]!.fee_amount_pennies).toBe(0);
    expect(first.jobs[0]!.fee_waived_reason).toBe("free_allowance");

    // A second job: balance is now 0, so Stripe is asked to take the fee.
    const second = makeDb({ credits: 0, stages: [{ id: "i2" }], net: 50_000 });
    await bank(second, "i2", 535, false);
    expect(balance(second)).toBe(0);
    expect(used(second)).toHaveLength(0);
    expect(second.jobs[0]!.fee_amount_pennies).toBe(535);
    expect(second.jobs[0]!.fee_status).toBe("collected");
  });
});

describe("only a Pay by Bank payment uses a credit", () => {
  it("a cash job carries no fee and leaves the balance alone", async () => {
    const db = makeDb({ credits: 1, stages: [{ id: "i1" }], net: 50_000 });
    await cash(db, "i1");
    expect(balance(db)).toBe(1);
    expect(used(db)).toHaveLength(0);
    expect(db.jobs[0]!.fee_amount_pennies ?? 0).toBe(0);
  });

  it("a cash deposit then a Pay by Bank final: the final is waived, and exactly one credit goes", async () => {
    const db = makeDb({
      credits: 1,
      stages: [
        { id: "dep", type: "deposit" },
        { id: "fin", type: "final" },
      ],
      net: 100_000,
    });
    await cash(db, "dep");
    expect(balance(db)).toBe(1);

    await bank(db, "fin", 0, true, 1_030);
    expect(balance(db)).toBe(0);
    expect(used(db)).toHaveLength(1);
    expect(used(db)[0]!.related_invoice_id).toBe("fin");
    expect(db.jobs[0]!.fee_amount_pennies).toBe(0);
    expect(db.jobs[0]!.fee_waived_amount_pennies).toBe(1_030);
  });
});

describe("a three-stage Pay by Bank job with one credit", () => {
  it("waives the first payment only, charges the other two, and the job total is what Stripe took", async () => {
    const db = makeDb({
      credits: 1,
      stages: [{ id: "s1", type: "deposit" }, { id: "s2", type: "interim" }, { id: "s3" }],
      net: 300_000,
    });
    await bank(db, "s1", 0, true, 1_030);
    await bank(db, "s2", 1_030, false);
    await bank(db, "s3", 1_030, false);

    expect(used(db)).toHaveLength(1);
    expect(balance(db)).toBe(0);
    // Each payment records its own fee…
    expect(db.invoices.map((i) => i.fee_amount_pennies)).toEqual([0, 1_030, 1_030]);
    // …and the job's total is their sum, not the first payment's.
    expect(db.jobs[0]!.fee_amount_pennies).toBe(2_060);
    expect(db.jobs[0]!.fee_status).toBe("collected");
  });

  it("a later stage is not marked waived when no credit paid for it", async () => {
    const db = makeDb({ credits: 0, stages: [{ id: "s1" }, { id: "s2" }], net: 100_000 });
    await bank(db, "s1", 1_030, false);
    await bank(db, "s2", 0, false); // fee too small to carry: not a credit
    expect(used(db)).toHaveLength(0);
    expect(db.invoices[1]!.fee_waived_reason).toBeNull();
  });
});

describe("a webhook delivered twice", () => {
  it("settles the fee once and uses one credit", async () => {
    const db = makeDb({ credits: 1, stages: [{ id: "i1" }], net: 50_000 });
    await bank(db, "i1", 0, true, 535);
    await bank(db, "i1", 0, true, 535);
    expect(used(db)).toHaveLength(1);
    expect(balance(db)).toBe(0);
  });

  it("a duplicate ledger insert for the same invoice does not take a second credit", async () => {
    const db = makeDb({ credits: 1, stages: [{ id: "i1" }], net: 50_000 });
    // The row from the delivery that landed first, whose cache change has been made.
    db.credit_events.push({
      contractor_id: TRADE,
      delta: -1,
      reason: "job_consumed",
      related_invoice_id: "i1",
    });
    db.contractors[0]!.free_jobs_remaining = 0;
    await bank(db, "i1", 0, true, 535);
    expect(used(db)).toHaveLength(1);
    expect(balance(db)).toBe(0);
  });

  it("a charged payment delivered twice records the fee once", async () => {
    const db = makeDb({ credits: 0, stages: [{ id: "i1" }], net: 50_000 });
    await bank(db, "i1", 535, false);
    await bank(db, "i1", 535, false);
    expect(db.jobs[0]!.fee_amount_pennies).toBe(535);
  });
});

describe("existing balances are never reduced", () => {
  it("a trade holding seven credits still holds seven after the nightly reconcile", () => {
    const events = [{ contractor_id: TRADE, delta: 7 }];
    expect(computeFreeJobsCorrections(events, [{ id: TRADE, free_jobs_remaining: 7 }])).toEqual([]);
  });

  it("using one credit leaves six", async () => {
    const db = makeDb({ credits: 7, stages: [{ id: "i1" }], net: 50_000 });
    db.credit_events.push({ contractor_id: TRADE, delta: 7, reason: "signup_grant" });
    await bank(db, "i1", 0, true, 535);
    expect(balance(db)).toBe(6);
  });
});

describe("the PaymentIntent says whether a credit waived its fee", () => {
  const create = vi.fn(
    async (params: Stripe.PaymentIntentCreateParams) =>
      ({ id: "pi", client_secret: "cs", ...params }) as unknown as Stripe.PaymentIntent,
  );

  beforeEach(() => {
    create.mockClear();
    vi.resetModules();
    vi.doMock("@/lib/stripe-client", () => ({
      getStripeClient: () => ({ paymentIntents: { create } }),
    }));
  });

  const make = async (jobValuePennies: number, freeJobsRemaining: number) => {
    const { createStripePayment } = await import("@/lib/stripe-payments");
    const result = await createStripePayment({
      invoiceId: "inv",
      jobId: "job",
      contractorId: TRADE,
      jobValuePennies,
      connectedAccountId: "acct",
      freeJobsRemaining,
    });
    const params = create.mock.calls[0]![0];
    return { result, params };
  };

  it("a credit waives the whole fee and says so", async () => {
    const { result, params } = await make(200_000, 1);
    expect(result.applicationFeePennies).toBe(0);
    expect("application_fee_amount" in params).toBe(false);
    expect(params.metadata?.motko_fee_waiver).toBe("free_credit");
    expect(params.metadata?.motko_fee_full_pennies).toBe("2020");
  });

  it("with no credit the £2,000 payment carries a £20.20 application fee", async () => {
    const { params } = await make(200_000, 0);
    expect(params.application_fee_amount).toBe(2_020);
    expect(params.metadata?.motko_fee_waiver).toBe("none");
  });

  it("a payment too small to carry the fee takes none and does NOT use the credit", async () => {
    const { result, params } = await make(30, 1);
    expect(result.applicationFeePennies).toBe(0);
    expect(params.metadata?.motko_fee_waiver).toBe("none");
  });
});
