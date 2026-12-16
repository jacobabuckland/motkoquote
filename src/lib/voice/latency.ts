// VOICE-7: how long the contractor waits for Motko to start talking, measured
// from the server's speech_stopped to the next output_audio_buffer.started.

/** Nearest-rank percentile of a list of numbers, or null for an empty list. */
export const percentile = (values: number[], p: number): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? null;
};

export const summariseTurnLatency = (
  latenciesMs: number[],
): { count: number; p50: number | null; p90: number | null } => ({
  count: latenciesMs.length,
  p50: percentile(latenciesMs, 50),
  p90: percentile(latenciesMs, 90),
});

/** A turn latency is a plausible one: negative or absurd values are clock noise. */
export const isPlausibleLatency = (ms: number): boolean => ms >= 0 && ms < 60_000;
