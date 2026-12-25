"use client";

import Link from "next/link";
import { Monogram } from "./monogram";

type Props = {
  companyName: string;
  /** Kept for callers that pass it; Sign out now lives in Settings. */
  onSignOut?: () => void;
  brandColor?: string;
};

// The slim top bar for screens that do not open on a hero block. The trade's
// monogram at the right is the way to Settings: Settings is not a tab.
export const AppHeader = ({ companyName, brandColor }: Props) => (
  <header className="bg-canvas">
    <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-4 px-5 pb-2 pt-[max(0.75rem,var(--safe-top))]">
      <Link
        href="/dashboard"
        className="display inline-flex min-h-12 items-center truncate text-lg text-ink"
      >
        {companyName}
      </Link>
      <Link
        href="/settings"
        aria-label="Settings"
        className="inline-flex h-12 w-12 items-center justify-center"
      >
        <Monogram companyName={companyName} brandColor={brandColor} size={40} />
      </Link>
    </div>
  </header>
);
