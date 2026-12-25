import type { ChatMessageView } from "@/lib/pa/service";

// Home opens on a fresh view when the conversation has gone quiet. A confirm
// card still waiting for an answer always stays visible: hiding it would hide a
// decision the trade has not made.
export const STALE_AFTER_MS = 4 * 60 * 60 * 1000;

export const isStale = (messages: ChatMessageView[], nowMs: number): boolean => {
  const last = messages[messages.length - 1];
  if (!last) return false;
  const at = Date.parse(last.createdAt);
  // A local, not-yet-stored message has no usable timestamp: it is current.
  if (Number.isNaN(at)) return false;
  return nowMs - at > STALE_AFTER_MS;
};

const awaitsAnswer = (message: ChatMessageView): boolean =>
  message.cards.some((card) => card.type === "confirm" && (card.state ?? "pending") === "pending");

export const visibleMessages = (
  messages: ChatMessageView[],
  nowMs: number,
  showEarlier: boolean,
): { visible: ChatMessageView[]; hiddenCount: number } => {
  if (showEarlier || !isStale(messages, nowMs)) return { visible: messages, hiddenCount: 0 };
  const visible = messages.filter(awaitsAnswer);
  return { visible, hiddenCount: messages.length - visible.length };
};
