"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Briefcase, MessageSquare, Mic, PoundSterling, type LucideIcon } from "lucide-react";
import { tap } from "@/lib/haptics";
import { LISTEN_HREF, NAV_TABS, activeTab, showsMicButton, showsNavBar, type NavTabId } from "@/lib/floating-nav";

const ICONS: Record<NavTabId, LucideIcon> = {
  motko: MessageSquare,
  jobs: Briefcase,
  money: PoundSterling,
};

// How much of the bar to reserve at the foot of a screen that shows it, so the
// last row is never hidden behind it.
export const NAV_CLEARANCE = "h-[calc(5rem+env(safe-area-inset-bottom))]";

// True while the on-screen keyboard is up: the visual viewport shrinks well
// below the layout viewport. The bar steps aside rather than ride up over the
// field being typed in.
const useKeyboardOpen = (): boolean => {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const check = () => setOpen(window.innerHeight - vv.height > 150);
    check();
    vv.addEventListener("resize", check);
    return () => vv.removeEventListener("resize", check);
  }, []);
  return open;
};

export const FloatingNav = () => {
  const pathname = usePathname() ?? "";
  const keyboardOpen = useKeyboardOpen();
  if (!showsNavBar(pathname)) return null;

  const current = activeTab(pathname);
  const mic = showsMicButton(pathname);

  return (
    <>
      <div aria-hidden="true" className={NAV_CLEARANCE} />
      <nav
        aria-label="Main"
        hidden={keyboardOpen}
        className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-canvas pb-[env(safe-area-inset-bottom)]"
      >
        <div className="mx-auto flex h-20 w-full max-w-2xl items-center gap-2 px-3">
          <ul className="flex flex-1 items-stretch">
            {NAV_TABS.map((tab) => {
              const Icon = ICONS[tab.id];
              const active = current === tab.id;
              return (
                <li key={tab.id} className="flex-1">
                  <Link
                    href={tab.href}
                    aria-current={active ? "page" : undefined}
                    onClick={() => tap()}
                    className={`flex h-16 flex-col items-center justify-center gap-1 rounded-xl text-sm transition-colors duration-150 active:bg-surface ${
                      active ? "font-bold text-ink" : "font-medium text-ink-3"
                    }`}
                  >
                    <Icon aria-hidden className="h-6 w-6" strokeWidth={active ? 2.5 : 2} />
                    {tab.label}
                  </Link>
                </li>
              );
            })}
          </ul>
          {mic && (
            <Link
              href={LISTEN_HREF}
              aria-label="Speak to motko"
              onClick={() => tap()}
              className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-hivis text-ink transition-transform duration-150 active:scale-95"
            >
              <Mic aria-hidden className="h-7 w-7" strokeWidth={2.25} />
            </Link>
          )}
        </div>
      </nav>
    </>
  );
};
