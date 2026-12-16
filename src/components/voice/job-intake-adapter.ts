import type { SowState, WrapReason, ChecklistQuestionId } from "@/lib/schemas/sow";
import type { TranscriptTurn } from "@/lib/voice-transcript";

// The live job intake runs identically for a signed-in trade and for a guest.
// Everything that differs between them is persistence, personalisation or
// navigation — never the conversation — so it is pushed behind this adapter
// rather than forked into a second copy of the screen. A guest adapter simply
// omits the optional members: there is no account to record a name against, no
// row to save a transcript to, and no typed-quote job to create.

export type IntakeSession = {
  // The account intake's job row id, threaded back into persistDelta/complete.
  // Null for a guest: a guest quote is a rendered artefact, never a job
  // aggregate, so there is deliberately no identifier to carry.
  sessionKey: string | null;
  clientSecret: string;
  /**
   * VOICE-0: which intake path the account runs. Omitted (guest) means "v1".
   * v2 is currently an exact copy of v1; later tickets change only that path.
   */
  variant?: "v1" | "v2";
};

export type IntakeCompletion = {
  sessionKey: string | null;
  sow: SowState | null;
  transcript: string;
  conversationTurns: TranscriptTurn[];
  wrapReason: WrapReason;
  questionsAsked: number;
  /** Every response.done, spoken or not -- see is-spoken-response.ts. */
  responsesTotal: number;
  requiredSlotsAsked: ChecklistQuestionId[];
  unaskedRequired: ChecklistQuestionId[];
  customerNameAsked: boolean;
  /** VOICE-7: ms from speech_stopped to Motko starting to speak, one per turn. */
  turnLatenciesMs?: number[];
};

export type JobIntakeAdapter = {
  mode: "account" | "guest";

  /** Mints the Realtime credential and whatever session identity the mode has. */
  startSession: () => Promise<IntakeSession>;

  /**
   * Folds one `update_sow` delta into the running state and returns the merged
   * result. The account adapter round-trips it through the job row; the guest
   * adapter runs the same pure merge in memory and writes nothing.
   */
  persistDelta: (input: {
    sessionKey: string | null;
    current: SowState | null;
    delta: unknown;
  }) => Promise<SowState>;

  /** Drafts the quote and navigates onward. Owns its own destination. */
  complete: (input: IntakeCompletion) => Promise<void>;

  /**
   * Where the header's back/cancel control goes. Omitted for the guest intake:
   * it IS the first screen, so there is nowhere behind it to cancel to.
   */
  backHref?: string;
  backLabel?: string;

  /**
   * Trailing control in the top bar. The guest intake puts Sign In here so a
   * returning trade (or a reviewer with credentials) can always find the way
   * into the account-based half of the app, from the first screen, without
   * scrolling.
   */
  headerAction?: React.ReactNode;

  /** Copy for the drafting-failure screen — a guest's work is not "saved". */
  failureBody: string;

  // ---- Optional, account-only ----------------------------------------------

  /** Persist the trade's own first name, volunteered mid-call. */
  recordFirstName?: (firstName: string) => void;

  /** Persist a crew member named mid-call, with their day rate. */
  recordPerson?: (person: { name: string; role?: string; day_rate: number }) => void;

  /** Persist the transcript and step away from a stalled draft. */
  saveForLater?: (input: {
    sessionKey: string | null;
    transcript: string;
    conversationTurns: TranscriptTurn[];
  }) => Promise<void>;

  /**
   * OBS-1 — telemetry for a session that ends before the post-call pipeline
   * runs at all. Distinct from reportFailure, which covers a call that wrapped
   * and then failed to draft: this is the call that never got that far.
   *
   * Absent on the guest adapter, which mints no job row and so has no session
   * to abandon.
   */
  reportAbandoned?: (input: {
    sessionKey: string | null;
    reason: "mic_denied" | "connect_failed" | "left" | "unknown";
  }) => void;

  /** Telemetry for a stalled or failed drafting pipeline. */
  reportFailure?: (input: {
    sessionKey: string | null;
    stage: "writing" | "pricing";
    message: string;
  }) => void;

  /** The typed-quote escape hatch. Absent when it requires an account. */
  startManual?: () => Promise<void>;

  /**
   * Rendered in place of the typed-quote escape hatch when that action needs an
   * account — an inline prompt at the point of use, never a redirect.
   */
  manualUnavailable?: React.ReactNode;
};
