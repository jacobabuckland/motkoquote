import { Skeleton } from "@/components/ui/skeleton";

// Mirrors Home: the green money block, the Needs you panel, then the composer
// line, so the content swaps in without a jump. The block carries the top inset
// itself, as the real one does.
export default function DashboardLoading() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="rounded-b-xl bg-green px-5 pb-8 pt-[max(1.25rem,var(--safe-top))]">
        <div className="mb-6 flex items-center gap-3">
          <div className="h-10 w-10 rounded-full bg-white/20" />
          <div className="h-5 w-36 rounded-pill bg-white/20" />
        </div>
        <div className="h-4 w-40 rounded-pill bg-white/20" />
        <div className="mt-3 h-14 w-64 rounded-lg bg-white/20" />
      </header>
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-5 pt-6">
        <Skeleton className="h-6 w-28" />
        <Skeleton className="h-60 w-full rounded-xl" />
        <Skeleton className="h-5 w-3/4" />
        <Skeleton className="h-5 w-1/2" />
      </main>
    </div>
  );
}
