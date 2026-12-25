import { describe, expect, it } from "vitest";
import { STALE_AFTER_MS, isStale, visibleMessages } from "./chat-freshness";
import type { ChatMessageView } from "@/lib/pa/service";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const msg = (id: string, agoMs: number, cards: ChatMessageView["cards"] = []): ChatMessageView => ({
  id,
  role: "assistant",
  content: id,
  cards,
  createdAt: new Date(NOW - agoMs).toISOString(),
});
const confirm = (state?: "pending" | "done"): ChatMessageView["cards"] => [
  {
    type: "confirm",
    threadId: "t",
    pendingActionId: "p",
    action: "send_quote" as const,
    expiresAt: "2026-12-26T00:00:00Z",
    title: "Send quote",
    summary: "s",
    confirmLabel: "Send",
    ...(state ? { state } : {}),
  },
];

describe("chat freshness", () => {
  it("is fresh within four hours and stale after", () => {
    expect(isStale([msg("a", STALE_AFTER_MS - 1000)], NOW)).toBe(false);
    expect(isStale([msg("a", STALE_AFTER_MS + 1000)], NOW)).toBe(true);
    expect(isStale([], NOW)).toBe(false);
  });
  it("hides an old conversation but keeps a confirm card awaiting an answer", () => {
    const old = [msg("a", STALE_AFTER_MS * 2), msg("b", STALE_AFTER_MS + 5000, confirm())];
    const { visible, hiddenCount } = visibleMessages(old, NOW, false);
    expect(visible.map((m) => m.id)).toEqual(["b"]);
    expect(hiddenCount).toBe(1);
  });
  it("does not keep a confirm card that has been answered", () => {
    const old = [msg("b", STALE_AFTER_MS + 5000, confirm("done"))];
    expect(visibleMessages(old, NOW, false).visible).toEqual([]);
  });
  it("shows everything when asked, or when the conversation is recent", () => {
    const old = [msg("a", STALE_AFTER_MS * 2)];
    expect(visibleMessages(old, NOW, true).visible).toHaveLength(1);
    expect(visibleMessages([msg("a", 1000)], NOW, false).visible).toHaveLength(1);
  });
});
