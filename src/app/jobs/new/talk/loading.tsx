import { Skeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";

// Mirrors the talk-first capture screen (heading, then one card) so content
// swaps in without a layout jump. VOICE-10 spike.
export default function TalkFirstLoading() {
  return (
    <div aria-hidden="true" className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 px-5 py-6">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-56" />
      </div>
      <Card className="flex flex-col items-center gap-4 py-8">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-11 w-36" />
      </Card>
    </div>
  );
}
