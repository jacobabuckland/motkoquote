"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { signContract, declineContract } from "./actions";
import { StickyAction } from "@/components/customer/sticky-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { formatDate } from "@/lib/format";
import * as haptics from "@/lib/haptics";

type Props = {
  contractId: string;
  status: string;
  signerName: string | null;
  signedAt: string | null;
};

export const ContractResponse = ({ contractId, status, signerName, signedAt }: Props) => {
  const [currentStatus, setCurrentStatus] = useState(status);
  const [currentSigner, setCurrentSigner] = useState(signerName);
  const [currentSignedAt, setCurrentSignedAt] = useState(signedAt);
  const [name, setName] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [pendingAction, setPendingAction] = useState<"sign" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  if (currentStatus === "signed") {
    return (
      <div role="status" className="rounded-xl bg-paid-soft p-5">
        <p className="text-xl font-bold text-paid">
          Contract signed by {currentSigner ?? "the customer"}
          {currentSignedAt ? ` on ${formatDate(currentSignedAt)}` : ""}.
        </p>
        {/* Says only what is true of the READER, and asserts nothing about the
            document's overall signature status.

            It used to read "This contract is fully signed — it only needs one
            signature." Both halves were untrue: all five templates carry
            "**Signed by the Contractor:** ______" (templates.ts:121, 280, 443,
            593, 733) and the product has no contractor signing step, so the
            document asks for two signatures and can capture one. 17 contracts
            have been sent and 15 signed carrying that contradiction.

            Whether to remove the contractor block or build contractor signing is
            a legal drafting question and is under review. This copy deliberately
            survives either answer: the customer has nothing further to sign on
            this page whether the contractor's signature is dropped from the
            template or collected before send. Removing a claim needs no advice;
            making one would. */}
        <p className="mt-1 text-base text-ink-2">
          There&apos;s nothing more for you to sign.
        </p>
      </div>
    );
  }

  if (currentStatus === "declined") {
    return (
      <p role="status" className="rounded-xl bg-surface p-5 text-base font-semibold text-ink">
        This contract was declined. Get in touch with the contractor if that wasn&apos;t intended.
      </p>
    );
  }

  const canSign = name.trim().length > 0 && agreed;

  const sign = () => {
    setError(null);
    setPendingAction("sign");
    startTransition(async () => {
      try {
        await signContract(contractId, name.trim());
        setCurrentSigner(name.trim());
        setCurrentSignedAt(new Date().toISOString());
        haptics.success();
        setCurrentStatus("signed");
      } catch {
        haptics.error();
        setError("Something went wrong — please try again.");
        setPendingAction(null);
      }
    });
  };

  const decline = () => {
    setError(null);
    setPendingAction("decline");
    startTransition(async () => {
      try {
        await declineContract(contractId);
        setCurrentStatus("declined");
        // Then re-render from the server, because the page gained a
        // TOP-of-page notice for a declined contract (pass-14 SERIOUS 1) that
        // only the server knows to draw. Without this the customer who just
        // declined reads "This contract was declined" at the very foot of the
        // page, after Schedule A, while everyone arriving later sees it above
        // the figures — the placement this fix existed to correct, surviving
        // for exactly the one person who performed the action (pass 15).
        //
        // The optimistic state above stays: it is the immediate feedback, and
        // the refresh landing late or not at all must not leave the tap
        // looking ignored.
        router.refresh();
      } catch {
        haptics.error();
        setError("Something went wrong — please try again.");
        setPendingAction(null);
      }
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <Input
        label="Type your full name to sign"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Checkbox
        label="I have read this contract and agree to be legally bound by its terms. Typing my name above and clicking “Sign contract” counts as my signature."
        checked={agreed}
        onChange={(e) => setAgreed(e.target.checked)}
      />
      <StickyAction>
        <Button
          type="button"
          disabled={isPending || !canSign}
          onClick={sign}
          className="w-full"
        >
          {isPending && pendingAction === "sign" ? "Signing…" : "Sign contract"}
        </Button>
        <Button
          type="button"
          variant="tertiary"
          disabled={isPending}
          onClick={decline}
          className="w-full"
        >
          {isPending && pendingAction === "decline" ? "Declining…" : "Decline contract"}
        </Button>
      </StickyAction>
      {!canSign && (
        <p className="text-sm text-ink-3">
          Type your full name and tick the box above to enable signing.
        </p>
      )}
      {error && <p role="alert" className="text-base font-semibold text-red-ink">{error}</p>}
    </div>
  );
};
