import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockSupabaseClient } from "../helpers/supabase";

const ID = "22222222-2222-4222-8222-222222222222";

const load = async (rows: unknown[], user: { id: string } | null) => {
  const { client, getFilters, getWrites } = mockSupabaseClient(rows);
  (client as unknown as { auth: unknown }).auth = { getUser: async () => ({ data: { user } }) };
  vi.resetModules();
  vi.doMock("@/lib/supabase/server", () => ({ createClient: async () => client }));
  vi.doMock("next/cache", () => ({ revalidatePath: () => {} }));
  const mod = await import("@/app/proposals/actions");
  return { mod, getFilters, getWrites };
};

describe("decideProposalAction", () => {
  beforeEach(() => vi.resetModules());

  it("approves a live proposal for a signed-in user", async () => {
    const { mod, getWrites } = await load([{ id: ID }], { id: "u1" });
    expect(await mod.decideProposalAction(ID, "approved")).toEqual({ ok: true });
    expect(getWrites()[0]?.payload).toMatchObject({ status: "approved" });
  });

  it("refuses when signed out, writing nothing", async () => {
    const { mod, getWrites } = await load([{ id: ID }], null);
    expect((await mod.decideProposalAction(ID, "approved")).ok).toBe(false);
    expect(getWrites()).toHaveLength(0);
  });

  it("reports an already-decided or expired proposal", async () => {
    const { mod } = await load([], { id: "u1" });
    const r = await mod.decideProposalAction(ID, "dismissed");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/already/);
  });

  it("rejects an id that is not a uuid before touching the database", async () => {
    const { mod, getWrites } = await load([{ id: ID }], { id: "u1" });
    expect((await mod.decideProposalAction("nope", "approved")).ok).toBe(false);
    expect(getWrites()).toHaveLength(0);
  });
});
