"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_TABS, activeTab, showsMicButton, showsNavBar, type NavTabId } from "@/lib/floating-nav";
import { tap } from "@/lib/haptics";

// Stroke icons, one per tab. Inline rather than a library: four glyphs.
const ICONS: Record<NavTabId, React.ReactNode> = {
  home: <path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z" />,
  jobs: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M8 9h8M8 13h8M8 17h5" />
    </>
  ),
  money: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M14.5 9.5c-.4-.8-1.3-1.3-2.5-1.3-1.5 0-2.5.8-2.5 1.9 0 2.7 5.2 1.2 5.2 3.9 0 1.1-1.1 1.9-2.7 1.9-1.2 0-2.2-.5-2.6-1.4M12 6.5v1.7m0 7.6v1.7" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3.5v2m0 13v2M3.5 12h2m13 0h2M6 6l1.4 1.4m9.2 9.2L18 18M6 18l1.4-1.4m9.2-9.2L18 6" />
    </>
  ),
};

const Icon = ({ id }: { id: NavTabId }) => (
  <svg
    viewBox="0 0 24 24"
    width="22"
    height="22"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {ICONS[id]}
  </svg>
);

// The bar is fixed, so the page needs room beneath its last line. The spacer
// lives here, with the bar, so a screen that gains the bar gains the room.
export const NAV_CLEARANCE = "h-[calc(6.5rem+env(safe-area-inset-bottom))]";

export const FloatingNav = () => {
  const pathname = usePathname() ?? "";
  if (!showsNavBar(pathname)) return null;

  const current = activeTab(pathname);
  const mic = showsMicButton(pathname);

  return (
    <>
      <div aria-hidden="true" className={NAV_CLEARANCE} />
      {mic && (
        <Link
          href="/motko"
          aria-label="Speak to Motko"
          onClick={() => tap()}
          className="floating-rise fixed right-5 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-green text-white shadow-elevated transition-transform duration-150 active:scale-95 bottom-[calc(5.75rem+env(safe-area-inset-bottom))]"
        >
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="3.5" width="6" height="11" rx="3" />
            <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5" />
          </svg>
        </Link>
      )}
      <nav
        aria-label="Main"
        className="floating-rise fixed inset-x-0 z-40 mx-auto flex w-[min(calc(100%-2.5rem),26rem)] items-center justify-between gap-1 rounded-2xl bg-ink p-1.5 shadow-elevated bottom-[calc(0.75rem+env(safe-area-inset-bottom))]"
      >
        {NAV_TABS.map((tab) => {
          const active = tab.id === current;
          return (
            <Link
              key={tab.id}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              onClick={() => tap()}
              className={`flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-2 text-xs font-medium transition-colors duration-150 ${
                active ? "bg-ground/15 text-ground" : "text-ground/70 active:bg-ground/10"
              }`}
            >
              <Icon id={tab.id} />
              {tab.label}
            </Link>
          );
        })}
      </nav>
    </>
  );
};
