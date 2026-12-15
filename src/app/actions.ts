"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { track, logError } from "@/lib/analytics";

export const signOut = async () => {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
};

// Called by the client signup flow once account creation succeeds. Runs
// server-side so `track` can attribute the event to the freshly-created
// session (set on the request cookies by supabase.auth.signUp).
export const trackSignup = async () => {
  await track("signed_up");
};

// Reports a refused realtime connect, from any of the four voice surfaces.
//
// A server action rather than a direct logError call: analytics.ts reaches for
// the server Supabase client, and every voice surface is a client component, so
// importing it there pulls server-only code into the browser bundle. Typecheck
// and the test suite both pass on that; only `next build` catches it. Mirrors
// reportVoicePipelineFailure, which exists for the same reason.
//
// Takes the ALREADY-CLASSIFIED failure, never the raw response body: the body
// can carry a key or a request payload, and none of that belongs in an events
// table. Classification is pure and happens client-side
// (classifyRealtimeConnectFailure).
export const reportRealtimeConnectFailure = async (input: {
  surface: string;
  status: number;
  code: string;
  retryable: boolean;
}): Promise<void> => {
  await logError("client", "realtime connect failed", { ...input });
};

// VOICE-2 -- a Realtime `error` event, recorded as a row in `events`.
//
// The controller had no branch for these, so a rejected response.create (the
// server allows one active response, and the controller sends its own as well
// as the server's auto-response) was silent: the question just never spoke.
// A server action for the same reason as reportRealtimeConnectFailure above.
//
// Bounded here as well as on the client: this is callable by anyone, and what
// it writes lands in a jsonb column.
export const reportRealtimeError = async (input: {
  run_id: string | null;
  code: string;
  message: string;
  phase: string;
  wrap_detour_active: boolean;
}): Promise<void> => {
  await track("voice_realtime_error", {
    run_id: input.run_id,
    job_id: input.run_id,
    code: String(input.code).slice(0, 100),
    message: String(input.message).slice(0, 300),
    phase: String(input.phase).slice(0, 40),
    wrap_detour_active: Boolean(input.wrap_detour_active),
  });
};

// Reports a render-phase crash from any of the three error boundaries (global,
// route, or voice-intake). Called fire-and-forget from error boundary useEffect
// hooks so a failed report never blocks rendering.
//
// A server action for the same reason as reportRealtimeConnectFailure: analytics.ts
// reaches for the server Supabase client, and all three error boundaries are
// client components.
export const reportRenderError = async (input: {
  route: string;
  message: string;
  digest?: string;
  run_id?: string;
}): Promise<void> => {
  await logError("client", "render error", { ...input });
};

// OBS-4 — a tester's "something's wrong here" report.
//
// Written to `events`, not to a new `feedback` table. events is the one
// reporting table that already exists, already has RLS policies and already
// works; a new table would need a migration applied by hand before the code
// that writes it could ship, and would then need its own policies, its own
// admin read path and its own viewer. There is nothing a second table would
// buy here that a distinct event_name does not.
//
// run_id is the job id, which is what the voice funnel events carry too, so a
// report lands next to the run that produced it in the run viewer.
export const reportRunProblem = async (input: {
  run_id: string;
  route: string;
  note: string;
  client_log?: string[];
}): Promise<void> => {
  await track("run_problem_reported", {
    run_id: input.run_id,
    job_id: input.run_id,
    route: input.route,
    // Bounded on the server as well as the client. The client caps what it
    // sends; this is what stops a crafted call writing an unbounded blob into
    // a jsonb column.
    note: input.note.slice(0, 2000),
    client_log: (input.client_log ?? []).slice(-25).map((line) => line.slice(0, 500)),
  });
};
