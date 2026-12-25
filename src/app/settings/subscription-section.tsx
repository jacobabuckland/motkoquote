"use client";

import { useState } from "react";
import type { SubscriptionProjection } from "@/lib/subscription";

type SubscriptionSectionProps = {
  projection: SubscriptionProjection | null;
  currentPeriodEnd?: number | null;
  onCancel: () => Promise<{ success: boolean; error?: string }>;
  onStart: () => Promise<{ success: boolean; error?: string }>;
};

export function SubscriptionSection({
  projection,
  currentPeriodEnd,
  onCancel,
  onStart,
}: SubscriptionSectionProps) {
  const [isConfirming, setIsConfirming] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const handleStart = async () => {
    setIsStarting(true);
    setStartError(null);
    const result = await onStart();
    if (!result.success) {
      // Shown, not swallowed. Setup's copy of this call is wrapped in
      // `catch { console.warn }`, which is why the failure has gone unseen.
      setStartError(result.error ?? "Couldn't start the subscription.");
    }
    setIsStarting(false);
  };

  if (!projection) {
    // "No active subscription found" used to be the whole of this branch — a
    // dead end beside no way out of it. SUB-1 creates the subscription during
    // setup and nowhere else, so a trade the silent creation missed had no
    // route to one at all.
    return (
      <div className="space-y-3 text-sm text-ink-2">
        <p>
          You don&apos;t have a subscription yet. Motko is £9.99 a month, and
          your first three jobs are free — nothing is charged until you&apos;ve
          taken them.
        </p>
        <button
          type="button"
          onClick={handleStart}
          disabled={isStarting}
          className="rounded-md bg-green px-4 py-2 text-sm font-medium text-white disabled:bg-muted-fill disabled:text-muted-ink"
        >
          {isStarting ? "Starting…" : "Start subscription"}
        </button>
        {startError && (
          <div className="rounded-md border border-red bg-red-soft p-3 text-sm text-red">{startError}</div>
        )}
      </div>
    );
  }

  const isCanceled = projection.subscription_status === "canceled";
  const isCancelling = projection.subscription_status === "cancel_at_period_end";
  const isActive =
    projection.subscription_status === "active" ||
    projection.subscription_status === "trialing";

  const handleCancelClick = () => {
    setIsConfirming(true);
    setError(null);
  };

  const handleConfirmCancel = async () => {
    setIsSubmitting(true);
    setError(null);

    const result = await onCancel();

    if (result.success) {
      setIsConfirming(false);
    } else {
      setError(result.error ?? "Failed to cancel subscription");
    }

    setIsSubmitting(false);
  };

  const handleCancelConfirmation = () => {
    setIsConfirming(false);
    setError(null);
  };

  const formatDate = (unixSeconds: number) => {
    return new Date(unixSeconds * 1000).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="text-sm">
          <span className="font-medium">Status: </span>
          {isCanceled && <span className="text-ink-2">Canceled</span>}
          {isCancelling && (
            <span className="text-ink-2">
              Cancelling — access ends {currentPeriodEnd ? formatDate(currentPeriodEnd) : "at period end"}
            </span>
          )}
          {isActive && <span className="text-ink-2">Active</span>}
        </div>

        {isCancelling && currentPeriodEnd && (
          <div className="rounded-md bg-surface p-3 text-sm">
            <p className="font-medium">Your subscription is set to cancel</p>
            <p className="mt-1 text-ink-2">
              You&apos;ll continue to have full access until {formatDate(currentPeriodEnd)}.
              After that, your subscription will end.
            </p>
          </div>
        )}

        {isCanceled && (
          <div className="rounded-md bg-surface p-3 text-sm text-ink-2">
            <p>
              Your subscription has ended. Signed contracts, invoices and job
              history remain accessible.
            </p>
          </div>
        )}
      </div>

      {isActive && !isConfirming && (
        <div className="space-y-3">
          <button
            type="button"
            onClick={handleCancelClick}
            className="text-sm text-ink-2 underline hover:text-ink"
          >
            Cancel subscription
          </button>
        </div>
      )}

      {isConfirming && (
        <div className="space-y-3 rounded-md border border-line p-4">
          <div className="space-y-2 text-sm">
            <p className="font-medium">Cancel your subscription?</p>
            <p className="text-ink-2">
              If you cancel, your subscription will not renew. You&apos;ll
              continue to have full access until the end of your current billing
              period, then your subscription will end.
            </p>
            <p className="text-ink-2">
              Your signed contracts, invoices and job history will remain
              accessible after cancellation.
            </p>
          </div>

          {error && (
            <div className="rounded-md border border-red bg-red-soft p-3 text-sm text-red">
              {error}
            </div>
          )}

          <div className="flex gap-3">
            <button
              type="button"
              onClick={handleConfirmCancel}
              disabled={isSubmitting}
              className="rounded-md bg-red px-4 py-2 text-sm font-medium text-white hover:bg-red-ink disabled:bg-muted-fill disabled:text-muted-ink"
            >
              {isSubmitting ? "Cancelling..." : "Yes, cancel subscription"}
            </button>
            <button
              type="button"
              onClick={handleCancelConfirmation}
              disabled={isSubmitting}
              className="rounded-md bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface disabled:bg-muted-fill disabled:text-muted-ink"
            >
              Keep subscription
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
