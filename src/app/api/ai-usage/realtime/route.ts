import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { VOICE_MODEL } from "@/lib/models";
import { recordAiUsage } from "@/lib/ai-usage/record";
import { usageFromOpenAi } from "@/lib/ai-usage/estimate";

/**
 * Where the browser reports the token usage of a live voice (Realtime) session.
 *
 * The Realtime session runs from the browser straight to OpenAI, so the server
 * never sees its usage; the page sends each `response.done`'s `usage` here.
 * What arrives is treated as an ESTIMATE: it is recorded `client_estimate` and
 * never trusted for anything but the cost report.
 *
 * AUTHENTICATED, NOT PUBLIC. The contractor comes from the session, never from
 * the body. It is not in the public-route list and must not be added to it.
 * Whatever the client says about WHICH model is ignored: it is always the
 * model the server asked for.
 *
 * Always answers 204 for an authenticated caller, even for a body it cannot use,
 * so a malformed report can never surface as an error in the voice call.
 */

const MAX_TOKENS = 5_000_000;
const count = z.number().int().min(0).max(MAX_TOKENS).optional();

const bodySchema = z.object({
  feature: z.enum(["voice_realtime"]).default("voice_realtime"),
  jobId: z.string().uuid().nullish(),
  usage: z.object({
    input_tokens: count,
    output_tokens: count,
    input_token_details: z
      .object({
        text_tokens: count,
        audio_tokens: count,
        cached_tokens: count,
        cached_tokens_details: z.object({ text_tokens: count, audio_tokens: count }).optional(),
      })
      .optional(),
    output_token_details: z.object({ text_tokens: count, audio_tokens: count }).optional(),
  }),
});

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { data: contractor } = await supabase
    .from("contractors")
    .select("id")
    .eq("owner_user_id", user.id)
    .maybeSingle();
  if (!contractor) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let parsed;
  try {
    parsed = bodySchema.safeParse(await request.json());
  } catch {
    return new NextResponse(null, { status: 204 });
  }
  if (!parsed.success) return new NextResponse(null, { status: 204 });

  // A job id is only kept if it is this trade's own (RLS scopes the read).
  let jobId: string | null = null;
  if (parsed.data.jobId) {
    const { data: job } = await supabase
      .from("jobs")
      .select("id")
      .eq("id", parsed.data.jobId)
      .eq("contractor_id", contractor.id)
      .maybeSingle();
    jobId = job?.id ?? null;
  }

  recordAiUsage({
    contractorId: contractor.id,
    jobId,
    feature: parsed.data.feature,
    provider: "openai",
    model: VOICE_MODEL,
    usage: usageFromOpenAi(parsed.data.usage),
    source: "client_estimate",
  });

  return new NextResponse(null, { status: 204 });
}
