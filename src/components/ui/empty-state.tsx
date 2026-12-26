import type { ReactNode } from "react";

// An empty state is an invitation: it says what will appear here and what to do
// next. Left-aligned, on a quiet surface.
export const EmptyState = ({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) => (
  <div className="flex flex-col items-start gap-1.5 rounded-card bg-surface px-5 py-6">
    <p className="text-lg font-bold text-ink">{title}</p>
    {description && (
      <p className="max-w-prose text-base text-ink-2">{description}</p>
    )}
    {action && <div className="mt-1.5">{action}</div>}
  </div>
);
