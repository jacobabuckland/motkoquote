import { beforeEach, describe, expect, it, vi } from "vitest";

// VOICE-10 (spike): the server half of talk-first capture. The page is a URL
// with no link to it, so the gate has to be here: no voice_v2, no recording.

const h = vi.hoisted(() => {
  const state: { voiceV2: boolean; inserted: Array<Record<string, unknown>>; updated: Array<Record<string, unknown>> } =
    { voiceV2: false, inserted: [], updated: [] };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u-1" } } }) },
    from: (table: string) => {
      let selected = "";
      let isUpdate = false;
      const b: Record<string, unknown> = {};
      b.select = (cols?: string) => {
        selected = cols ?? "";
        return b;
      };
      b.eq = () => b;
      b.insert = (row: Record<string, unknown>) => {
        state.inserted.push({ table, ...row });
        return b;
      };
      b.update = (row: Record<string, unknown>) => {
        isUpdate = true;
        state.updated.push({ table, ...row });
        return b;
      };
      const row = () => {
        if (table === "contractors" && selected === "voice_v2") {
          return { data: { voice_v2: state.voiceV2 }, error: null };
        }
        if (table === "contractors") return { data: { id: "c-1" }, error: null };
        return { data: { id: "job-1" }, error: null };
      };
      b.single = () => Promise.resolve(row());
      b.maybeSingle = () =>
        Promise.resolve(table === "subscription_projection" ? { data: null, error: null } : row());
      b.then = (resolve: (v: unknown) => void) => resolve({ data: isUpdate ? null : [], error: null });
      return b;
    },
  };
  const track = vi.fn<(event?: string, props?: Record<string, unknown>) => Promise<void>>(async () => {});
  const extractSowFromTranscript = vi.fn<(transcript?: string) => Promise<unknown>>(async () => ({
    job_type: "bathroom",
  }));
  return { state, client, track, extractSowFromTranscript };
});

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }));
vi.mock("@/lib/knowledge", () => ({ findSimilarPastJobs: vi.fn(), syncQuoteKnowledge: vi.fn() }));
vi.mock("@/lib/embeddings", () => ({ embedText: vi.fn() }));
vi.mock("@/lib/realtime", () => ({ createRealtimeClientSecret: async () => "secret" }));
vi.mock("@/lib/materials", () => ({ rememberMaterialPrices: vi.fn(), findKnownMaterialPrices: vi.fn() }));
vi.mock("@/lib/claude", () => ({ generateSowNarrative: vi.fn(), draftQuoteLineItems: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: h.track, logError: vi.fn(async () => {}) }));
vi.mock("@/lib/voice/talk-first/extract", () => ({
  extractSowFromTranscript: h.extractSowFromTranscript,
}));

import {
  extractTalkFirstJob,
  startTalkFirstCapture,
  transcribeTalkFirstAudio,
} from "@/app/jobs/actions";

const JOB = "6f1c2f3e-5a56-4d5e-9f6e-3d1e6d6a0a11";

describe("talk-first is gated on voice_v2", () => {
  beforeEach(() => {
    h.state.voiceV2 = false;
    h.state.inserted = [];
    h.state.updated = [];
    h.track.mockClear();
    h.extractSowFromTranscript.mockClear();
  });

  it("refuses to start without the flag, and creates nothing", async () => {
    await expect(startTalkFirstCapture()).rejects.toThrow(/not enabled/);
    expect(h.state.inserted).toEqual([]);
    expect(h.track).not.toHaveBeenCalled();
  });

  it("refuses to transcribe without the flag", async () => {
    const form = new FormData();
    form.append("audio", new Blob(["x"]), "talk-first.webm");
    await expect(transcribeTalkFirstAudio(form)).rejects.toThrow(/not enabled/);
  });

  it("refuses to extract without the flag, and never calls the model", async () => {
    await expect(extractTalkFirstJob({ jobId: JOB, transcript: "a bathroom" })).rejects.toThrow(
      /not enabled/,
    );
    expect(h.extractSowFromTranscript).not.toHaveBeenCalled();
  });

  it("with the flag on, makes the job and says which variant started", async () => {
    h.state.voiceV2 = true;
    const { jobId } = await startTalkFirstCapture();

    expect(jobId).toBe("job-1");
    expect(h.state.inserted).toContainEqual(
      expect.objectContaining({ table: "jobs", contractor_id: "c-1", status: "sow_in_progress" }),
    );
    expect(h.track).toHaveBeenCalledWith("voice_session_started", {
      run_id: "job-1",
      job_id: "job-1",
      variant: "v2-talk",
    });
  });

  it("with the flag on, extraction is saved onto the job with the transcript", async () => {
    h.state.voiceV2 = true;
    const { sowState } = await extractTalkFirstJob({ jobId: JOB, transcript: "a bathroom refit" });

    expect(h.extractSowFromTranscript).toHaveBeenCalledWith(
      "a bathroom refit",
      expect.objectContaining({ contractorId: expect.any(String) }),
    );
    expect(sowState).toEqual({ job_type: "bathroom" });
    expect(h.state.updated).toContainEqual(
      expect.objectContaining({ table: "jobs", sow_json: { job_type: "bathroom" }, transcript: "a bathroom refit" }),
    );
  });

  it("rejects an empty recording and an oversized one before any network call", async () => {
    h.state.voiceV2 = true;
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const empty = new FormData();
    empty.append("audio", new Blob([]), "talk-first.webm");
    await expect(transcribeTalkFirstAudio(empty)).rejects.toThrow(/No audio/);

    const huge = new FormData();
    huge.append("audio", new Blob([new Uint8Array(900_001)]), "talk-first.webm");
    await expect(transcribeTalkFirstAudio(huge)).rejects.toThrow(/too long/);

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
