import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockSupabaseClient } from "../helpers/supabase";

const h = vi.hoisted(() => ({ user: null as { id: string } | null }));

const audio = (bytes: number): FormData => {
  const form = new FormData();
  form.append("audio", new Blob([new Uint8Array(bytes)], { type: "audio/webm" }), "chat.webm");
  return form;
};

const load = async (contractorRows: unknown[]) => {
  const { client } = mockSupabaseClient(contractorRows);
  const withAuth = Object.assign(client, {
    auth: { getUser: async () => ({ data: { user: h.user }, error: null }) },
  });
  vi.resetModules();
  vi.doMock("@/lib/supabase/server", () => ({ createClient: async () => withAuth }));
  vi.doMock("next/cache", () => ({ revalidatePath: () => {} }));
  return import("@/app/chat/actions");
};

describe("chat dictation (transcribeChatAudio)", () => {
  beforeEach(() => {
    h.user = null;
    vi.restoreAllMocks();
  });

  it("refuses a signed-out caller and never calls the transcription service", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const actions = await load([]);
    const result = await actions.transcribeChatAudio(audio(100));
    expect(result.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses a user with no contractor profile", async () => {
    h.user = { id: "u1" };
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const actions = await load([]);
    const result = await actions.transcribeChatAudio(audio(100));
    expect(result.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns the text for a signed-in contractor, and only the text", async () => {
    h.user = { id: "u1" };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ text: " quote Dave four hundred pounds " }), { status: 200 }),
    );
    const actions = await load([{ id: "c1" }]);
    expect(await actions.transcribeChatAudio(audio(2000))).toEqual({
      ok: true,
      text: "quote Dave four hundred pounds",
    });
  });

  it("says a too-long recording is too long, in plain words", async () => {
    h.user = { id: "u1" };
    const actions = await load([{ id: "c1" }]);
    const result = await actions.transcribeChatAudio(audio(950_000));
    expect(result).toEqual({
      ok: false,
      error: expect.stringMatching(/too long/i),
    });
  });

  it("says nothing was sent when transcription fails", async () => {
    h.user = { id: "u1" };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("nope", { status: 500 }));
    const actions = await load([{ id: "c1" }]);
    const result = await actions.transcribeChatAudio(audio(2000));
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/Nothing has been sent/) });
  });
});
