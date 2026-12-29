/** Throttling profiles. Fixed so results are comparable run to run. */
export const VIEWPORT = { width: 390, height: 844 } as const;
export const CPU_SLOWDOWN = 4;
export const THINK_TIME_MS = 600;

export type NetworkName = "fast4g" | "slow3g" | "offline";

// Lighthouse's own mobile numbers: "Fast 4G" is 1.6 Mbps down, 750 kbps up,
// 150 ms RTT; "Slow 3G" is 400 kbps both ways with 400 ms RTT.
export const NETWORKS: Record<
  NetworkName,
  { offline: boolean; latency: number; downloadThroughput: number; uploadThroughput: number }
> = {
  fast4g: { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 },
  slow3g: { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 },
  offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
};
