import type { ReactNode } from "react";

type Tone = "neutral" | "success" | "warning" | "error";

const toneClasses: Record<Tone, string> = {
  neutral: "bg-surface text-ink-2",
  success: "bg-paid-soft text-paid",
  warning: "bg-hivis-soft text-ink",
  error: "bg-red-soft text-red",
};

export const Badge = ({
  tone = "neutral",
  children,
}: {
  tone?: Tone;
  children: ReactNode;
}) => (
  <span
    className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${toneClasses[tone]}`}
  >
    {children}
  </span>
);
