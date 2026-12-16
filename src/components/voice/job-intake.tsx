"use client";

import { useEffect, useRef, useState } from "react";
import {
  classifyRealtimeConnectFailure,
  realtimeConnectFailureContext,
} from "@/lib/realtime-connect-failure";
import { reportRealtimeConnectFailure, reportRealtimeError } from "@/app/actions";
import type { JobIntakeAdapter } from "@/components/voice/job-intake-adapter";
import { type SowState } from "@/lib/schemas/sow";
import { LiveChecklist } from "@/components/voice/live-checklist";
import type { Ask } from "@/lib/voice/ask-policy";
import { isPlausibleLatency } from "@/lib/voice/latency";
import {
  followupQuestionText,
  initialMachineState,
  silenceElapsed,
  step,
  type FinishSummary,
  type MachineCommand,
  type MachineInput,
  type MachineState,
  type Phase,
  type FollowupId,
  type StepResult,
  type TimerId,
} from "@/lib/voice/intake-machine";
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
import * as haptics from "@/lib/haptics";

type CallState =
  | "connecting"
  | "listening"
  | "thinking"
  | "speaking"
  | "finishing"
  | "error";

// What the controller holds is the WebRTC plumbing, the audio, and what is on
// screen. The conversation itself -- phases, caps, the follow-up queue, the wrap
// detour, the name asks, the response.create queue -- is the machine in
// src/lib/voice/intake-machine.ts, and its constants live there.

// How long the mic has to sit below the speech threshold, after speech has
// happened, before we treat the contractor as "done talking for now" and
// react — as opposed to a normal mid-thought pause. OpenAI's own
// semantic_vad ends the turn server-side too, but that round trip can lag;
// this local heuristic is what removes the dead-air feeling. Range asked
// for is ~2.5–3s — tune against a real device/mic if it feels early/late.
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

// The machine takes its clock as an input; this is the one place it is read.
const wallClock = (): number => Date.now();

// The summary a re-draft falls back to if the call never reached `finish`
// (it always has, today; this keeps retry() total).
const summaryFromMachine = (state: MachineState): FinishSummary => ({
  reason: state.wrapReason,
  sow: state.sow,
  questionsAsked: state.questionsAsked,
  responsesTotal: state.responsesTotal,
  requiredSlotsAsked: state.askedRequiredSlots,
  unaskedRequired: state.wrapIncompleteSlots,
  customerNameAsked: state.customerNameAsked,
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
  // v2: the ask being put now (VOICE-8's live checklist), and which path this is.
  const [currentAsk, setCurrentAsk] = useState<Ask | null>(null);
  const [isV2, setIsV2] = useState(false);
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
  // THE CONVERSATION. One pure machine (VOICE-4) holds every counter, queue and
  // flag the call is decided by; `feed` steps it and `execute` does what it asks.
  // `machineTimersRef` holds the two timers it can arm, keyed by its own ids.
  const machineRef = useRef<MachineState>(initialMachineState());
  const machineTimersRef = useRef<Partial<Record<TimerId, ReturnType<typeof setTimeout>>>>({});
  // What the call ended with, held so retry() can re-draft after a network blip.
  const summaryRef = useRef<FinishSummary | null>(null);
  // v2: saves run in the background, one after another, so they never hold speech
  // (VOICE-7) but still land in order. The draft waits for them.
  const persistChainRef = useRef<Promise<unknown>>(Promise.resolve());
  // VOICE-7: when the server last heard the contractor stop, and the reply
  // latencies measured from it.
  const speechStoppedAtRef = useRef<number | null>(null);
  const turnLatenciesRef = useRef<number[]>([]);
  // Mirrors finishStage synchronously so the pipeline catch block can tag the
  // failure with whichever stage was on screen when it broke. stageTimerRef
  // holds the cosmetic stage-advance timer so it can be cancelled on
  // success/failure.
  const finishStageRef = useRef(0);
  const stageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

    if (
      silenceElapsed({
        hasSpoken: hasSpokenRef.current,
        lastSpeechAt: lastSpeechAtRef.current,
        now,
      })
    ) {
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
    // Nothing queued survives the call it was queued in, and no timer the
    // machine armed outlives it.
    clearMachineTimer("detour");
    clearMachineTimer("defer");
    feed({ type: "call_torn_down" });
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
    const summary = summaryRef.current ?? summaryFromMachine(machineRef.current);

    if (stageTimerRef.current) clearTimeout(stageTimerRef.current);
    stageTimerRef.current = setTimeout(() => setStage(1), STAGE_ADVANCE_MS);

    try {
      await withTimeout(
        adapter.complete({
          sessionKey,
          sow: summary.sow,
          transcript: transcriptRef.current.join("\n"),
          conversationTurns: conversationTurnsRef.current,
          wrapReason: summary.reason,
          questionsAsked: summary.questionsAsked,
          responsesTotal: summary.responsesTotal,
          requiredSlotsAsked: summary.requiredSlotsAsked,
          unaskedRequired: summary.unaskedRequired,
          customerNameAsked: summary.customerNameAsked,
          turnLatenciesMs: turnLatenciesRef.current,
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

  // THE ONE PLACE THE CONVERSATION IS DECIDED.
  //
  // Everything between the Realtime events and what is said back -- the question
  // cap, the follow-up queue, the wrap detour, the held wrap, the name asks, the
  // one-owner response.create queue -- lives in the pure machine
  // (src/lib/voice/intake-machine.ts, VOICE-4). This component feeds it events
  // and does what it asks: write to the data channel, run a timer, save a delta,
  // end the call. It keeps no conversation counter of its own.
  const feed = (input: MachineInput): StepResult => {
    const result = step(machineRef.current, input, {
      now: wallClock(),
      channelOpen: dcRef.current?.readyState === "open",
    });
    machineRef.current = result.state;
    for (const command of result.commands) execute(command);
    return result;
  };

  const clearMachineTimer = (id: TimerId) => {
    const handle = machineTimersRef.current[id];
    if (handle !== undefined) clearTimeout(handle);
    delete machineTimersRef.current[id];
  };

  const execute = (command: MachineCommand) => {
    switch (command.type) {
      case "send_response_create": {
        const dc = dcRef.current;
        if (!dc || dc.readyState !== "open") return;
        dc.send(
          JSON.stringify({
            type: "response.create",
            ...(command.instructions || command.toolChoice
              ? {
                  response: {
                    ...(command.instructions ? { instructions: command.instructions } : {}),
                    ...(command.toolChoice ? { tool_choice: command.toolChoice } : {}),
                  },
                }
              : {}),
          }),
        );
        return;
      }
      case "send_tool_ack": {
        // A frame can arrive as the channel is closing (teardown, cap, hang-up);
        // sending on a non-open channel throws, so skip rather than crash the turn.
        const dc = dcRef.current;
        if (!dc || dc.readyState !== "open") return;
        dc.send(
          JSON.stringify({
            type: "conversation.item.create",
            item: {
              type: "function_call_output",
              call_id: command.callId,
              output: JSON.stringify(command.output),
            },
          }),
        );
        return;
      }
      case "persist_delta": {
        const { callId, current, delta } = command;
        const run = async () => {
          let updated: SowState | null = null;
          try {
            updated = await adapter.persistDelta({
              sessionKey: sessionKeyRef.current,
              current,
              delta,
            });
          } catch {
            // A single failed save shouldn't kill the live conversation — the
            // model will likely mention it again if it mattered.
          }
          feed({ type: "delta_persisted", callId, sow: updated });
        };
        if (machineRef.current.variant === "v2") {
          // In order, off the speech path.
          persistChainRef.current = persistChainRef.current.then(run, run);
        } else {
          void run();
        }
        return;
      }
      case "set_ask":
        setCurrentAsk(command.ask);
        return;
      case "start_timer": {
        clearMachineTimer(command.id);
        machineTimersRef.current[command.id] = setTimeout(() => {
          delete machineTimersRef.current[command.id];
          feed({ type: "timer", id: command.id });
        }, command.ms);
        return;
      }
      case "cancel_timer":
        clearMachineTimer(command.id);
        return;
      case "set_sow":
        setSowState(command.sow);
        return;
      case "set_phase":
        setPhase(command.phase);
        return;
      case "set_active_question":
        setActiveQuestion(command.id);
        return;
      case "record_first_name":
        adapter.recordFirstName?.(command.firstName);
        return;
      case "record_person":
        adapter.recordPerson?.(command.person);
        return;
      case "realtime_error":
        if (command.report) {
          void reportRealtimeError({
            run_id: sessionKeyRef.current,
            code: command.code,
            message: command.message,
            phase: command.phase,
            wrap_detour_active: command.wrapDetourActive,
          }).catch(() => {});
        }
        return;
      case "finish":
        // Every way of ending the call funnels here: the model's wrap_up/
        // finish_job, the contractor's "Finish & price it up", or a hard cap.
        endedRef.current = true;
        summaryRef.current = command.summary;
        workingCueFiredRef.current = true;
        fireWorkingCue();
        updateCallState("finishing");
        cleanup();
        if (machineRef.current.variant === "v2") {
          // The draft reads the saved SoW, so let any background save land first
          // (bounded, so a stuck one cannot hold the draft).
          void Promise.race([
            persistChainRef.current,
            new Promise((resolve) => setTimeout(resolve, 5_000)),
          ]).then(() => draftQuote());
        } else {
          void draftQuote();
        }
        return;
    }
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
    summaryRef.current = null;
    turnLatenciesRef.current = [];
    speechStoppedAtRef.current = null;
    setCurrentAsk(null);
    // A new attempt is a new conversation: the machine starts from nothing.
    machineRef.current = step(machineRef.current, { type: "reset" }, {
      now: wallClock(),
      channelOpen: false,
    }).state;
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
        feed({ type: "session_started", variant: variant ?? "v1" });
        setIsV2((variant ?? "v1") === "v2");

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
          updateCallState("listening");
          // The machine starts the 6-minute hard cap from the moment the live call
          // is actually up -- not from connect/permission time -- and asks for the
          // opener: Motko speaks first rather than waiting for the contractor
          // (semantic_vad otherwise sits silent until it hears speech). The
          // session instructions tell it how to open.
          feed({ type: "channel_opened" });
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
            // The machine learns the contractor has begun speaking (it releases a
            // held wrap and lets a wrap detour be answered). Taken from
            // speech_started rather than only from the transcript, because the
            // transcript of a turn can arrive AFTER the model's response to it has
            // already begun.
            feed({ type: "speech_started" });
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
            speechStoppedAtRef.current = wallClock();
          } else if (data.type === "error") {
            // A Realtime error used to fall through every branch and vanish,
            // which is how a rejected response.create looked identical to one
            // that worked. Console first (the client-log ring buffer wraps it,
            // so a tester's report carries it), then one `events` row -- the
            // machine decides whether it is reported and re-queues a collision.
            const code =
              typeof data.error?.code === "string" && data.error.code
                ? data.error.code
                : typeof data.error?.type === "string" && data.error.type
                  ? data.error.type
                  : "unknown";
            const message = typeof data.error?.message === "string" ? data.error.message : "";
            console.warn("[realtime] error", code, message);
            feed({ type: "error", code, message });
          } else if (data.type === "response.created") {
            feed({ type: "response_created" });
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
            if (speechStoppedAtRef.current !== null) {
              const latency = wallClock() - speechStoppedAtRef.current;
              speechStoppedAtRef.current = null;
              if (isPlausibleLatency(latency)) turnLatenciesRef.current.push(latency);
            }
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
            // A guest has no session key on purpose — only the account intake
            // needs one before it can fold a delta into its row.
            const cannotAct =
              dcRef.current === null ||
              (adapter.mode === "account" && !sessionKeyRef.current);
            feed({
              type: "tool_call",
              name: data.name ?? "",
              callId: data.call_id ?? "",
              args: data.arguments ?? "{}",
              skip: cannotAct,
            });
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
            // The machine owns what the words mean: whether a question of ours is
            // hanging, a held wrap released, "that's it" latched, a wrap detour's
            // turn counted.
            feed({
              type: "transcript",
              speaker:
                data.type === "response.output_audio_transcript.done" ? "assistant" : "contractor",
              text: data.transcript,
            });
          } else if (data.type === "response.done") {
            // The machine counts SPOKEN turns toward the hard caps (VOICE-1), pumps
            // the queue and ends the call on a cap. `skipUiTail` is the original
            // early return: a cap that started a detour or ended the call does not
            // flip the screen back to "listening".
            const result = feed({ type: "response_done", event: data });
            if (result.skipUiTail) return;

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

          {isV2 ? (
            callState !== "finishing" && callState !== "error" && (
              <LiveChecklist sow={sowState} ask={currentAsk} />
            )
          ) : (
            <>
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

            </>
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
                onClick={() => feed({ type: "finish_pressed" })}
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
