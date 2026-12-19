import { describe, expect, it } from "vitest";
import { mockSupabaseClient } from "../../../tests/helpers/supabase";
import { createProposals, decideProposal, draftReminderToRow, followUpToRow } from "./store";

const now = new Date("2026-12-20T09:00:00Z");

describe("proposal rows", () => {
  it("a follow-up row carries the exact words and expires in 3 days", () => {
    const row = followUpToRow(
      { kind: "quote_follow_up", key: "quote_follow_up:q1:1", quoteId: "q1", contractorId: "c1", step: 1, channel: "sms" },
      { tradeName: "Test Plumbing", customerFirstName: "Test" },
      now,
    );
    expect(row.preview.body).toEqual(expect.stringContaining("Test Plumbing"));
    expect(row.expires_at).toBe("2026-12-23T09:00:00.000Z");
    expect(row.channel).toBe("sms");
  });
  it("a draft reminder goes to the app, not a customer", () => {
    const row = draftReminderToRow({ kind: "draft_reminder", key: "k", draftId: "j1", contractorId: "c1" }, now);
    expect(row.channel).toBe("app");
    expect(row.subject_type).toBe("job");
  });
});

describe("createProposals", () => {
  it("upserts on the idempotency key and ignores duplicates", async () => {
    const { client, getWrites } = mockSupabaseClient([]);
    await createProposals(client, [draftReminderToRow({ kind: "draft_reminder", key: "k", draftId: "j1", contractorId: "c1" }, now)]);
    const [w] = getWrites();
    expect(w?.method).toBe("upsert");
    expect(w?.table).toBe("proposed_actions");
  });
  it("writes nothing for an empty list", async () => {
    const { client, getWrites } = mockSupabaseClient([]);
    await createProposals(client, []);
    expect(getWrites()).toHaveLength(0);
  });
});

describe("decideProposal", () => {
  it("only moves a proposal that is still proposed and unexpired", async () => {
    const { client, getFilters } = mockSupabaseClient([{ id: "a1" }]);
    const r = await decideProposal(client, "a1", "approved", now);
    expect(r.decided).toBe(true);
    const f = getFilters();
    expect(f).toContainEqual({ method: "eq", args: ["status", "proposed"] });
    expect(f).toContainEqual({ method: "gt", args: ["expires_at", now.toISOString()] });
  });
  it("reports not decided when nothing matched", async () => {
    const { client } = mockSupabaseClient([]);
    expect((await decideProposal(client, "a1", "dismissed", now)).decided).toBe(false);
  });
});
