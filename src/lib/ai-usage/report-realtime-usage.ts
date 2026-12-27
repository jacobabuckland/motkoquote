"use client";

// Sends one Realtime `response.done` event's usage to the server, best effort.
//
// Fire and forget: no await, no error surfaced, `keepalive` so it survives the
// page closing at the end of a call. A failed report loses one cost estimate and
// nothing else — it must never reach the voice session. Sends the `usage` object
// and a job id only; never the event's output, which carries what was said.

export const reportRealtimeUsage = (
  event: unknown,
  context: { jobId?: string | null } = {},
): void => {
  try {
    const usage = (event as { response?: { usage?: unknown } } | null)?.response?.usage;
    if (!usage || typeof usage !== "object") return;
    void fetch("/api/ai-usage/realtime", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ feature: "voice_realtime", jobId: context.jobId ?? null, usage }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Reporting never interrupts a call.
  }
};
