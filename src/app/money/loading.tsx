import { Skeleton } from "@/components/ui/skeleton";

// Mirrors Money: the green block with the owed figure, two figures, then rows.
export default function MoneyLoading() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="rounded-b-xl bg-green px-5 pb-8 pt-[max(1.25rem,var(--safe-top))]">
        <div className="mb-6 h-5 w-20 rounded-pill bg-white/20" />
        <div className="h-4 w-24 rounded-pill bg-white/20" />
        <div className="mt-3 h-14 w-64 rounded-lg bg-white/20" />
      </header>
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-5 py-6">
        <div className="grid grid-cols-2 gap-4">
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
        </div>
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </main>
    </div>
  );
}
