import Link from "next/link";
import { buttonClass } from "@/components/ui/button";

// A page that does not exist, or one that is not yours to see. Both read the
// same on purpose: it says nothing about whether someone else's job is there.
export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-4 px-5 pb-6 pt-page-safe">
      <h1 className="display text-3xl">We can&apos;t find that</h1>
      <p className="text-lg text-ink-2">
        The page may have moved, or the link may be wrong. Nothing has been lost.
      </p>
      <Link href="/dashboard" className={buttonClass("primary", "w-full")}>
        Back to motko
      </Link>
    </main>
  );
}
