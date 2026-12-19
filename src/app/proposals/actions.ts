"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { decideProposal } from "@/lib/proposed-actions/store";

const schema = z.object({
  id: z.string().uuid(),
  decision: z.enum(["approved", "dismissed"]),
});

/**
 * The trade's one-tap yes or no on a ProposedAction. Row level security limits
 * the update to the signed-in owner's own proposals; the conditional update
 * makes a second tap, or a tap after expiry, a no-op. Approving does not send
 * anything here: execution is a separate, guarded step.
 */
export const decideProposalAction = async (
  id: string,
  decision: "approved" | "dismissed",
): Promise<{ ok: boolean; error?: string }> => {
  const parsed = schema.safeParse({ id, decision });
  if (!parsed.success) return { ok: false, error: "That request was not valid." };

  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return { ok: false, error: "Please sign in again." };

  const result = await decideProposal(supabase, parsed.data.id, parsed.data.decision, new Date());
  if (result.error) return { ok: false, error: "Could not save that. Please try again." };
  if (!result.decided) return { ok: false, error: "That suggestion has already been dealt with or has expired." };

  revalidatePath("/dashboard");
  return { ok: true };
};
