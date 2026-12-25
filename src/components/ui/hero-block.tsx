import type { ReactNode } from "react";

// The green block that opens Home and Money: edge to edge, running under the
// status bar (it carries the top inset as padding, so the notch area is green
// too), white type on brand green.
export const HeroBlock = ({ children }: { children: ReactNode }) => (
  <section className="rounded-b-xl bg-green px-5 pb-8 pt-[max(1.25rem,var(--safe-top))] text-white">
    <div className="mx-auto w-full max-w-2xl">{children}</div>
  </section>
);
