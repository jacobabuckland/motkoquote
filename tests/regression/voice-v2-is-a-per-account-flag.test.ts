import { beforeEach, describe, expect, it, vi } from "vitest";

// VOICE-0: the flag is per account, defaults off, and is visible on the
// session-start event. A missing column (migration not yet applied) must read
// as "off", never as a failed voice session.

const h = vi.hoisted(() => {
  const state: { voiceV2: boolean | null; readError: string | null } = {
    voiceV2: null,
    readError: null,
  };
  const contractor = { id: "c-1", trade: "Plumber", first_name: "Test", day_rate: null };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u-1" } } }) },
    from: (table: string) => {
      let selected = "";
      const b: Record<string, unknown> = {};
      b.select = (cols?: string) => {
        selected = cols ?? "";
        return b;
      };
      b.eq = () => b;
      b.insert = () => b;
      const row = () => {
        if (table === "contractors" && selected === "voice_v2") {
          return state.readError
            ? { data: null, error: { message: state.readError } }
            : { data: { voice_v2: state.voiceV2 }, error: null };
        }
        return { data: table === "contractors" ? contractor : { id: "job-1" }, error: null };
      };
      b.single = () => Promise.resolve(row());
      b.maybeSingle = () =>
        Promise.resolve(table === "subscription_projection" ? { data: null, error: null } : row());
      // team_members / jobs count reads are awaited as the builder itself
      b.then = (resolve: (v: unknown) => void) => resolve({ data: [], count: 0, error: null });
      return b;
    },
  };
  const track = vi.fn<(event?: string, props?: Record<string, unknown>) => Promise<void>>(
    async () => {},
  );
  return { state, client, track };
});

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }));
vi.mock("@/lib/knowledge", () => ({ findSimilarPastJobs: vi.fn(), syncQuoteKnowledge: vi.fn() }));
vi.mock("@/lib/embeddings", () => ({ embedText: vi.fn() }));
vi.mock("@/lib/realtime", () => ({ createRealtimeClientSecret: async () => "secret" }));
vi.mock("@/lib/materials", () => ({ rememberMaterialPrices: vi.fn(), findKnownMaterialPrices: vi.fn() }));
vi.mock("@/lib/claude", () => ({ generateSowNarrative: vi.fn(), draftQuoteLineItems: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: h.track, logError: vi.fn(async () => {}) }));

import { createRealtimeSession } from "@/app/jobs/actions";

const startedProps = () => {
  const call = h.track.mock.calls.find((c) => c[0] === "voice_session_started");
  return call?.[1];
};

describe("voice v2 flag", () => {
  beforeEach(() => {
    h.state.voiceV2 = null;
    h.state.readError = null;
    h.track.mockClear();
  });

  it("is v1 when the flag is false", async () => {
    h.state.voiceV2 = false;
    const result = await createRealtimeSession();
    expect(result.variant).toBe("v1");
    expect(startedProps()?.variant).toBe("v1");
  });

  it("is v2 when the account has it on, on the result and on voice_session_started", async () => {
    h.state.voiceV2 = true;
    const result = await createRealtimeSession();
    expect(result.variant).toBe("v2");
    expect(startedProps()?.variant).toBe("v2");
  });

  it("falls back to v1 when the column does not exist yet", async () => {
    h.state.readError = 'column "voice_v2" does not exist';
    const result = await createRealtimeSession();
    expect(result.variant).toBe("v1");
    expect(result.jobId).toBe("job-1");
  });

  it("treats null as off", async () => {
    h.state.voiceV2 = null;
    expect((await createRealtimeSession()).variant).toBe("v1");
  });
});
