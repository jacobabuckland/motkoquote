"use client";

import { useEffect, useRef, useState } from "react";
import {
  classifyRealtimeConnectFailure,
  realtimeConnectFailureContext,
} from "@/lib/realtime-connect-failure";
import { reportRealtimeConnectFailure, reportRealtimeError } from "@/app/actions";
import type { JobIntakeAdapter } from "@/components/voice/job-intake-adapter";
import {
  EMPTY_SOW_STATE,
  CHECKLIST_QUESTIONS,
  CUSTOMER_NAME_QUESTION,
  getMissingCustomerDetails,
  REQUIRED_CHECKLIST_QUESTIONS,
  getUnansweredChecklistQuestions,
  getUnansweredRequiredChecklistQuestions,
  resolveWrapReason,
  userSignaledCompletion,
  MAX_ASSISTANT_QUESTIONS,
  MAX_SESSION_MS,
  type SowState,
  type ChecklistQuestionId,
  type WrapReason,
} from "@/lib/schemas/sow";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { classifyMicError, type MicFailureKind } from "@/lib/mic";
import {
  createAssistantAudioHold,
  micShouldBeEnabled,
  type AssistantAudioHold,
} from "@/lib/voice-gate";
import {
  appendTranscriptTurn,
  carriesContent,
  type TranscriptTurn,
} from "@/lib/voice-transcript";
import { MicLevelMeter } from "@/components/voice/mic-level-meter";
import { MicExplainer, MicFailureScreen } from "@/components/voice/mic-permission-screen";
import { isSpokenResponse } from "@/lib/voice/is-spoken-response";
import * as haptics from "@/lib/haptics";

type CallState =
  | "connecting"
  | "listening"
  | "thinking"
  | "speaking"
  | "finishing"
  | "error";

// "description" is the initial free-form "talk me through the job" phase;
// "followup" is the one-question-at-a-time checklist phase that runs after
// it (see maybeStartFollowups) for whichever of the 5 practical questions
// the contractor didn't already cover unprompted.
type Phase = "description" | "followup";

const MAX_TOOL_TURNS = 5;

// A follow-up question gets re-asked once if the contractor's answer
// didn't land in the expected field, then the app moves on rather than
// getting stuck repeating itself.
const MAX_QUESTION_ATTEMPTS = 2;

// A wrap-up detour (the compact combined ask of any still-unanswered required
// slots when the contractor ends the call, or a cap trips) is hard-bounded to
// this many assistant turns: the combined question, then the contractor's
// answer. Past that we draft from whatever's landed rather than re-asking —
// un-landed required slots flow to the assumptions layer, never a loop.
const WRAP_DETOUR_MAX_TURNS = 2;

// Wall-clock backstop for a wrap-up detour. The turn bound above only advances
// on assistant `response.done` events; if the contractor goes silent or the
// Realtime channel stops emitting them (seen on iOS Safari when the mic/
// AudioContext stalls), the detour would otherwise hang forever — the drafting
// pipeline never starts, so its own PIPELINE_TIMEOUT_MS never applies. After
// this long with no detour activity, draft from whatever's landed.
const WRAP_DETOUR_TIMEOUT_MS = 15_000;

// How long the wrap detour waits when Motko has just asked the contractor
// something and they have not answered yet. See deferredWrapRef: the detour is
// a `response.create`, which starts talking immediately, and sending one over
// an unanswered question of our own is the app interrupting the person it just
// asked. One contractor turn releases it; this is only the backstop for a
// contractor who says nothing at all, and it is short because the alternative
// is a wrap that appears to hang.
const WRAP_DEFER_TIMEOUT_MS = 7_000;

// Realtime `error` events recorded per call. A misbehaving session can emit one
// per frame; each is still written to the console ring buffer, but only this many
// become rows in `events`, so one bad call cannot flood the table.
const MAX_REALTIME_ERROR_EVENTS = 10;

// How many times one call may put the customer's name to the contractor, early
// follow-up and wrap-up ask together. "Asked once more at most, then it drafts":
// the name blocks the SEND, which is why it is chased at all, but a contractor
// who will not give it is not going to be talked into it by a third ask.
const MAX_NAME_ASKS = 2;

// What the follow-up phase can ask. The customer's name is not a checklist slot
// (and must not become one: tests/acceptance/373 and 749 pin that), but it rides
// the same queue so it is asked early, in the flow, like crew and dates.
type FollowupId = ChecklistQuestionId | "customer_name";

const followupQuestionText = (id: FollowupId): string =>
  id === "customer_name" ? CUSTOMER_NAME_QUESTION : CHECKLIST_QUESTIONS[id];

// One queued response.create. `detour` marks the wrap-up ask, and `asksName`
// any request that puts the customer's name: both are tracked from the moment
// they are actually sent, not the moment they were asked for. See pumpResponses.
type QueuedResponse = {
  instructions?: string;
  detour?: boolean;
  asksName?: boolean;
  // Set once a request has been put back after losing a collision, so it is
  // put back once and never looped.
  retried?: boolean;
};

// How long the mic has to sit below the speech threshold, after speech has
// happened, before we treat the contractor as "done talking for now" and
// react — as opposed to a normal mid-thought pause. OpenAI's own
// semantic_vad ends the turn server-side too, but that round trip can lag;
// this local heuristic is what removes the dead-air feeling. Range asked
// for is ~2.5–3s — tune against a real device/mic if it feels early/late.
const SILENCE_MS = 2800;
const AUDIO_SAMPLE_MS = 80;
// RMS of normalised (-1..1) time-domain samples. Below this is treated as
// background/room noise, not speech.
//
// UNMEASURED, and now only ONE thing depends on it: the local silence backstop
// below, which moves the UI to "thinking" a little before the server commits to
// the turn. That is a latency nicety. If room noise holds the level above this
// continuously the backstop simply never fires and `response.created` drives
// the same transition, so a noisy room costs responsiveness and nothing else.
//
// It used to drive the "Hearing you…" indicator too, which was the real
// problem: that reports the ROOM being audible rather than the contractor, and
// in a busy room it is permanently on. That now reads semantic_vad's own
// speech_started/speech_stopped instead (#386).
//
// The value has never been measured against a real handset in a real room. Do
// not tune it on a hunch — capture micLevel in a quiet room and a busy one
// first, or the next value is as arbitrary as this one.
const SPEECH_RMS_THRESHOLD = 0.025;

const THINKING_MESSAGES = ["Got it — one sec…", "Thinking it through…"];

// The two visible stages of the voice→quote pipeline. The server does the
// write-up and pricing in one call (completeSowConversation), so these tick
// on a cosmetic timer — stage 1 shows the moment the call wraps, stage 2
// takes over after a beat — rather than tracking real server sub-steps.
const FINISH_STAGES = [
  "Got it — writing up the job",
  "Pricing it from your rates",
] as const;
const STAGE_ADVANCE_MS = 7_000;

// If the whole pipeline hasn't returned in this long, treat it as stalled and
// drop to the failure screen (Retry / Save and finish later) rather than
// leaving the contractor watching a spinner forever.
const PIPELINE_TIMEOUT_MS = 90_000;

// Rejects if the wrapped promise hasn't settled within `ms` — the client-side
// stall guard for the drafting pipeline.
const withTimeout = <T,>(promise: Promise<T>, ms: number): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("This is taking longer than it should.")),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });

// One transcript row, attributed.
//
// The speaker is named in text rather than conveyed by alignment or colour
// alone: this panel is a diagnostic (see areas/motko.md, 25 Aug) and its whole
// job is telling you who said what — including on a monochrome screenshot
// pasted into an issue, which is how it is usually read.
const TranscriptLine = ({ turn }: { turn: TranscriptTurn }) => (
  <div className="mb-2 last:mb-0">
    <span
      className={`mr-1.5 text-xs font-semibold uppercase tracking-wide ${
        turn.speaker === "assistant" ? "text-accent" : "text-text-secondary"
      }`}
    >
      {turn.speaker === "assistant" ? "Motko" : "You"}
    </span>
    {turn.text}
  </div>
);

// Live speech-to-speech job intake. The browser opens a direct WebRTC
// connection to OpenAI's Realtime API using a short-lived token minted by
// createRealtimeSession — audio in, audio out, and tool calls all flow over
// that one connection with no server round trip per turn, which is what
// makes this feel like a live conversation instead of record → wait → play.
export const JobIntake = ({ adapter }: { adapter: JobIntakeAdapter }) => {
  const [callState, setCallState] = useState<CallState>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [sowState, setSowState] = useState<SowState | null>(null);
  const [muted, setMuted] = useState(false);
  const [phase, setPhase] = useState<Phase>("description");
  const [activeQuestion, setActiveQuestion] = useState<FollowupId | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  // Whether the SERVER currently thinks the contractor is talking, from
  // semantic_vad's own speech_started/speech_stopped. Distinct from micLevel,
  // which is a level meter and says only how loud the room is (#386).
  const [speechActive, setSpeechActive] = useState(false);
  const [rotatingText, setRotatingText] = useState<string | null>(null);
  // attempt 0 = pre-permission explainer; each Start/Try again bumps it and
  // (re)runs the connect effect, so the microphone is only ever touched after
  // a deliberate tap. micFailure holds the classified getUserMedia failure so
  // we can show the right recovery screen instead of a generic error line.
  const [attempt, setAttempt] = useState(0);
  const [micFailure, setMicFailure] = useState<MicFailureKind | null>(null);
  const [manualPending, setManualPending] = useState(false);
  // Staged progress: which pipeline stage is currently active (0 = writing up,
  // 1 = pricing). pipelineFailed swaps the staged screen for the stall/failure
  // recovery screen; savingForLater guards the "Save and finish later" button.
  const [finishStage, setFinishStage] = useState(0);
  const [pipelineFailed, setPipelineFailed] = useState(false);
  const [savingForLater, setSavingForLater] = useState(false);
  // Transcript display state - mirrors transcriptRef to trigger re-renders
  // Labelled turns, not bare strings.
  //
  // Both speakers were rendered into one unlabelled list, and the label was
  // available one line away the whole time: conversationTurnsRef already tags
  // every turn from the event type it arrived on (see voice-transcript.ts) and
  // persists it to jobs.conversation_json. Only the DOM threw it away.
  //
  // That is why the 26 Aug report described the assistant calling Jacob "Jake".
  // The line was a CONTRACTOR-channel turn — the echoed tail of the assistant's
  // own greeting, transcribed back with "Jacob" heard as "Jake". Unlabelled it
  // read as the model hallucinating a nickname, and the diagnosis went hunting
  // one for a day. With labels it is a five-second read.
  const [displayTranscript, setDisplayTranscript] = useState<TranscriptTurn[]>([]);
  const [isAutoScrollEnabled, setIsAutoScrollEnabled] = useState(true);

  // The account intake's job row id; always null for a guest, which has no
  // row anywhere. Named for what it is rather than what one mode calls it.
  const sessionKeyRef = useRef<string | null>(null);
  // VOICE-0: which path this account runs. Nothing reads it yet; v2 is an exact
  // copy of v1 until VOICE-5 onward change only the v2 branch.
  const intakeVariantRef = useRef<"v1" | "v2">("v1");
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  // Mirrors `muted` synchronously for the mic gate, which is (re)applied from
  // WebRTC event handlers that run outside React's render cycle.
  const mutedRef = useRef(false);
  const toolTurnsRef = useRef(0);
  // OBS-1 — one terminal event per session. The unload path and the two
  // failure paths can all fire, so the first one to report latches this and the
  // rest stand down; a session reporting itself abandoned twice would make the
  // abandonment rate wrong in the direction that matters.
  const abandonReportedRef = useRef(false);
  const transcriptRef = useRef<string[]>([]);
  // Speaker-labelled parallel to transcriptRef. The flat transcriptRef above
  // is kept exactly as before (it still drives the on-screen transcript and the
  // byte-for-byte `jobs.transcript` string); this holds the same turns tagged
  // with who spoke, persisted into `conversation_json` so a contractor's answer
  // can later be told apart from the assistant's read-back of it.
  const conversationTurnsRef = useRef<TranscriptTurn[]>([]);
  const transcriptContainerRef = useRef<HTMLDivElement | null>(null);
  const endedRef = useRef(false);
  // Task 3 wrap-up bookkeeping. sessionStartedAt is set the instant the data
  // channel opens, so the 6-minute hard cap measures live-call time, not
  // connect/permission time. questionsAsked counts completed assistant turns
  // as an upper-bound proxy for "questions asked" — a safety-net cap, so
  // over-counting only ends a runaway call slightly sooner. userDone latches
  // once the contractor says "that's it" so the wrap reason logs as 'user'.
  const sessionStartedAtRef = useRef(0);
  const questionsAskedRef = useRef(0);
  // Every response.done, spoken or not. Reported beside questionsAsked, never
  // compared against a cap: it exists so the gap between the two is visible.
  const responsesTotalRef = useRef(0);

  // ONE OWNER OF response.create.
  //
  // The server auto-creates a response after every contractor turn
  // (turn_detection.create_response is not set), and the controller sends its
  // own response.create too: after a tool ack, for a follow-up question, for a
  // wrap detour. The Realtime API allows ONE active response, so whichever
  // arrived second was rejected with an `error` event -- which this handler had
  // no branch for, so the rejection was silent and the question, or the whole
  // wrap-up ask, simply never spoke. sendResponse reported success regardless.
  //
  // `active` is the server's truth: response.created -> response.done. A request
  // made while one is running waits in the queue and goes out on the next
  // response.done, one per response.
  //
  // Requests made in the SAME tick are collected before anything is sent (see
  // sendResponse): the update_sow path sends a bare "carry on" and then, on the
  // fifth tool call, an instructed follow-up question, back to back. Sent
  // immediately the second is the one the server rejects, and it is the one that
  // carries the question.
  const responseActiveRef = useRef(false);
  const responseQueueRef = useRef<QueuedResponse[]>([]);
  // Tool calls handed to handleToolCall that have not yet had their output sent.
  // A response.create made before a function call's output is in the
  // conversation is made against a dangling call, so nothing is pumped while any
  // is outstanding. See handleToolCall.
  const toolCallsPendingRef = useRef(0);
  const realtimeErrorsReportedRef = useRef(0);
  const userDoneRef = useRef(false);
  // Held so retry() can re-draft with the same reason after a network blip.
  const wrapReasonRef = useRef<WrapReason>("slots");
  // Mirrors finishStage synchronously so the pipeline catch block can tag the
  // failure with whichever stage was on screen when it broke. stageTimerRef
  // holds the cosmetic stage-advance timer so it can be cancelled on
  // success/failure.
  const finishStageRef = useRef(0);
  const stageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mirrors sowState/phase/activeQuestion synchronously for use inside
  // handleToolCall/askNextQuestion, which run from WebRTC data-channel
  // callbacks and would otherwise close over stale state.
  const sowStateRef = useRef<SowState | null>(null);
  const phaseRef = useRef<Phase>("description");
  const activeQuestionRef = useRef<FollowupId | null>(null);
  const followupQueueRef = useRef<FollowupId[]>([]);
  const questionAttemptsRef = useRef(0);
  // Task D: which required slots were actually put to the contractor this call,
  // for the slot-coverage telemetry passed to
  // completeSowConversation. pendingWrapReasonRef holds the reason a wrap was
  // trying to conclude with while we detour to ask outstanding required slots
  // first, so the eventual conclusion logs the reason the wrap started with.
  const askedRequiredSlotsRef = useRef<ChecklistQuestionId[]>([]);
  const pendingWrapReasonRef = useRef<WrapReason | null>(null);
  // #749: Track whether the customer_name question was actually asked during the
  // call. Separate from askedRequiredSlotsRef (which is typed to checklist slots)
  // because customer_name is not a checklist slot. Passed to the server for
  // telemetry so a missing name can be diagnosed.
  const customerNameAskedRef = useRef(false);
  // THE CUSTOMER'S NAME, counted from when it is SENT and reported from when it
  // is SPOKEN.
  //
  // `nameAskAttemptsRef` is how many requests carrying the name have gone out,
  // and caps the asking (MAX_NAME_ASKS). `customerNameAskedRef` is whether Motko
  // actually said it aloud: a spoken response.done after the request went out.
  // That is what `customer_name_asked` on voice_session_completed reports, and
  // it used to be set at send time -- so a request the server rejected, or one
  // that never produced speech, counted as "asked". It was also never forwarded
  // to the event at all (see new/page.tsx): false on every one of 167 calls.
  const nameAskAttemptsRef = useRef(0);
  const nameAskInFlightRef = useRef(false);

  // THE WRAP DETOUR MAY NOT END BEFORE IT HAS BEEN HEARD.
  //
  // Session 776fcf56 (15 Dec): the contractor answered the deposit question, the
  // held wrap was released, the detour began -- and 1.7 seconds later, with no
  // Motko speech in between, drafting started. The model's update_sow for the
  // deposit answer had landed, and "an update_sow while a detour is active" was
  // read as "the contractor answered the detour". It was the tool call for the
  // PREVIOUS answer. The name was never asked.
  //
  // So the detour carries three facts: its ask went out, its ask was spoken, and
  // the contractor has spoken since. Only the third lets an update_sow or the turn
  // bound end it. Timeout and a manual press stay unconditional escape hatches.
  const detourAskTransmittedRef = useRef(false);
  const detourAskSpokenRef = useRef(false);
  const detourAnswerHeardRef = useRef(false);
  // The last request sent that no response.created has confirmed yet. If the
  // server rejects it as a collision it is put back rather than lost.
  const unconfirmedRequestRef = useRef<QueuedResponse | null>(null);

  // Motko's last spoken turn ended in a question and the contractor has not
  // answered it yet. Read off the ASSISTANT's own transcript rather than
  // inferred from turn counts, because the thing that matters is whether a
  // question is hanging in the air, not how many turns have gone by.
  const assistantAskedRef = useRef(false);
  // A wrap that arrived while one was hanging, held until they have had their
  // say. Null when nothing is held.
  const deferredWrapRef = useRef<WrapReason | null>(null);
  const deferredWrapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A wrap-up detour is in flight: the contractor (or a cap) tried to end the
  // call while required slots were still open, so we asked them all together in
  // one compact turn. wrapDetourTurnsRef bounds it to WRAP_DETOUR_MAX_TURNS.
  const wrapDetourActiveRef = useRef(false);
  const wrapDetourTurnsRef = useRef(0);
  // Wall-clock backstop for the detour (see WRAP_DETOUR_TIMEOUT_MS): armed when
  // the detour starts, re-armed on each detour turn, cleared on conclude.
  const wrapDetourTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Fix 4: required slots the call ended without an answer to — whether the
  // wrap detour never ran (data channel already gone), ran and timed out, or
  // ran and the contractor answered only some of them. Written once, in
  // finishConversation, from the final SoW state; every ending funnels through
  // there, so no path can end without setting it. Passed to
  // completeSowConversation, which records it on sow_json (wrap_incomplete) so
  // the job page shows a "tap to answer" flag instead of presenting a
  // complete-looking quote. We never reopen the channel or keep the call alive
  // to chase them — the flag is the remedy.
  //
  // Note what it is NOT: the set of slots we failed to ASK. Asked-once governs
  // whether the detour re-asks; it never governed what we know, and conflating
  // the two is what let three of seven instrumented calls report a clean wrap
  // while missing crew and materials.
  const wrapIncompleteSlotsRef = useRef<ChecklistQuestionId[]>([]);

  // Mirrors callState synchronously so the audio-level sampling loop and
  // WebRTC event handlers (both fire outside React's render cycle) never
  // act on a stale closure.
  const callStateRef = useRef<CallState>("connecting");
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const levelIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const rotatingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const smoothedLevelRef = useRef(0);
  const hasSpokenRef = useRef(false);
  const lastSpeechAtRef = useRef(0);
  const workingCueFiredRef = useRef(false);
  // Keeps the mic shut through the tail of the assistant's speech. The mic-gate
  // authority — see createAssistantAudioHold in voice-gate.ts for why this
  // rather than callState or `response.done`. Created lazily so its onChange
  // can close over applyMicGate, which is declared below it.
  const holdRef = useRef<AssistantAudioHold | null>(null);
  const assistantAudioHold = (): AssistantAudioHold => {
    holdRef.current ??= createAssistantAudioHold(() => applyMicGate());
    return holdRef.current;
  };

  // Half-duplex mic gate: close the mic track while the assistant is speaking
  // so its TTS (echoed back through the device speaker on iOS) can't be heard
  // by the server's semantic_vad as a user turn and skip the question. A manual
  // mute always keeps it closed. See micShouldBeEnabled + voice-gate.test.ts.
  //
  // `assistantSpeaking` reads the audio-tail hold, NOT callState. The display
  // may say "listening" while the mic is still held shut for the tail — those
  // are different questions and conflating them is what caused the loop.
  const applyMicGate = () => {
    const stream = streamRef.current;
    if (!stream) return;
    const enabled = micShouldBeEnabled({
      muted: mutedRef.current,
      assistantSpeaking: holdRef.current?.assistantSpeaking() ?? false,
    });
    stream.getAudioTracks().forEach((track) => {
      track.enabled = enabled;
    });
  };

  const updateCallState = (next: CallState) => {
    callStateRef.current = next;
    setCallState(next);
    applyMicGate();
  };

  const stopRotatingMessages = () => {
    if (rotatingTimerRef.current) {
      clearTimeout(rotatingTimerRef.current);
      rotatingTimerRef.current = null;
    }
    setRotatingText(null);
  };

  const startRotatingMessages = (messages: string[]) => {
    stopRotatingMessages();
    setRotatingText(messages[0] ?? null);
    if (messages.length <= 1) return;
    let i = 0;
    const tick = () => {
      i = (i + 1) % messages.length;
      setRotatingText(messages[i] ?? null);
      rotatingTimerRef.current = setTimeout(tick, 3500);
    };
    // First message shows immediately and holds for ~5s before rotating —
    // fast responses never show a rotation at all.
    rotatingTimerRef.current = setTimeout(tick, 5000);
  };

  // Haptic + audio confirmation that we heard them and are acting on it —
  // fires once per turn, the instant we stop listening (auto or manual),
  // so the screen never just sits there.
  const fireWorkingCue = () => {
    if (workingCueFiredRef.current) return;
    workingCueFiredRef.current = true;

    haptics.tap();

    try {
      const AudioCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtor) return;
      const cueCtx = new AudioCtor();
      const osc = cueCtx.createOscillator();
      const gain = cueCtx.createGain();
      osc.type = "sine";
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, cueCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.15, cueCtx.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, cueCtx.currentTime + 0.18);
      osc.connect(gain);
      gain.connect(cueCtx.destination);
      osc.start();
      osc.stop(cueCtx.currentTime + 0.2);
      osc.onended = () => void cueCtx.close();
    } catch {
      // The confirmation sound is a nicety — never let it break the flow.
    }
  };

  const stopLevelMonitoring = () => {
    if (levelIntervalRef.current) {
      clearInterval(levelIntervalRef.current);
      levelIntervalRef.current = null;
    }
    // The mic-gate hold is call-scoped: a pending tail timer must not outlive
    // the session and fire against the next one's mic track.
    holdRef.current?.clear();
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
    analyserRef.current = null;
  };

  // Reads the live mic level every AUDIO_SAMPLE_MS. Drives the pulsing
  // level-meter indicator, and — while we're actually listening — detects
  // sustained silence after speech to auto-advance out of "listening"
  // without waiting for the manual stop button.
  const sampleAudioLevel = () => {
    const analyser = analyserRef.current;
    if (!analyser) return;
    const data = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(data);

    let sumSquares = 0;
    for (let i = 0; i < data.length; i++) {
      const normalized = ((data[i] ?? 128) - 128) / 128;
      sumSquares += normalized * normalized;
    }
    const rms = Math.sqrt(sumSquares / data.length);
    smoothedLevelRef.current = smoothedLevelRef.current * 0.7 + rms * 0.3;
    setMicLevel(smoothedLevelRef.current);

    if (callStateRef.current !== "listening") return;

    const now = Date.now();
    if (rms > SPEECH_RMS_THRESHOLD) {
      hasSpokenRef.current = true;
      lastSpeechAtRef.current = now;
      return;
    }

    if (hasSpokenRef.current && now - lastSpeechAtRef.current >= SILENCE_MS) {
      fireWorkingCue();
      updateCallState("thinking");
      startRotatingMessages(THINKING_MESSAGES);
    }
  };

  const startLevelMonitoring = (stream: MediaStream) => {
    try {
      const AudioCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtor) return;
      const ctx = new AudioCtor();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      analyserRef.current = analyser;
      levelIntervalRef.current = setInterval(sampleAudioLevel, AUDIO_SAMPLE_MS);
    } catch {
      // Level metering is a UX nicety — the call still works without it.
    }
  };

  const cleanup = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    dcRef.current?.close();
    pcRef.current?.close();
    // Null the refs after closing so nothing can send on a torn-down channel or
    // read a stopped stream — the send/toggle guards treat null as "not live".
    streamRef.current = null;
    dcRef.current = null;
    pcRef.current = null;
    stopLevelMonitoring();
    if (stageTimerRef.current) {
      clearTimeout(stageTimerRef.current);
      stageTimerRef.current = null;
    }
    if (wrapDetourTimerRef.current) {
      clearTimeout(wrapDetourTimerRef.current);
      wrapDetourTimerRef.current = null;
    }
    // Nothing queued survives the call it was queued in.
    responseQueueRef.current = [];
    responseActiveRef.current = false;
    toolCallsPendingRef.current = 0;
    nameAskAttemptsRef.current = 0;
    nameAskInFlightRef.current = false;
    detourAskTransmittedRef.current = false;
    detourAskSpokenRef.current = false;
    detourAnswerHeardRef.current = false;
    unconfirmedRequestRef.current = null;
    // A wrap held behind an unanswered question, on a call that is now over.
    // Its backstop guards endedRef too, but a timer left running on a torn-down
    // call is how a stale one fires into the next.
    if (deferredWrapTimerRef.current) {
      clearTimeout(deferredWrapTimerRef.current);
      deferredWrapTimerRef.current = null;
    }
    deferredWrapRef.current = null;
  };

  const setStage = (n: number) => {
    finishStageRef.current = n;
    setFinishStage(n);
  };

  // Drives the staged progress screen and drafts the quote. The server does
  // the write-up and pricing in one call; the two on-screen stages tick on a
  // cosmetic timer. If the call throws or overruns PIPELINE_TIMEOUT_MS, we
  // drop to the stall/failure screen and log the stage that was showing.
  const draftQuote = async () => {
    const sessionKey = sessionKeyRef.current;
    // A guest session has no key by design, so its absence is only a fault for
    // the account intake — which cannot draft without the row it wrote to.
    if (adapter.mode === "account" && !sessionKey) {
      stopRotatingMessages();
      setError("Lost track of the job — try recording again.");
      updateCallState("error");
      return;
    }

    setError(null);
    setPipelineFailed(false);
    stopRotatingMessages();
    setStage(0);
    setCallState("finishing");

    if (stageTimerRef.current) clearTimeout(stageTimerRef.current);
    stageTimerRef.current = setTimeout(() => setStage(1), STAGE_ADVANCE_MS);

    try {
      await withTimeout(
        adapter.complete({
          sessionKey,
          sow: sowStateRef.current,
          transcript: transcriptRef.current.join("\n"),
          conversationTurns: conversationTurnsRef.current,
          wrapReason: wrapReasonRef.current,
          questionsAsked: questionsAskedRef.current,
          responsesTotal: responsesTotalRef.current,
          requiredSlotsAsked: askedRequiredSlotsRef.current,
          unaskedRequired: wrapIncompleteSlotsRef.current,
          customerNameAsked: customerNameAskedRef.current,
        }),
        PIPELINE_TIMEOUT_MS,
      );
      if (stageTimerRef.current) clearTimeout(stageTimerRef.current);
    } catch (err) {
      // The conversation is captured server-side and the transcript sits in a
      // ref — surface the stall/failure with Retry (re-draft, no re-record)
      // and Save and finish later (persist and step away).
      if (stageTimerRef.current) clearTimeout(stageTimerRef.current);
      const stage = finishStageRef.current === 0 ? "writing" : "pricing";
      const message =
        err instanceof Error ? err.message : "Something went wrong drafting the quote.";
      adapter.reportFailure?.({ sessionKey, stage, message });
      setPipelineFailed(true);
      updateCallState("error");
    }
  };

  // Re-drafts without re-recording anything — the transcript and job id are
  // already sitting in refs, untouched by the failure, so a flaky network call
  // is a "try again", not a "start over".
  const retry = () => {
    setError(null);
    setPipelineFailed(false);
    // Re-draft from what is already in refs. The account intake needs its row
    // id back; a guest has none, and its SoW lives in the ref, so the presence
    // of a transcript is the whole precondition there.
    const canRedraft =
      adapter.mode === "guest"
        ? transcriptRef.current.length > 0
        : Boolean(sessionKeyRef.current) && transcriptRef.current.length > 0;
    if (canRedraft) {
      void draftQuote();
    } else {
      window.location.reload();
    }
  };

  // Persists the transcript against the job and steps away — nothing spoken is
  // lost, the contractor can come back to it. Best-effort save: even if it
  // fails we still leave the stall screen rather than trapping them on it.
  const saveForLater = () => {
    setSavingForLater(true);
    void (async () => {
      try {
        await adapter.saveForLater?.({
          sessionKey: sessionKeyRef.current,
          transcript: transcriptRef.current.join("\n"),
          conversationTurns: conversationTurnsRef.current,
        });
      } catch {
        // Best effort — don't block the exit on a failed save.
      }
    })();
  };

  // Trade-friendly instructions for a single response.create call, steering
  // the model to ask exactly one checklist question and wait for the
  // answer — without permanently changing the session's instructions, so
  // the rest of the live call (and any earlier context) is unaffected.
  //
  // Fix 3b (voice-question-quality audit): the field must be set ONLY from
  // what the contractor actually expressed. A definite negative ("just me",
  // "nothing's been agreed") is a real answer and is recorded. But an
  // acknowledgement or filler ("great", "ok", "correct", "yeah", silence)
  // answers nothing — it must NOT be turned into a value. Session C in the
  // audit set pricing.mode from a bare "Correct."; this wording, together
  // with the deterministic gate in getUnansweredChecklistQuestions, stops
  // that. If all we got was filler, re-ask once in different words, then
  // leave the field unset so it flows to the assumptions layer as an unknown.
  const buildQuestionInstructions = (id: FollowupId) =>
    `Ask the contractor this question, in your own natural voice, then wait for their answer: ` +
    `"${followupQuestionText(id)}" Set fields via update_sow ONLY from what they actually tell you. ` +
    `A definite negative is a real answer — record it ("no one else" or "just me", "nothing's been ` +
    `agreed", "the customer's supplying everything"). But an acknowledgement or filler is NOT an answer — ` +
    `"great", "ok", "correct", "yeah", "cheers", or silence tells you nothing, so leave the field unset. ` +
    `If all you got was filler, ask once more in different words; if it's still filler, leave it unset and ` +
    `move on — it'll be carried as an unknown. Ask only this one question, nothing else — don't move on to ` +
    `any other topic.`;

  // The wrap-up detour asks every still-open required slot together, in ONE
  // short turn, rather than looping question-by-question — the contractor is
  // trying to end the call, so we get the must-haves in a single quick breath.
  //
  // Fix 3b: same discipline as buildQuestionInstructions — record only what
  // they actually answer. Definite answers (including "you work it out" →
  // calculated pricing, "no one else", "nothing agreed") get set; filler or a
  // non-answer ("not sure", "ok", "great", "correct", silence) leaves the
  // field unset rather than inventing a value from it. This is the last quick
  // pass before pricing, so don't push or re-ask — whatever is still
  // unanswered is taken as an unknown.
  const buildCombinedWrapInstruction = (
    ids: ChecklistQuestionId[],
    askCustomerName: boolean,
  ) => {
    // The customer's name rides along when it is still missing. Reported 12 Sep:
    // Motko asked "what's the customer's name and the site address?" and then,
    // in the very next breath, asked the wrap-up question instead — so the
    // contractor was never able to answer either. The detour was replacing an
    // in-flight question rather than joining it, because `toAsk` is
    // checklist-only and the name is not a checklist slot.
    //
    // Name only. Contact details and the site address stay out by decision
    // (#707): a trade mid-call does not know an email address, and the quote
    // editor already captures all three.
    const questions = [
      ...ids.map((id) => CHECKLIST_QUESTIONS[id]),
      ...(askCustomerName ? [CUSTOMER_NAME_QUESTION] : []),
    ].join(" ");
    return (
      `Before I price this up, quickly ask the contractor these remaining questions together, in one ` +
      `short natural turn — in your own voice, not read out verbatim: ${questions} ` +
      `Ask them all in a single breath as a brief wrap-up, then wait. Record ONLY what they actually ` +
      `answer. Definite answers get set — including "you work it out" (→ calculated pricing), "no one ` +
      `else", and "nothing agreed". But filler or a non-answer ("not sure", "ok", "great", "correct", ` +
      `silence) leaves that field unset — don't invent a value from it. This is a last quick pass, so ` +
      `don't push or re-ask; whatever's still unanswered is taken as an unknown. Ask only these, nothing new.`
    );
  };

  // THE ONE THING THE COMPACT ASK MAY NOT LOSE.
  //
  // buildCombinedWrapInstruction puts every outstanding required slot in a
  // single breath and then says, deliberately, "don't push or re-ask; whatever
  // is still unanswered is taken as an unknown". That is right for a scope
  // slot: the contractor is trying to end the call, an unknown crew or an
  // unknown set of dates still prices, and the job page flags it.
  //
  // The customer's name is not one of those. A quote cannot be SENT without it
  // -- the send blocks, which is why the intake prompt exempts it from the
  // question budget in as many words, "required to send the quote, not to
  // price the job". Bundled into the compact ask it inherited the no-re-ask
  // rule anyway, so a contractor who answered the other half of one two-part
  // question lost it for good.
  //
  // Reported 21 Sep, from a live call: "Has anything already been agreed with
  // the customer on cost -- a day rate, a fixed price, or a deposit? And who's
  // this quote for -- what's the customer's name?" The cost was answered, the
  // name was not, and nothing asked again.
  //
  // So: ONE more turn, for the name alone, and only when the compact ask
  // already went out and the name still is not there. Not a loop -- the ref
  // makes it once per call -- and not a new question, which is what keeps this
  // inside the wrap rather than reopening the conversation.
  const buildNameOnlyInstruction = () =>
    `They didn't give the customer's name. Ask just for that, in one short ` +
    `sentence -- "${CUSTOMER_NAME_QUESTION}" -- and nothing else. A quote can't be sent ` +
    `without it, so it's worth the one question. If they still don't give it, ` +
    `accept that and stop; don't ask a third time and don't ask anything new.`;

  // Pops and asks the next unanswered checklist question over the same
  // live call, or finishes the conversation once the queue is empty.
  const askNextQuestion = () => {
    const dc = dcRef.current;
    const nextId = followupQueueRef.current.shift();
    if (!nextId || !dc) {
      // A wrap that detoured to ask outstanding required slots concludes with
      // the reason it started with; an ordinary drained follow-up queue
      // resolves the reason fresh from the live signals.
      const reason = pendingWrapReasonRef.current ?? wrapReasonNow();
      pendingWrapReasonRef.current = null;
      // Through concludeOrAskRequired, never straight to finishConversation.
      // A drained queue means every CHECKLIST slot landed — it says nothing
      // about the customer's name, which is not a checklist slot. Reported
      // 13 Sep: a call answered all six, drained here, and ended without the
      // name ever being put. concludeOrAskRequired finishes immediately when
      // there is genuinely nothing left to ask, so this costs a wrap nothing.
      concludeOrAskRequired(reason);
      return;
    }
    questionAttemptsRef.current = 0;
    activeQuestionRef.current = nextId;
    setActiveQuestion(nextId);
    if (
      nextId !== "customer_name" &&
      REQUIRED_CHECKLIST_QUESTIONS.includes(nextId) &&
      !askedRequiredSlotsRef.current.includes(nextId)
    ) {
      askedRequiredSlotsRef.current.push(nextId);
    }
    sendResponse(dc, buildQuestionInstructions(nextId), { asksName: nextId === "customer_name" });
  };

  // Called once the initial free-form description phase ends (model called
  // finish_job, or the contractor tapped "Done"). Only asks whatever the
  // checklist above wasn't already covered — if everything was already
  // covered, it still goes through the required-slot gate, which is where the
  // customer's name is asked.
  const maybeStartFollowups = () => {
    const current = sowStateRef.current ?? EMPTY_SOW_STATE;
    // THE NAME FIRST, WHILE THE CONTRACTOR IS STILL IN THE FLOW.
    //
    // It used to be asked only at the very end, inside the wrap-up detour, which
    // is the one place a cap, a collision or an early update_sow can cut it off
    // -- and the one question a quote cannot be sent without. Asked here, at the
    // front of the follow-up queue, it is an ordinary question in an ordinary
    // turn, like crew and dates. If it does not land the wrap still carries it,
    // up to MAX_NAME_ASKS in all. Site address and contact details stay out of
    // the call (decision #707).
    const nameFirst: FollowupId[] =
      getMissingCustomerDetails(current).includes("customer_name") &&
      nameAskAttemptsRef.current < MAX_NAME_ASKS
        ? ["customer_name"]
        : [];
    const queue: FollowupId[] = [...nameFirst, ...getUnansweredChecklistQuestions(current)];
    if (queue.length === 0) {
      // Same reason as the drain in askNextQuestion: a complete checklist is
      // not a complete call. This used to finish outright, so a contractor who
      // covered all six slots while describing the job got no name question at
      // all — the detour that asks it never ran.
      concludeOrAskRequired(wrapReasonNow());
      return;
    }
    followupQueueRef.current = queue;
    phaseRef.current = "followup";
    setPhase("followup");
    askNextQuestion();
  };

  // Every way of ending the call — the model's wrap_up/finish_job, the
  // contractor's "Finish & price it up", or a hard cap — funnels through here.
  // None may end while any REQUIRED slot is still unanswered and unasked —
  // REQUIRED_CHECKLIST_QUESTIONS, which is five slots now (crew, duration,
  // materials_supply, working_dates, agreed_costs), not the three this comment
  // named for months. If any remain, we
  // detour to ask them ALL in one compact turn (buildCombinedWrapInstruction),
  // hard-bounded to WRAP_DETOUR_MAX_TURNS — not a per-slot loop — then conclude
  // with the reason the wrap started with. The two nice-to-have slots
  // (deadline, agreed_costs) never hold up a wrap the contractor initiated.
  const concludeOrAskRequired = (reason: WrapReason) => {
    if (endedRef.current) return;
    // Already mid-detour (e.g. a cap tripped, or Done was tapped again, while
    // the compact ask is out). An automatic re-trigger (another cap, a repeat
    // finish_job) must not stack a second ask — let the active detour's turn
    // bound / timeout conclude it. But a manual press is the contractor forcing
    // the issue: draft now from whatever's landed rather than leaving them stuck
    // behind an ask that never resolved.
    if (wrapDetourActiveRef.current) {
      if (reason === "manual") concludeWrapDetour();
      return;
    }
    const current = sowStateRef.current ?? EMPTY_SOW_STATE;
    // Only detour for required slots we haven't already put to the contractor
    // this call. A slot asked once but never landed a concrete value (e.g.
    // "just work it out") must NOT hold up the wrap — asked-once is enough; an
    // un-landed answer flows to the assumptions layer, exactly as designed.
    //
    // That filter answers "do we ask again?". It does NOT answer "did this call
    // end complete?", and reusing it for both is what made the flag lie — see
    // finishConversation, which now derives that from the SoW state itself.
    const toAsk = getUnansweredRequiredChecklistQuestions(current).filter(
      (id) => !askedRequiredSlotsRef.current.includes(id),
    );
    // The name is asked by the same detour rather than left to the model's
    // discretion — see buildCombinedWrapInstruction. It is not tracked in
    // askedRequiredSlotsRef, which is typed to checklist slots; it is bounded by
    // MAX_NAME_ASKS instead, which counts the early follow-up ask too, so a
    // contractor who was already asked is asked at most once more.
    const askCustomerName =
      getMissingCustomerDetails(current).includes("customer_name") &&
      nameAskAttemptsRef.current < MAX_NAME_ASKS;
    const dc = dcRef.current;
    if ((toAsk.length === 0 && !askCustomerName) || !dc) {
      // Nothing left to put to them, or the data channel is already gone so the
      // compact ask cannot be sent. Either way there is no detour to run;
      // whether the call ended complete is decided in finishConversation.
      void finishConversation(reason);
      return;
    }
    // DON'T TALK OVER THE QUESTION WE JUST ASKED.
    //
    // Reported 22 Sep, from a live call, and visible in the transcript as two
    // Motko turns with nothing between them:
    //
    //   MOTKO  "...Anything else you'd like to add?"
    //   MOTKO  "Just checking in with the last details: has anything already
    //           been agreed on cost...? And who's this quote for...?"
    //
    // The contractor was answering the first when the second started, and
    // said they were cut off. Nothing here was waiting for them: the model
    // calls wrap_up as its turn ends, or the question cap trips on the same
    // `response.done`, and concludeOrAskRequired sends the compact ask
    // straight away.
    //
    // This is the third appearance of one shape -- the wrap speaking over an
    // outstanding question. #714 was the detour replacing an in-flight ask for
    // the name; the turn bound was moved onto the CONTRACTOR'S turns on 12 Sep
    // for the same reason. Both fixed how the detour was COUNTED. Neither
    // stopped it being SENT while a question of ours was unanswered, which is
    // the part the contractor actually experiences.
    //
    // So the wrap is held, once, until they have had their turn. A manual
    // press is exempt: that is the contractor forcing the issue, and making
    // them wait for their own tap is the opposite of what it means.
    if (assistantAskedRef.current && deferredWrapRef.current === null && reason !== "manual") {
      deferredWrapRef.current = reason;
      if (deferredWrapTimerRef.current) clearTimeout(deferredWrapTimerRef.current);
      deferredWrapTimerRef.current = setTimeout(() => {
        // They said nothing at all. Release it rather than leaving the wrap
        // hanging on a reply that is not coming.
        if (endedRef.current) return;
        const held = deferredWrapRef.current;
        deferredWrapRef.current = null;
        assistantAskedRef.current = false;
        if (held !== null) concludeOrAskRequired(held);
      }, WRAP_DEFER_TIMEOUT_MS);
      return;
    }
    if (deferredWrapTimerRef.current) {
      clearTimeout(deferredWrapTimerRef.current);
      deferredWrapTimerRef.current = null;
    }

    pendingWrapReasonRef.current = reason;
    wrapDetourActiveRef.current = true;
    wrapDetourTurnsRef.current = 0;
    detourAskTransmittedRef.current = false;
    detourAskSpokenRef.current = false;
    detourAnswerHeardRef.current = false;
    armWrapDetourTimeout();
    phaseRef.current = "followup";
    setPhase("followup");
    const asked = sendResponse(dc, buildCombinedWrapInstruction(toAsk, askCustomerName), {
      detour: true,
      asksName: askCustomerName,
    });
    if (!asked) {
      // The channel closed between the check above and the send. Nothing was
      // put to the contractor, so nothing is marked asked, and there is no
      // point waiting out the backstop for an answer to a question that was
      // never voiced.
      concludeWrapDetour();
      return;
    }
    // Marked asked AFTER the send, not before it. Re-entrancy is already
    // guarded by wrapDetourActiveRef above, so the only thing this ref does is
    // record what was put to the contractor — and a slot marked before the ask
    // goes out is marked whether or not it ever does.
    for (const id of toAsk) {
      if (!askedRequiredSlotsRef.current.includes(id)) askedRequiredSlotsRef.current.push(id);
    }
    // #749's customer_name_asked is no longer set here. It meant "a request was
    // handed to sendResponse", which with the queue is not "anybody heard it";
    // it is now set when a spoken response follows the request going out (see
    // the response.done branch).
  };

  // (Re)arms the detour's wall-clock backstop. Called when the detour starts
  // and on each detour turn, so it only fires after genuine inactivity.
  const armWrapDetourTimeout = () => {
    if (wrapDetourTimerRef.current) clearTimeout(wrapDetourTimerRef.current);
    wrapDetourTimerRef.current = setTimeout(() => {
      if (wrapDetourActiveRef.current && !endedRef.current) {
        // Timed out (Fix 4): the compact required-slot ask went out but the
        // contractor never engaged before the backstop fired. Any required slot
        // still open is genuinely uncaptured, not a deliberate deflection.
        // finishConversation records which — this path no longer needs its own
        // copy of that computation, and having had one was the reason the
        // paths without one went unnoticed.
        concludeWrapDetour();
      }
    }, WRAP_DETOUR_TIMEOUT_MS);
  };

  // Sends the name-only follow-up, once, and reports whether it went out.
  // Returns false -- so the caller concludes as before -- when the name is not
  // outstanding, was never part of this detour, has already been chased, or
  // the channel has gone.
  const askForTheNameOnce = (): boolean => {
    // Only a RETRY: something must already have gone out asking for it, and the
    // call must not have used up its asks. The first ask is never this function's.
    if (nameAskAttemptsRef.current < 1 || nameAskAttemptsRef.current >= MAX_NAME_ASKS) return false;
    const current = sowStateRef.current ?? EMPTY_SOW_STATE;
    if (!getMissingCustomerDetails(current).includes("customer_name")) return false;
    const dc = dcRef.current;
    if (!dc) return false;
    if (!sendResponse(dc, buildNameOnlyInstruction(), { detour: true, asksName: true })) return false;
    // A fresh sub-ask: it has to be spoken and answered before the detour may
    // close, exactly as the first one did.
    detourAskTransmittedRef.current = false;
    detourAskSpokenRef.current = false;
    detourAnswerHeardRef.current = false;
    // The turn counter is wound back by exactly ONE, not reset: the contractor
    // gets a single go at the name and the wrap closes on it. Resetting to zero
    // would hand back the detour's whole allowance, which is a longer call than a
    // one-word answer needs. MAX_NAME_ASKS is what stops this ever running twice.
    wrapDetourTurnsRef.current = WRAP_DETOUR_MAX_TURNS - 1;
    armWrapDetourTimeout();
    return true;
  };

  // Ends a wrap-up detour: whatever the contractor gave to the compact ask has
  // been saved; draft now (un-landed required slots were already marked asked
  // and flow to the assumptions layer). Idempotent — the update_sow answer and
  // the turn-bound backstop both call it, whichever fires first.
  const concludeWrapDetour = () => {
    if (!wrapDetourActiveRef.current) return;
    wrapDetourActiveRef.current = false;
    if (wrapDetourTimerRef.current) {
      clearTimeout(wrapDetourTimerRef.current);
      wrapDetourTimerRef.current = null;
    }
    const reason = pendingWrapReasonRef.current ?? wrapReasonNow();
    pendingWrapReasonRef.current = null;
    void finishConversation(reason);
  };

  const finishConversation = async (reason: WrapReason) => {
    if (endedRef.current) return;
    endedRef.current = true;
    // What this call ended WITHOUT, derived from the final SoW state at the one
    // point every ending funnels through.
    //
    // It used to be accumulated instead, by whichever branch remembered: the
    // channel-already-gone path and the detour timeout set it, and nothing else
    // did. Both computed it from the set FILTERED by askedRequiredSlotsRef, so a
    // slot that was asked and never answered vanished from the flag as well as
    // from the detour — the call reported a clean wrap having captured nothing.
    //
    // Production, 1–3 Sep: three of the seven calls since this flag shipped
    // ended `wrap_incomplete: false` with `unasked_required: []` while missing
    // three or four required slots each — 30faef2a and 0662f78c both without a
    // crew answer AND without materials. `declined_slots` is empty on all 24
    // SoWs in the table, so not one of those was a refusal.
    //
    // Asked-once still governs whether we ASK again; it has no business
    // deciding whether we KNOW. Declines are already filtered out upstream by
    // getUnansweredChecklistQuestions, so a contractor who refused a slot does
    // not trip this.
    const finalSow = sowStateRef.current ?? EMPTY_SOW_STATE;
    wrapIncompleteSlotsRef.current = getUnansweredRequiredChecklistQuestions(finalSow);
    wrapReasonRef.current = reason;
    workingCueFiredRef.current = true;
    fireWorkingCue();
    updateCallState("finishing");
    cleanup();
    await draftQuote();
  };

  // Resolves the wrap reason from the live signals at the moment the model
  // (or a cap) decides to end — see resolveWrapReason. Used for the model's
  // own wrap_up/finish_job conclusions; manual and cap endings pass their
  // reason directly.
  const wrapReasonNow = (): WrapReason =>
    resolveWrapReason({
      manual: false,
      userSignaledDone: userDoneRef.current,
      questionsAsked: questionsAskedRef.current,
      elapsedMs: sessionStartedAtRef.current ? Date.now() - sessionStartedAtRef.current : 0,
    });

  // A tool call is "pending" from the moment its arguments arrive until its
  // handler has finished, which is after the function_call_output ack went out.
  //
  // WHY THE QUEUE HAS TO KNOW. response.done releases a queued request at once,
  // but the ack for the tool call that response contained is only sent after
  // `await adapter.persistDelta(...)`, a network write. Without this, a request
  // queued during the response goes out in that gap: a new response made against
  // a function call that has no output yet. Before the queue existed the ack
  // always came first, because nothing else was sending.
  //
  // finally{}, not just the happy path: a handler that throws or returns early
  // must still release the hold, or no response would ever be created again.
  const handleToolCall = async (name: string, callId: string, argsJson: string) => {
    toolCallsPendingRef.current += 1;
    try {
      await handleToolCallBody(name, callId, argsJson);
    } finally {
      // Clamped: cleanup() resets the count when a call ends, and a handler that
      // finishes afterwards must not drive it negative and undercount the next.
      toolCallsPendingRef.current = Math.max(0, toolCallsPendingRef.current - 1);
      queueMicrotask(() => pumpResponses(dcRef.current));
    }
  };

  const handleToolCallBody = async (name: string, callId: string, argsJson: string) => {
    const sessionKey = sessionKeyRef.current;
    const dc = dcRef.current;
    // A guest has no session key on purpose — only the account intake needs one
    // before it can fold a delta into its row.
    if (!dc || (adapter.mode === "account" && !sessionKey)) return;

    if (name === "update_sow") {
      toolTurnsRef.current += 1;
      let parsedArgs: unknown = {};
      try {
        parsedArgs = argsJson ? JSON.parse(argsJson) : {};
      } catch {
        // Malformed args — ack with nothing captured rather than dropping
        // the conversation.
      }

      let updated: SowState | null = null;
      try {
        updated = await adapter.persistDelta({
          sessionKey,
          current: sowStateRef.current,
          delta: parsedArgs,
        });
        setSowState(updated);
        sowStateRef.current = updated;
      } catch {
        // A single failed save shouldn't kill the live conversation — the
        // model will likely mention it again if it mattered.
      }

      sendToolAck(dc, callId, { ok: true });

      // The contractor answered the compact wrap-up ask (whatever landed is saved
      // above) — draft now, no per-slot loop. BUT ONLY IF IT IS ITS ANSWER.
      //
      // This used to read "any update_sow while a detour is active", and an
      // update_sow is just as often the tool call for the PREVIOUS answer: the
      // detour starts in the same breath as the reply that released it, and the
      // model's save for that reply lands a moment later. That is how session
      // 776fcf56 drafted 1.7 seconds after its last contractor turn, with no
      // Motko speech in between, and never asked the name. See the refs.
      //
      // Not the answer: the ack has gone, and nothing more is sent -- the
      // detour's own request is already queued or in flight, and a bare "carry
      // on" ahead of it would only produce an unscripted turn first.
      if (wrapDetourActiveRef.current) {
        if (detourAnswerHeardRef.current) {
          // The name is the one slot that blocks the send, so a missing one is
          // chased before the detour closes, not just on the turn bound.
          if (askForTheNameOnce()) return;
          concludeWrapDetour();
        }
        return;
      }

      if (phaseRef.current === "followup" && activeQuestionRef.current) {
        const stillUnanswered = updated
          ? activeQuestionRef.current === "customer_name"
            ? getMissingCustomerDetails(updated).includes("customer_name")
            : getUnansweredChecklistQuestions(updated).includes(activeQuestionRef.current)
          : true;
        if (!stillUnanswered) {
          askNextQuestion();
        } else {
          questionAttemptsRef.current += 1;
          if (questionAttemptsRef.current >= MAX_QUESTION_ATTEMPTS) {
            // Didn't land after a retry — move on rather than get stuck.
            askNextQuestion();
          } else {
            sendResponse(dc, buildQuestionInstructions(activeQuestionRef.current), {
              asksName: activeQuestionRef.current === "customer_name",
            });
          }
        }
        return;
      }

      sendResponse(dc);

      if (phaseRef.current === "description" && toolTurnsRef.current >= MAX_TOOL_TURNS) {
        maybeStartFollowups();
      }
      return;
    }

    if (name === "finish_job") {
      sendToolAck(dc, callId, { ok: true });
      if (phaseRef.current === "description") {
        maybeStartFollowups();
      } else {
        concludeOrAskRequired(wrapReasonNow());
      }
      return;
    }

    // The model asked the contractor their own name (only when it wasn't
    // already known) and is reporting it back — persist it against the account
    // so the next session can open by name, then carry on the conversation.
    if (name === "record_first_name") {
      let firstName = "";
      try {
        const parsed = argsJson ? (JSON.parse(argsJson) as { first_name?: unknown }) : {};
        if (typeof parsed.first_name === "string") firstName = parsed.first_name.trim();
      } catch {
        // Malformed args — ack and move on rather than dropping the call.
      }
      sendToolAck(dc, callId, { ok: true });
      if (firstName) adapter.recordFirstName?.(firstName);
      sendResponse(dc);
      return;
    }

    // The contractor named someone helping on the job who isn't on their team,
    // and gave their role + day rate (Task D). Persist them as a team member
    // so this same quote — completeSowConversation re-reads team_members at
    // draft time — and every future job can price them at their real rate,
    // then carry the conversation on.
    if (name === "record_person") {
      let name_ = "";
      let role: string | undefined;
      let dayRate: number | null = null;
      try {
        const parsed = argsJson
          ? (JSON.parse(argsJson) as { name?: unknown; role?: unknown; day_rate?: unknown })
          : {};
        if (typeof parsed.name === "string") name_ = parsed.name.trim();
        if (typeof parsed.role === "string" && parsed.role.trim()) role = parsed.role.trim();
        if (typeof parsed.day_rate === "number" && Number.isFinite(parsed.day_rate)) {
          dayRate = parsed.day_rate;
        }
      } catch {
        // Malformed args — ack and move on rather than dropping the call.
      }
      sendToolAck(dc, callId, { ok: true });
      if (name_ && dayRate != null && dayRate >= 0) {
        adapter.recordPerson?.({
          name: name_,
          ...(role ? { role } : {}),
          day_rate: dayRate,
        });
      }
      sendResponse(dc);
      return;
    }

    // The model's clean-conclusion tool (Task 3): it decided there's nothing
    // left worth asking, or the contractor said they're done. Ends the call —
    // but first (Task D) ensures the three required slots were asked, so a
    // clean wrap can never leave crew/duration/materials to surface as a flag.
    if (name === "wrap_up") {
      sendToolAck(dc, callId, { ok: true });
      concludeOrAskRequired(wrapReasonNow());
    }
  };

  const sendToolAck = (dc: RTCDataChannel, callId: string, output: unknown) => {
    // A frame can arrive as the channel is closing (teardown, cap, hang-up);
    // sending on a non-open channel throws, so skip rather than crash the turn.
    if (dc.readyState !== "open") return;
    dc.send(
      JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "function_call_output",
          call_id: callId,
          output: JSON.stringify(output),
        },
      }),
    );
  };

  // Fires a response.create, optionally overriding just this one response's
  // instructions (see the Realtime API's per-response instructions field) —
  // used to steer a single checklist question without touching the
  // session-level instructions set at call start.
  // Returns whether the response actually went out. A channel that exists but
  // is not open silently swallowed the ask before, which mattered for the wrap
  // detour: it would mark the slots asked, wait out the whole backstop, and
  // conclude — having never put anything to the contractor.
  //
  // "Went out" now includes "queued behind a response that is still running":
  // true means the request WILL be delivered, not that it has been spoken. A
  // request coalesced into one already queued also counts, since something is
  // coming that will answer it.
  const sendResponse = (
    dc: RTCDataChannel,
    instructions?: string,
    tags: { detour?: boolean; asksName?: boolean } = {},
  ): boolean => {
    if (dc.readyState !== "open") return false;

    const queue = responseQueueRef.current;
    if (instructions) {
      // An instructed request supersedes a bare "carry on": the bare one would
      // only produce a second, unscripted turn ahead of it.
      responseQueueRef.current = queue.filter((request) => request.instructions);
      responseQueueRef.current.push({ instructions, ...tags });
    } else if (queue.length === 0) {
      queue.push({});
    }
    // else: a bare request behind anything already queued is redundant -- every
    // tool ack in one turn would otherwise queue its own back-to-back response.

    // Deferred a microtask so everything requested in this tick is in the queue
    // before the first one is chosen. See responseActiveRef.
    queueMicrotask(() => pumpResponses(dc));
    return true;
  };

  // Sends the head of the queue if no response is running, and nothing
  // otherwise. The ONLY place a response.create is written to the channel, and it
  // writes at most one: the next goes out on the next response.done.
  const pumpResponses = (dc: RTCDataChannel | null) => {
    if (!dc || dc.readyState !== "open") return;
    if (responseActiveRef.current) return;
    if (toolCallsPendingRef.current > 0) return;
    const next = responseQueueRef.current.shift();
    if (!next) return;
    // Recorded when the request is SENT, which with the queue is not when it was
    // asked for. A name ask that is still waiting behind a running response has
    // not been put to anybody.
    if (next.detour) detourAskTransmittedRef.current = true;
    if (next.asksName) {
      nameAskAttemptsRef.current += 1;
      nameAskInFlightRef.current = true;
    }
    unconfirmedRequestRef.current = next;
    dc.send(
      JSON.stringify({
        type: "response.create",
        ...(next.instructions ? { response: { instructions: next.instructions } } : {}),
      }),
    );
  };

  // Auto-scroll the transcript when new text arrives, unless user has scrolled up
  useEffect(() => {
    const container = transcriptContainerRef.current;
    if (!container || !isAutoScrollEnabled) return;

    // Scroll to bottom
    container.scrollTop = container.scrollHeight;
  }, [displayTranscript, isAutoScrollEnabled]);

  // OBS-1 — the contractor leaves mid-call. This is the abandonment case that
  // matters most and the one nothing else can see: the row exists, the call was
  // running, and no wrap ever happens. `pagehide` rather than `beforeunload`
  // because it fires on a mobile tab being backgrounded and discarded, which is
  // how a phone actually loses a call.
  //
  // Best-effort by nature. A page torn down hard may not get the request out,
  // and that residue is exactly what a `voice_session_started` with no terminal
  // event represents — which is the comparison this pair exists to make
  // possible, so it is not worth contorting the page lifecycle to chase.
  useEffect(() => {
    const reportIfAbandoned = () => {
      if (abandonReportedRef.current || endedRef.current) return;
      if (!sessionKeyRef.current) return;
      abandonReportedRef.current = true;
      adapter.reportAbandoned?.({ sessionKey: sessionKeyRef.current, reason: "left" });
    };
    window.addEventListener("pagehide", reportIfAbandoned);
    return () => {
      window.removeEventListener("pagehide", reportIfAbandoned);
      // Unmounting without a wrap is the in-app equivalent — navigating to the
      // dashboard mid-call is a leave, not a completion.
      reportIfAbandoned();
    };
  }, [adapter]);

  // Clear transcript when a new session starts (when attempt increments).
  // This is an intentional synchronous state update: we need to clear the
  // transcript display when a new session starts, which is signaled by the
  // attempt counter incrementing. This is a valid side effect.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDisplayTranscript([]);
    transcriptRef.current = [];
    conversationTurnsRef.current = [];
    wrapIncompleteSlotsRef.current = [];
    responseQueueRef.current = [];
    responseActiveRef.current = false;
    toolCallsPendingRef.current = 0;
    nameAskAttemptsRef.current = 0;
    nameAskInFlightRef.current = false;
    detourAskTransmittedRef.current = false;
    detourAskSpokenRef.current = false;
    detourAnswerHeardRef.current = false;
    unconfirmedRequestRef.current = null;
    realtimeErrorsReportedRef.current = 0;
    setIsAutoScrollEnabled(true);
  }, [attempt]);

  useEffect(() => {
    // attempt 0 is the pre-permission explainer — don't mint a session or
    // touch the microphone until the contractor taps Start.
    if (attempt === 0) return;

    let cancelled = false;

    const connect = async () => {
      try {
        const { sessionKey, clientSecret, variant } = await adapter.startSession();
        if (cancelled) return;
        sessionKeyRef.current = sessionKey;
        intakeVariantRef.current = variant ?? "v1";

        let stream: MediaStream;
        try {
          // Request the browser's own echo canceller in addition to the
          // half-duplex gate — belt and braces against the device speaker
          // feeding TTS back into the mic (the "skips to next question" echo).
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        } catch (micErr) {
          // Distinguish "mic denied/busy/missing" from a downstream connection
          // failure so the recovery screen can offer the right next step.
          if (cancelled) return;
          setMicFailure(classifyMicError(micErr));
          setCallState("error");
          // OBS-1 — the job row already exists, minted before the secret was
          // requested, so a denied microphone leaves a session that started and
          // never finished. Reported as an abandonment rather than left as a
          // silent orphan row.
          adapter.reportAbandoned?.({ sessionKey: sessionKeyRef.current, reason: "mic_denied" });
          abandonReportedRef.current = true;
          return;
        }
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        startLevelMonitoring(stream);

        const pc = new RTCPeerConnection();
        pcRef.current = pc;
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));

        const remoteAudio = new Audio();
        remoteAudio.autoplay = true;
        pc.ontrack = (event) => {
          remoteAudio.srcObject = event.streams[0] ?? null;
        };

        const dc = pc.createDataChannel("oai-events");
        dcRef.current = dc;

        dc.onopen = () => {
          // Start the 6-minute hard cap from the moment the live call is
          // actually up — not from connect/permission time.
          sessionStartedAtRef.current = Date.now();
          updateCallState("listening");
          // Motko speaks first: kick off the opening assistant turn straight
          // away rather than waiting for the contractor to talk (semantic_vad
          // otherwise sits silent until it hears speech). The session
          // instructions tell it how to open — by name if known, else asking.
          sendResponse(dc);
        };

        dc.onmessage = (event) => {
          // Realtime frames are JSON, but a malformed/partial frame must not
          // throw out of this handler and kill the event loop — drop it.
          let data: {
            type: string;
            call_id?: string;
            name?: string;
            arguments?: string;
            transcript?: string;
            error?: { code?: unknown; type?: unknown; message?: unknown };
          };
          try {
            data = JSON.parse(event.data);
          } catch {
            return;
          }

          if (data.type === "input_audio_buffer.speech_started") {
            // The contractor has begun speaking since the detour's ask was heard.
            // Taken from speech_started rather than only from the transcript,
            // because the transcript of a turn can arrive AFTER the model's
            // response to it has already begun: waiting for it would hold the
            // detour open past the very update_sow that answers it.
            if (wrapDetourActiveRef.current && detourAskSpokenRef.current) {
              detourAnswerHeardRef.current = true;
            }
            hasSpokenRef.current = true;
            lastSpeechAtRef.current = Date.now();
            workingCueFiredRef.current = false;
            setSpeechActive(true);
            stopRotatingMessages();
            if (callStateRef.current !== "listening" && callStateRef.current !== "finishing") {
              updateCallState("listening");
            }
          } else if (data.type === "input_audio_buffer.speech_stopped") {
            // This event was arriving and being dropped. Without it the
            // "Hearing you…" indicator had nothing to turn it off, which is
            // half of why it was driven off the level instead (#386).
            setSpeechActive(false);
          } else if (data.type === "error") {
            // A Realtime error used to fall through every branch and vanish,
            // which is how a rejected response.create looked identical to one
            // that worked. Console first (the client-log ring buffer wraps it,
            // so a tester's report carries it), then one `events` row.
            const code =
              typeof data.error?.code === "string" && data.error.code
                ? data.error.code
                : typeof data.error?.type === "string" && data.error.type
                  ? data.error.type
                  : "unknown";
            const message = typeof data.error?.message === "string" ? data.error.message : "";
            console.warn("[realtime] error", code, message);
            // A response.create that lost a collision with a response the server
            // had already started (its auto-response, whose response.created had
            // not reached us yet) is PUT BACK, once, to go out after that
            // response ends. Left alone it is silently lost, and if it was the
            // wrap-up ask or the name, so is the question. Only this one code: any
            // other error is logged and left alone.
            if (code === "conversation_already_has_active_response") {
              responseActiveRef.current = true;
              const rejected = unconfirmedRequestRef.current;
              unconfirmedRequestRef.current = null;
              if (rejected && !rejected.retried) {
                // Undo what sending it recorded: it was not put to anybody.
                if (rejected.detour) detourAskTransmittedRef.current = false;
                if (rejected.asksName) {
                  nameAskAttemptsRef.current = Math.max(0, nameAskAttemptsRef.current - 1);
                  nameAskInFlightRef.current = false;
                }
                responseQueueRef.current.unshift({ ...rejected, retried: true });
              }
            }
            if (realtimeErrorsReportedRef.current < MAX_REALTIME_ERROR_EVENTS) {
              realtimeErrorsReportedRef.current += 1;
              void reportRealtimeError({
                run_id: sessionKeyRef.current,
                code,
                message,
                phase: phaseRef.current,
                wrap_detour_active: wrapDetourActiveRef.current,
              }).catch(() => {});
            }
          } else if (data.type === "response.created") {
            // The server's own marker that a response is running -- ours or its
            // auto-response. From here until response.done, requests queue.
            responseActiveRef.current = true;
            unconfirmedRequestRef.current = null;
            if (callStateRef.current !== "finishing") {
              fireWorkingCue();
              updateCallState("thinking");
              startRotatingMessages(THINKING_MESSAGES);
            }
          } else if (data.type === "output_audio_buffer.started") {
            // Playback has actually begun. This is the WebRTC transport's
            // "the speaker is emitting" signal — response.output_audio.delta,
            // which this branch used to key on, is never sent over WebRTC at
            // all, which is why the gate has never once closed. See #369.
            stopRotatingMessages();
            assistantAudioHold().beginAssistantAudio();
            if (callStateRef.current !== "finishing") updateCallState("speaking");
          } else if (
            data.type === "output_audio_buffer.stopped" ||
            data.type === "output_audio_buffer.cleared"
          ) {
            // The buffer drained (or was cleared by an interruption). Release
            // after the tail, and only NOW go back to listening — response.done
            // fired 2.5s ago and meant nothing about playback.
            assistantAudioHold().endAssistantAudio();
            if (callStateRef.current !== "finishing") {
              hasSpokenRef.current = false;
              workingCueFiredRef.current = false;
              // Clear it on the way back into listening rather than trusting
              // the last speech_stopped to have arrived. #369 is the standing
              // lesson here: a state that only ever gets cleared by an event
              // stays stuck for good the day that event does not come, and a
              // permanently-on "Hearing you…" is the exact defect being fixed.
              setSpeechActive(false);
              stopRotatingMessages();
              updateCallState("listening");
            }
          } else if (data.type === "response.function_call_arguments.done") {
            void handleToolCall(data.name ?? "", data.call_id ?? "", data.arguments ?? "{}");
          } else if (
            (data.type === "conversation.item.input_audio_transcription.completed" ||
              data.type === "response.output_audio_transcript.done") &&
            data.transcript
          ) {
            // Noise is not a turn. A breath on 8 Sep transcribed as a single
            // Korean syllable, was committed as a contractor turn, and the
            // model answered that empty turn by repeating its opener verbatim.
            // The flat transcript is filtered HERE as well as inside
            // appendTranscriptTurn because the two are meant to stay in
            // lockstep, and guarding only one of them is how they stop being.
            if (!carriesContent(data.transcript)) return;
            transcriptRef.current.push(data.transcript);
            // Keep the labelled parallel in lockstep — same event, same text,
            // now tagged with the speaker the event type implies.
            conversationTurnsRef.current = appendTranscriptTurn(
              conversationTurnsRef.current,
              {
                eventType: data.type,
                text: data.transcript,
                at: new Date().toISOString(),
              },
            );
            setDisplayTranscript([...conversationTurnsRef.current]);
            // Is a question of ours hanging in the air? Set from Motko's own
            // words, cleared the moment the contractor speaks — and a wrap
            // held behind one is released here, which is the whole point of
            // holding it. See concludeOrAskRequired.
            if (data.type === "response.output_audio_transcript.done") {
              assistantAskedRef.current = /\?\s*$/.test(data.transcript.trim());
            } else {
              assistantAskedRef.current = false;
              const held = deferredWrapRef.current;
              if (held !== null && !endedRef.current) {
                deferredWrapRef.current = null;
                if (deferredWrapTimerRef.current) {
                  clearTimeout(deferredWrapTimerRef.current);
                  deferredWrapTimerRef.current = null;
                }
                concludeOrAskRequired(held);
              }
            }
            // Latch a spoken "that's it / that's everything" so the wrap
            // reason logs as 'user' even if the model, rather than the
            // heuristic, is what ultimately calls wrap_up. Only the
            // contractor's own words count, never the assistant's read-back.
            if (
              data.type === "conversation.item.input_audio_transcription.completed" &&
              userSignaledCompletion(data.transcript)
            ) {
              userDoneRef.current = true;
            }
            // The wrap detour's turn bound, counted on the CONTRACTOR'S turns —
            // "they had two goes at the compact ask", which is what the bound
            // was always described as. Counting assistant turns instead let the
            // detour spend its whole allowance on its own question.
            if (
              data.type === "conversation.item.input_audio_transcription.completed" &&
              wrapDetourActiveRef.current &&
              !endedRef.current
            ) {
              // Only turns taken AFTER the ask was heard are the contractor's
              // "goes at it". The turn that released a held wrap, or any reply
              // to what was asked before the detour began, is not one -- it
              // used to be counted, so the detour had one real turn left and
              // an update_sow ended it before that.
              if (detourAskSpokenRef.current) {
                detourAnswerHeardRef.current = true;
                wrapDetourTurnsRef.current += 1;
                armWrapDetourTimeout();
                if (wrapDetourTurnsRef.current >= WRAP_DETOUR_MAX_TURNS) {
                  // Before the detour closes: the name, if it was asked for
                  // and still isn't there. See buildNameOnlyInstruction for why
                  // this one slot is different. Only on the TURN bound -- the
                  // timeout path means the contractor went quiet, and there is
                  // nobody to ask.
                  if (askForTheNameOnce()) return;
                  concludeWrapDetour();
                }
              }
            }
          } else if (data.type === "response.done") {
            // Each SPOKEN assistant turn counts toward the hard question cap.
            // Enforce both hard caps here so a model that never calls wrap_up
            // still can't loop forever: the call ends and prices from whatever's
            // been gathered.
            //
            // SPOKEN, NOT EVERY response.done. The Realtime API emits one for
            // every response, including the silent update_sow tool-call ones,
            // and each contractor answer produces both. Counting them all made
            // each answer cost two of the twelve: across 130 production calls
            // every one that ended on this cap had fewer than twelve spoken
            // turns, and session 776fcf56 hit it after six. See
            // is-spoken-response.ts. The raw count is kept beside it, so the
            // two can be compared on the same call.
            responsesTotalRef.current += 1;
            if (isSpokenResponse(data)) {
              questionsAskedRef.current += 1;
              // Spoken is what makes an ask an ask. A name request that went
              // out and was then followed by speech has been heard; one that
              // produced only a tool call, or was rejected, has not.
              if (nameAskInFlightRef.current) {
                nameAskInFlightRef.current = false;
                customerNameAskedRef.current = true;
              }
              if (wrapDetourActiveRef.current && detourAskTransmittedRef.current) {
                detourAskSpokenRef.current = true;
              }
            }
            // Whatever was running has finished: the next queued request, if
            // any, may go. Cleared HERE so a cap that ends the call below sees
            // a clean slate, and pumped AFTER the cap logic so it never speaks
            // into a call that logic just ended.
            responseActiveRef.current = false;
            if (wrapDetourActiveRef.current && !endedRef.current) {
              // The channel is alive, so push the inactivity backstop out rather
              // than firing it mid-conversation.
              //
              // IT DOES NOT COUNT A TURN. This used to increment the detour's
              // turn bound here, on `response.done` — which fires for the
              // ASSISTANT'S OWN speech, including the very turn that delivers
              // the detour question. With WRAP_DETOUR_MAX_TURNS at 2, asking the
              // question spent one of the contractor's two goes and a single
              // further assistant utterance spent the other, so the call could
              // end before they had answered at all. Reported 12 Sep: Motko
              // asked for the customer's name, asked the wrap-up question over
              // the top of it, and drafted — without the contractor getting a
              // word in. The bound is counted where the comment always said it
              // belonged, on the contractor's turns.
              armWrapDetourTimeout();
            } else if (!endedRef.current) {
              const elapsed = sessionStartedAtRef.current
                ? Date.now() - sessionStartedAtRef.current
                : 0;
              // Route caps through the same required-slot safety net as a manual
              // wrap: if a must-ask slot is still open, one compact detour asks
              // it before drafting (itself turn-bounded, so it can't reopen the
              // loop the cap exists to stop); otherwise it drafts immediately.
              if (questionsAskedRef.current >= MAX_ASSISTANT_QUESTIONS) {
                concludeOrAskRequired("cap_questions");
                return;
              }
              if (elapsed >= MAX_SESSION_MS) {
                concludeOrAskRequired("cap_time");
                return;
              }
            }
            if (!endedRef.current) pumpResponses(dcRef.current);

            // response.done means the model finished GENERATING. On the
            // instrumented run it landed at +724ms while the speaker played on
            // until +3213ms. Flipping to "listening" here is what opened the
            // mic into 2.5s of live speech, so it now defers to the audio
            // buffer whenever one is still playing. A response that produced no
            // audio at all (tool-only, text-only) has no hold, so it still
            // resolves here — otherwise the call would stall.
            if (
              callStateRef.current !== "finishing" &&
              !(holdRef.current?.assistantSpeaking() ?? false)
            ) {
              hasSpokenRef.current = false;
              workingCueFiredRef.current = false;
              stopRotatingMessages();
              updateCallState("listening");
            }
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        const sdpResponse = await fetch(
          "https://api.openai.com/v1/realtime/calls",
          {
            method: "POST",
            body: offer.sdp,
            headers: {
              Authorization: `Bearer ${clientSecret}`,
              "Content-Type": "application/sdp",
            },
          },
        );

        if (!sdpResponse.ok) {
          // The status and body are the only thing that says WHY. A rate limit, a
          // spent quota, a revoked key and a rejected SDP are indistinguishable
          // without them, and only one of the four is worth retrying.
          const detail = await sdpResponse.text().catch(() => "");
          const failure = classifyRealtimeConnectFailure(sdpResponse.status, detail);
          // Report it. Before this, a total voice outage produced no server-side
          // evidence at all — the first indication was a contractor getting in touch.
          void reportRealtimeConnectFailure(
            realtimeConnectFailureContext(failure, "job-intake"),
          );
          throw new Error(failure.message);
        }

        const answerSdp = await sdpResponse.text();
        await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
      } catch (err) {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : "We couldn't start the call — check your microphone permissions and try again.",
        );
        updateCallState("error");
        // OBS-1 — the connection failed after the row existed. Distinct from a
        // denied microphone, which the contractor can act on, and from a
        // pipeline failure, which happens after a call that did run.
        adapter.reportAbandoned?.({
          sessionKey: sessionKeyRef.current,
          reason: "connect_failed",
        });
        abandonReportedRef.current = true;
      }
    };

    void connect();

    return () => {
      cancelled = true;
      cleanup();
      stopRotatingMessages();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  // Kicks off (or retries) the live call: clears any prior failure and bumps
  // the attempt counter, which re-runs the connect effect above.
  const startCall = () => {
    setError(null);
    setMicFailure(null);
    setCallState("connecting");
    setAttempt((n) => n + 1);
  };

  // Typed-quote escape hatch, available from the explainer and every failure
  // state. Spins up an empty draft job and drops the contractor into the
  // quote editor — no microphone required.
  // Typed-quote escape hatch. Only offered when the mode can provide one —
  // creating a typed draft needs somewhere to put it, so a guest is shown an
  // inline account prompt (adapter.manualUnavailable) at the point of use
  // instead, and is never navigated away from what they were doing.
  const goManual = adapter.startManual
    ? () => {
        setManualPending(true);
        void (async () => {
          try {
            await adapter.startManual?.();
          } catch (err) {
            setManualPending(false);
            setError(
              err instanceof Error ? err.message : "Couldn't start a typed quote — try again.",
            );
          }
        })();
      }
    : undefined;

  const toggleMute = () => {
    if (!streamRef.current) return;
    const next = !muted;
    mutedRef.current = next;
    setMuted(next);
    applyMicGate();
  };

  // Handle scroll events to detect if user has scrolled up manually
  const handleTranscriptScroll = () => {
    const container = transcriptContainerRef.current;
    if (!container) return;

    // Check if user is at the bottom (within 10px threshold)
    const isAtBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight < 10;

    setIsAutoScrollEnabled(isAtBottom);
  };

  const statusLabel: Record<CallState, string> = {
    connecting: "Connecting…",
    listening: "Listening — talk me through the job",
    thinking: "Got it — one sec…",
    speaking: "Speaking…",
    finishing: "Got it — drafting your quote…",
    error: "Something went wrong",
  };

  const displayStatus = rotatingText ?? statusLabel[callState];
  // Driven by the server's own voice-activity detection, not by how loud the
  // room is.
  //
  // This used to read `micLevel > SPEECH_RMS_THRESHOLD`, which reports that the
  // ROOM is audible rather than that the contractor is. In a busy room the
  // level sits above a fixed threshold continuously, so the indicator was
  // permanently on — a confidence signal that is always on tells the contractor
  // nothing, and tells them it confidently.
  //
  // semantic_vad is what actually decides whether a turn happened, and its
  // speech_started/speech_stopped were already on the wire. Reading them means
  // the indicator agrees with the thing that acts on it. The level meter below
  // still uses micLevel: as a VU display that is exactly right.
  const hearingYou = callState === "listening" && speechActive;

  // Pre-permission explainer and mic-failure recovery live outside the live
  // call UI — the microphone is never requested until the contractor is on the
  // explainer and taps Start.
  if (attempt === 0 || micFailure) {
    return (
      <div className="flex flex-1 flex-col">
        <PageHeader
        backHref={adapter.backHref}
        backLabel={adapter.backLabel}
        action={adapter.headerAction}
      />
        {/* Anchored low rather than floating mid-screen: the explainer is read
            once and the button under it is the thing being reached for, so
            both belong in the lower third where a thumb already is. */}
        <main className="flex flex-1 flex-col items-center justify-end gap-6 p-6 pb-10">
          {/* The container is ALWAYS rendered — tests/acceptance/141 requires it
              present, empty and childless on this screen, and that contract is
              about the transcript feature existing rather than about a box
              being visible. So when it has nothing to show it carries no
              border, no fill and no padding, and collapses to nothing: the
              unlabelled white pill that used to sit above the mic with no
              label, no placeholder and no purpose (DEFECTS #6). */}
          <div
            ref={transcriptContainerRef}
            data-testid="voice-transcript"
            className={`w-full max-w-sm text-sm ${
              displayTranscript.length > 0
                ? "rounded-lg border border-border bg-surface p-3"
                : ""
            }`}
            style={{ maxHeight: "200px", overflowY: "auto" }}
            onScroll={handleTranscriptScroll}
          >
            {displayTranscript.map((turn, i) => (
              <TranscriptLine key={i} turn={turn} />
            ))}
          </div>
          {micFailure ? (
            <MicFailureScreen
              kind={micFailure}
              onRetry={startCall}
              onManual={goManual}
              manualLabel={goManual ? "Type the quote in instead" : undefined}
              manualPending={manualPending}
              manualSlot={adapter.manualUnavailable}
            />
          ) : (
            <MicExplainer
              intro="I'll say hello, then you talk me through the job — the rooms, the work, any materials — and I'll draft the quote for you. I'll ask to use your microphone next so I can hear you."
              startLabel="Start talking"
              onStart={startCall}
              onManual={goManual}
              manualLabel={goManual ? "Type the quote in instead" : undefined}
              manualPending={manualPending}
              // Deliberately NO account prompt here. This is the cold-launch
              // screen: nothing has been attempted yet, so there is nothing to
              // prompt about, and an unprompted "create an account" on the
              // first screen is the very thing this flow exists to remove. The
              // prompt appears on the mic-failure screen instead, where the
              // typed-quote alternative is actually being reached for.
            />
          )}
          {error && <p className="text-sm text-error">{error}</p>}
        </main>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader
        backHref={adapter.backHref}
        backLabel={adapter.backLabel}
        action={adapter.headerAction}
      />

      <main className="flex flex-1 flex-col items-center justify-center gap-6 p-6">
        {/* Live transcript display */}
        <div
          ref={transcriptContainerRef}
          data-testid="voice-transcript"
          className="w-full max-w-sm rounded-lg border border-border bg-surface p-3 text-sm"
          style={{ maxHeight: "200px", overflowY: "auto" }}
          onScroll={handleTranscriptScroll}
        >
          {displayTranscript.map((turn, i) => (
            <TranscriptLine key={i} turn={turn} />
          ))}
        </div>

        <div className="flex w-full max-w-sm flex-col items-center gap-6">
          <div className="flex flex-col items-center gap-2 text-center">
            <h1 className="text-2xl font-semibold">New job</h1>
            <p className="text-sm text-text-secondary" aria-live="polite">
              {callState === "finishing" && !pipelineFailed
                ? "Nearly there"
                : phase === "followup" && callState !== "finishing" && callState !== "error"
                  ? "Just a couple more things"
                  : displayStatus}
            </p>
          </div>

          {phase === "followup" && activeQuestion && callState !== "finishing" && (
            <Card className="flex w-full flex-col gap-1 text-center">
              <h2 className="text-xs font-medium uppercase tracking-wide text-text-secondary">
                Quick question
              </h2>
              <p className="text-base font-medium">{followupQuestionText(activeQuestion)}</p>
            </Card>
          )}

          {sowState && sowState.rooms.length > 0 && (
            <Card className="flex w-full flex-col gap-2 text-sm">
              <h2 className="text-xs font-medium uppercase tracking-wide text-text-secondary">
                Scope so far
              </h2>
              <ul className="flex flex-col gap-1">
                {sowState.rooms.map((room, i) => (
                  <li key={i}>
                    <span className="font-medium">{room.name}</span>
                    {room.dimensions ? ` (${room.dimensions})` : ""}
                    {room.work_items.length > 0 && (
                      <span className="text-text-secondary">
                        {" — "}
                        {room.work_items.join(", ")}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {/* Live-call orb — only while the mic is actually live. The staged
              write-up/pricing screen and the failure screen replace it once
              the call wraps. */}
          {callState !== "finishing" && callState !== "error" && (
            /* The mic block owns its own row with clearance above and below.
               The two `animate-ping` rings that used to live here are gone:
               Tailwind's ping scales to 2x its own box, so an h-24 ring inside
               an h-32 container reached ~h-48 and bled over the scope card
               above it — the halo could not be "capped" without replacing the
               animation, and the meter below is a better signal anyway. A
               trade needs proof the mic is HEARING them, and a pulse that runs
               identically in silence is not that. */
            <div className="my-8 flex h-32 w-32 shrink-0 items-center justify-center">
              <div
                className={`flex h-20 w-20 items-center justify-center rounded-full p-5 transition-colors duration-150 ${
                  callState === "listening"
                    ? "bg-accent shadow-mic-glow"
                    : callState === "speaking"
                      ? "animate-pulse bg-accent"
                      : callState === "thinking"
                        ? "animate-pulse bg-accent/50"
                        : "bg-accent/50"
                }`}
              >
                {callState === "listening" ? (
                  <MicLevelMeter level={micLevel} />
                ) : (
                  <span className="text-sm font-medium text-accent-foreground">
                    {callState === "connecting" ? "…" : ""}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* BELOW the circle, not inside it. Inside, it was competing with the
              thing it describes and had nowhere to grow; below, it can say
              which of the two listening states this is. `aria-live` moved here
              with it — this line is the one that actually changes. */}
          {callState !== "finishing" && callState !== "error" && (
            <p className="text-sm text-ink-secondary" aria-live="polite">
              {callState === "connecting"
                ? "Connecting…"
                : callState === "speaking"
                  ? "Speaking"
                  : callState === "listening"
                    ? hearingYou
                      ? "Listening — I can hear you"
                      : "Listening — go ahead"
                    : "Live"}
            </p>
          )}

          {/* Manual wrap. The model calling wrap_up is no longer the only way
              out of the call: the contractor can end it themselves the instant
              they're done, so they never sit watching a live orb while the
              model dithers about wrapping. This routes through
              concludeOrAskRequired, not straight to teardown: if a must-ask slot
              (crew / pricing-mode / materials) is still open, one compact
              wrap-up question asks it before drafting — otherwise it ends the
              call immediately, same as before. */}
          {(callState === "listening" || callState === "speaking" || callState === "thinking") && (
            <div className="flex w-full max-w-xs flex-col items-center gap-3">
              <Button
                type="button"
                variant="primary"
                onClick={() => concludeOrAskRequired("manual")}
                className="w-full"
              >
                Finish &amp; price it up
              </Button>
              {/* A secondary button, not an underlined link. Muting mid-call is
                  a real action taken one-handed, often in gloves — it needs a
                  target, and a text link beside a full-width primary reads as
                  a footnote rather than the other thing you can do. */}
              <Button
                type="button"
                variant="secondary"
                onClick={toggleMute}
                className="w-full"
              >
                {muted ? "Unmute" : "Mute"}
              </Button>
            </div>
          )}

          {/* Staged write-up → pricing progress. Drafting kicks off
              automatically the instant the call wraps — no button to press —
              and the contractor watches the two stages tick before being taken
              straight to the quote. */}
          {callState === "finishing" && !pipelineFailed && (
            <div className="flex w-full flex-col gap-4" aria-live="polite">
              {FINISH_STAGES.map((label, i) => {
                const done = finishStage > i;
                const active = finishStage === i;
                return (
                  <div key={label} className="flex items-center gap-3">
                    <span
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                        done
                          ? "bg-accent text-accent-foreground"
                          : active
                            ? "bg-accent/15 text-accent"
                            : "bg-surface-hover text-text-secondary"
                      }`}
                    >
                      {done ? (
                        "✓"
                      ) : active ? (
                        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-accent border-t-transparent" />
                      ) : (
                        i + 1
                      )}
                    </span>
                    <span
                      className={`text-sm ${
                        active || done ? "font-medium" : "text-text-secondary"
                      }`}
                    >
                      {label}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Stall / failure recovery — nothing spoken is lost. Retry
              re-prices from the same transcript; Save and finish later persists
              it and steps away. */}
          {callState === "error" && pipelineFailed && (
            <div className="flex w-full flex-col items-center gap-4 text-center">
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium">This is taking longer than it should.</p>
                <p className="text-xs text-text-secondary">{adapter.failureBody}</p>
              </div>
              <div className="flex w-full flex-col gap-2">
                <Button type="button" variant="primary" onClick={retry}>
                  Retry
                </Button>
                {adapter.saveForLater && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={saveForLater}
                    disabled={savingForLater}
                  >
                    {savingForLater ? "Saving…" : "Save and finish later"}
                  </Button>
                )}
              </div>
            </div>
          )}

          {error && callState === "error" && !pipelineFailed && (
            <div className="flex flex-col items-center gap-2 text-center">
              <p className="text-sm text-error">{error}</p>
              <button
                type="button"
                onClick={retry}
                className="inline-flex min-h-11 items-center text-sm font-medium text-accent underline underline-offset-4 hover:text-accent-hover"
              >
                Try again
              </button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
