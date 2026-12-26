"use client";

import { useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { JobsView } from "@/lib/job-history";

const STORAGE_KEY = "jobs-filter";
const DEFAULT_VIEW: JobsView = "needs-you";

// Remembers the last view on Jobs for the session, so coming back from a job
// lands where you were rather than on the default.
export function FilterPersistence({ currentFilter }: { currentFilter: JobsView }) {
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    const filterParam = searchParams.get("filter");

    if (filterParam) {
      sessionStorage.setItem(STORAGE_KEY, currentFilter);
    } else if (currentFilter !== DEFAULT_VIEW) {
      sessionStorage.setItem(STORAGE_KEY, currentFilter);
    } else {
      const stored = sessionStorage.getItem(STORAGE_KEY);
      if (stored && stored !== DEFAULT_VIEW && stored !== "all") {
        const params = new URLSearchParams(searchParams);
        params.set("filter", stored);
        router.replace(`/jobs?${params.toString()}`);
      }
    }
  }, [currentFilter, searchParams, router]);

  return null;
}
