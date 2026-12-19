import { describe, expect, it } from "vitest";
import { mockSupabaseClient } from "../../../tests/helpers/supabase";
import { followUpChannel, planRun } from "./plan-run";

const CONTRACTOR = "11111111-1111-4111-8111-111111111111";
const now = new Date("2026-12-20T09:00:00Z");
const quote = {
  id: "q1",
  sent_at: "2026-12-17T08:30:00Z",
  accepted_at: null,
  declined_at: null,
  status: "sent",
  job: {
    contractor_id: CONTRACTOR,
    archived_at: null,
    customer: { name: "Test Customer", contact: { phone: "07000000000" } },
    contractor: { company_name: "Test Plumbing" },
  },
};

describe("followUpChannel", () => {
  it("texts when there is a number and no opt-out, else emails, else nothing", () => {
    expect(followUpChannel({ phone: "07000000000" })).toBe("sms");
    expect(followUpChannel({ phone: "07000000000", sms_opt_out: true, email: "test@example.com" })).toBe("email");
    expect(followUpChannel({ phone: "07000000000", sms_opt_out: true })).toBeNull();
    expect(followUpChannel(null)).toBeNull();
  });
});

describe("planRun", () => {
  it("writes nothing for a contractor who is not on the allowlist", async () => {
    const { client, getWrites } = mockSupabaseClient([quote]);
    const r = await planRun(client, now, {});
    expect(r.proposed).toBe(0);
    expect(getWrites()).toHaveLength(0);
  });

  it("proposes a day-3 follow-up for an allowlisted contractor", async () => {
    const { client, getWrites } = mockSupabaseClient([quote]);
    const r = await planRun(client, now, { MOTKO_AUTOMATION_SEND_CONTRACTOR_IDS: CONTRACTOR });
    expect(r.error).toBeNull();
    const writes = getWrites().filter((w) => w.table === "proposed_actions");
    expect(writes).toHaveLength(1);
    const payload = writes[0]?.payload as { kind: string; idempotency_key: string; channel: string }[];
    expect(payload[0]).toMatchObject({ kind: "quote_follow_up", idempotency_key: "quote_follow_up:q1:1", channel: "sms" });
  });
});
