/**
 * The browser reports Realtime usage here. The trade comes from the session,
 * never the body; the model is the server's; the figure is an estimate.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createNextRequest } from "../helpers/next-request";

const record = vi.fn();

type Job = { id: string } | null;

const load = async (opts: {
  user: { id: string } | null;
  contractor: { id: string } | null;
  job?: Job;
}) => {
  vi.resetModules();
  record.mockClear();
  const eqs: unknown[][] = [];
  const supabase = {
    auth: { getUser: async () => ({ data: { user: opts.user } }) },
    from: (table: string) => {
      const chain = {
        select: () => chain,
        eq: (...a: unknown[]) => {
          eqs.push([table, ...a]);
          return chain;
        },
        maybeSingle: async () => ({
          data: table === "contractors" ? opts.contractor : (opts.job ?? null),
        }),
      };
      return chain;
    },
  };
  vi.doMock("@/lib/supabase/server", () => ({ createClient: async () => supabase }));
  vi.doMock("@/lib/ai-usage/record", () => ({ recordAiUsage: record }));
  const { POST } = await import("@/app/api/ai-usage/realtime/route");
  return { POST, eqs };
};

const post = (body: unknown) =>
  createNextRequest({
    method: "POST",
    url: "http://localhost:3000/api/ai-usage/realtime",
    body,
    headers: { "Content-Type": "application/json" },
  });

const USAGE = {
  input_tokens: 1000,
  output_tokens: 200,
  input_token_details: { text_tokens: 400, audio_tokens: 600, cached_tokens: 0 },
  output_token_details: { text_tokens: 50, audio_tokens: 150 },
};

describe("POST /api/ai-usage/realtime", () => {
  beforeEach(() => record.mockClear());

  it("refuses a caller who is not signed in", async () => {
    const { POST } = await load({ user: null, contractor: null });
    const res = await POST(post({ usage: USAGE }));
    expect(res.status).toBe(401);
    expect(record).not.toHaveBeenCalled();
  });

  it("records against the trade in the SESSION, whatever the body claims", async () => {
    const { POST } = await load({ user: { id: "u1" }, contractor: { id: "c-real" } });
    const res = await POST(
      post({ usage: USAGE, contractorId: "c-someone-else", model: "gpt-4o", provider: "anthropic" }),
    );
    expect(res.status).toBe(204);
    expect(record).toHaveBeenCalledTimes(1);
    const arg = record.mock.calls[0]![0];
    expect(arg.contractorId).toBe("c-real");
    expect(arg.model).toBe("gpt-realtime-mini-2025-12-15");
    expect(arg.provider).toBe("openai");
    expect(arg.source).toBe("client_estimate");
    expect(arg.usage.inputAudio).toBe(600);
  });

  it("keeps a job id only when it is this trade's own", async () => {
    const jobId = "7d2b7a3e-1c2f-4a0e-9b7a-2f3d5a6b7c8d";
    const own = await load({
      user: { id: "u1" },
      contractor: { id: "c1" },
      job: { id: jobId },
    });
    await own.POST(post({ usage: USAGE, jobId }));
    expect(record.mock.calls[0]![0].jobId).toBe(jobId);
    // The lookup is scoped to the trade, not just the id.
    expect(own.eqs).toContainEqual(["jobs", "contractor_id", "c1"]);

    const other = await load({ user: { id: "u1" }, contractor: { id: "c1" }, job: null });
    await other.POST(post({ usage: USAGE, jobId }));
    expect(record.mock.calls[0]![0].jobId).toBeNull();
  });

  it("answers 204 and records nothing for a body it cannot use", async () => {
    const { POST } = await load({ user: { id: "u1" }, contractor: { id: "c1" } });
    expect((await POST(post({ usage: { input_tokens: -1 } }))).status).toBe(204);
    expect((await POST(post({ usage: { input_tokens: 9_999_999_999 } }))).status).toBe(204);
    expect((await POST(post({}))).status).toBe(204);
    expect(record).not.toHaveBeenCalled();
  });
});
