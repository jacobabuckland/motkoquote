"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatGBP } from "@/lib/format";
import type { SowDelta, SowState } from "@/lib/schemas/sow";
import {
  deltaForAnswer,
  openGaps,
  type GapAnswer,
  type GapId,
} from "@/lib/voice/talk-first/gaps";

// VOICE-10 (spike): talk-first capture. No spoken assistant. The contractor
// taps to record, talks until they tap Done, and the screen asks for whatever
// they did not say. A prototype for the VOICE-5 comparison, behind voice_v2.

/** Everything the screen needs from outside it, so it renders without a server. */
export type TalkFirstAdapter = {
  start: () => Promise<{ jobId: string }>;
  transcribe: (audio: Blob) => Promise<{ text: string }>;
  extract: (input: { jobId: string; transcript: string }) => Promise<{ sowState: SowState }>;
  persistDelta: (input: { jobId: string; delta: SowDelta }) => Promise<{ sowState: SowState }>;
  complete: (input: {
    jobId: string;
    transcript: string;
    unaskedRequired: Array<"crew" | "duration" | "materials_supply" | "material_prices" | "working_dates">;
  }) => Promise<void>;
  report?: (input: {
    jobId: string;
    recordMs: number;
    gapsAfterExtraction: number;
    taps: number;
    gapsLeft: number;
    msToDraft: number;
  }) => void;
  backHref?: string;
};

/** Hard stop, so a take always fits the 1 MB server-action body at 24 kbps. */
export const TALK_FIRST_MAX_SECONDS = 150;

type Phase = "idle" | "recording" | "working" | "review" | "drafting" | "error";

const GAP_TITLE: Record<GapId, string> = {
  customer_name: "Customer's name",
  duration: "How do you want this priced?",
  crew: "Who's on the job?",
  materials_supply: "Who's supplying the materials?",
  material_prices: "Material prices",
  working_dates: "When are you working on it?",
};

const pickMimeType = (): string | undefined => {
  if (typeof MediaRecorder === "undefined") return undefined;
  return ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((type) =>
    MediaRecorder.isTypeSupported?.(type),
  );
};

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** One line per thing the extraction pass caught, so the contractor can see it. */
const capturedLines = (sow: SowState): string[] => {
  const lines: string[] = [];
  if (sow.job_type) lines.push(`Job: ${sow.job_type}`);
  const roomItems = sow.rooms.reduce((count, room) => count + room.work_items.length, 0);
  if (roomItems > 0) lines.push(`${roomItems} work item${roomItems === 1 ? "" : "s"} noted`);
  if (sow.pricing?.mode === "fixed" && sow.pricing.fixed_amount) {
    lines.push(`Price: fixed ${formatGBP(sow.pricing.fixed_amount)} before VAT`);
  } else if (sow.pricing?.mode === "days") {
    lines.push("Price: day rate");
  } else if (sow.pricing?.mode === "calculated") {
    lines.push("Price: worked out from your rates");
  }
  if (sow.labour_plan?.crew_description) lines.push(`Crew: ${sow.labour_plan.crew_description}`);
  if (sow.materials_supply?.responsibility) {
    const who = { contractor: "you", customer: "the customer", split: "split" }[
      sow.materials_supply.responsibility
    ];
    lines.push(`Materials: ${who}`);
  }
  if (sow.labour_plan?.working_dates) lines.push(`Dates: ${sow.labour_plan.working_dates}`);
  if (sow.customer_name) lines.push(`Customer: ${sow.customer_name}`);
  return lines;
};

export const TalkFirstCapture = ({ adapter }: { adapter: TalkFirstAdapter }) => {
  const [phase, setPhase] = useState<Phase>("idle");
  const [seconds, setSeconds] = useState(0);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sow, setSow] = useState<SowState | null>(null);
  const [transcript, setTranscript] = useState("");
  const [busyGap, setBusyGap] = useState<GapId | null>(null);

  const jobIdRef = useRef<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef(0);
  const recordMsRef = useRef(0);
  const tapsRef = useRef(0);
  const gapsAfterExtractionRef = useRef(0);

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (tickRef.current) clearInterval(tickRef.current);
    tickRef.current = null;
  }, []);

  useEffect(() => stopTracks, [stopTracks]);

  const process = useCallback(
    async (audio: Blob) => {
      setPhase("working");
      try {
        setStatus("Setting up your job…");
        const { jobId } = await adapter.start();
        jobIdRef.current = jobId;

        setStatus("Writing down what you said…");
        const { text } = await adapter.transcribe(audio);
        if (!text.trim()) {
          setError("I couldn't hear anything in that. Try again, a bit closer to the phone.");
          setPhase("error");
          return;
        }
        setTranscript(text);

        setStatus("Picking out the job…");
        const { sowState } = await adapter.extract({ jobId, transcript: text });
        setSow(sowState);
        gapsAfterExtractionRef.current = openGaps(sowState).length;
        setPhase("review");
      } catch (caught) {
        setError(
          caught instanceof Error && caught.message
            ? caught.message
            : "Something went wrong. Your recording hasn't been lost to anyone else; try again.",
        );
        setPhase("error");
      }
    },
    [adapter],
  );

  const finishRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === "inactive") return;
    recordMsRef.current = Date.now() - startedAtRef.current;
    recorder.stop();
  }, []);

  const startRecording = useCallback(async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = pickMimeType();
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 24_000,
      });
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        stopTracks();
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || mimeType || "audio/webm" });
        void process(blob);
      };
      recorderRef.current = recorder;
      recorder.start();
      startedAtRef.current = Date.now();
      setSeconds(0);
      setPhase("recording");
      tickRef.current = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setSeconds(elapsed);
        if (elapsed >= TALK_FIRST_MAX_SECONDS) finishRecording();
      }, 500);
    } catch {
      stopTracks();
      setError("I can't get to the microphone. Allow it in your browser settings and try again.");
      setPhase("error");
    }
  }, [finishRecording, process, stopTracks]);

  const answer = useCallback(
    async (gap: GapId, tapped: GapAnswer) => {
      const jobId = jobIdRef.current;
      if (!jobId || !sow) return;
      setBusyGap(gap);
      try {
        const { sowState } = await adapter.persistDelta({ jobId, delta: deltaForAnswer(tapped, sow) });
        tapsRef.current += 1;
        setSow(sowState);
      } catch {
        setError("That didn't save. Try the card again.");
      } finally {
        setBusyGap(null);
      }
    },
    [adapter, sow],
  );

  const gaps = useMemo(() => (sow ? openGaps(sow) : []), [sow]);

  const draft = useCallback(async () => {
    const jobId = jobIdRef.current;
    if (!jobId || !sow) return;
    setPhase("drafting");
    setError(null);
    const stillOpen = openGaps(sow);
    try {
      adapter.report?.({
        jobId,
        recordMs: recordMsRef.current,
        gapsAfterExtraction: gapsAfterExtractionRef.current,
        taps: tapsRef.current,
        gapsLeft: stillOpen.length,
        msToDraft: Date.now() - startedAtRef.current,
      });
      await adapter.complete({
        jobId,
        transcript,
        unaskedRequired: stillOpen.filter(
          (id): id is Exclude<GapId, "customer_name"> => id !== "customer_name",
        ),
      });
    } catch {
      setError("I couldn't draft the quote. Your answers are saved, so try again.");
      setPhase("review");
    }
  }, [adapter, sow, transcript]);

  return (
    <div className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 px-5 py-6">
      <header className="flex flex-col gap-1">
        <p className="text-xs font-semibold text-ink-2">New quote</p>
        <h1 className="display text-2xl font-bold">Talk me through the job</h1>
        <p className="text-sm text-ink-2">
          Say it all in one go. I&apos;ll ask for anything you miss on screen.
        </p>
      </header>

      {(phase === "idle" || phase === "recording") && (
        <Card className="flex flex-col items-center gap-4 py-8">
          {phase === "recording" ? (
            <>
              <p className="display text-4xl font-bold tabular-nums" aria-live="off">
                {clock(seconds)}
              </p>
              <p className="text-sm text-ink-2" role="status">
                Recording… tap Done when you&apos;ve said it all.
              </p>
              <Button type="button" variant="primary" onClick={finishRecording}>
                Done
              </Button>
            </>
          ) : (
            <>
              <p className="text-sm text-ink-2">
                Up to {Math.floor(TALK_FIRST_MAX_SECONDS / 60)}½ minutes.
              </p>
              <Button type="button" variant="primary" onClick={() => void startRecording()}>
                Start talking
              </Button>
            </>
          )}
        </Card>
      )}

      {phase === "working" && (
        <Card className="flex flex-col items-center gap-3 py-8">
          <p role="status" className="text-sm text-ink-2">
            {status}
          </p>
        </Card>
      )}

      {phase === "error" && (
        <Card className="flex flex-col gap-3">
          <p role="alert" className="text-sm text-ink">
            {error}
          </p>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setError(null);
              setPhase("idle");
            }}
          >
            Try again
          </Button>
        </Card>
      )}

      {(phase === "review" || phase === "drafting") && sow && (
        <>
          <Card className="flex flex-col gap-2" data-testid="captured">
            <h2 className="text-xs font-semibold text-ink-2">What I caught</h2>
            {capturedLines(sow).length > 0 ? (
              <ul className="flex flex-col gap-1 text-sm">
                {capturedLines(sow).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-2">Nothing clear yet. Answer below.</p>
            )}
            <details className="text-sm text-ink-2">
              <summary className="min-h-11 cursor-pointer py-2">What I heard</summary>
              <p>{transcript}</p>
            </details>
          </Card>

          {gaps.length > 0 ? (
            <section aria-label="Still to answer" className="flex flex-col gap-3">
              <h2 className="text-xs font-semibold text-ink-2">
                {gaps.length === 1 ? "One thing left" : `${gaps.length} things left`}
              </h2>
              {gaps.map((gap) => (
                <GapCard
                  key={gap}
                  gap={gap}
                  busy={busyGap === gap || phase === "drafting"}
                  onAnswer={(tapped) => void answer(gap, tapped)}
                />
              ))}
            </section>
          ) : (
            <p className="text-sm text-ink-2" role="status">
              That&apos;s everything I need.
            </p>
          )}

          {error && (
            <p role="alert" className="text-sm text-ink">
              {error}
            </p>
          )}

          <Button
            type="button"
            variant="primary"
            loading={phase === "drafting"}
            disabled={phase === "drafting"}
            onClick={() => void draft()}
          >
            {gaps.length > 0 ? "Draft it anyway" : "Draft the quote"}
          </Button>
        </>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------

const Choice = ({
  children,
  onClick,
  disabled,
  pressed,
}: {
  children: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
}) => (
  <Button
    type="button"
    variant="secondary"
    aria-pressed={pressed}
    disabled={disabled}
    onClick={onClick}
  >
    {children}
  </Button>
);

const GapCard = ({
  gap,
  busy,
  onAnswer,
}: {
  gap: GapId;
  busy: boolean;
  onAnswer: (answer: GapAnswer) => void;
}) => {
  const titleId = `gap-${gap}`;
  const [reveal, setReveal] = useState<"days" | "fixed" | "more" | null>(null);
  const [text, setText] = useState("");
  const [count, setCount] = useState("2");
  const number = Number(text);
  const validNumber = Number.isFinite(number) && number > 0;

  return (
    <Card className="flex flex-col gap-3" data-testid={`gap-${gap}`}>
      <h3 id={titleId} className="text-base font-semibold text-ink">
        {GAP_TITLE[gap]}
      </h3>

      {gap === "customer_name" && (
        <>
          <Input
            label="Name"
            value={text}
            onChange={(event) => setText(event.target.value)}
            autoComplete="off"
          />
          <Button
            type="button"
            variant="primary"
            disabled={busy || text.trim().length === 0}
            onClick={() => onAnswer({ gap, name: text })}
          >
            Save name
          </Button>
        </>
      )}

      {gap === "duration" && (
        <>
          <div className="flex flex-wrap gap-2">
            <Choice pressed={reveal === "days"} disabled={busy} onClick={() => setReveal("days")}>
              Day rate
            </Choice>
            <Choice pressed={reveal === "fixed"} disabled={busy} onClick={() => setReveal("fixed")}>
              Fixed price
            </Choice>
            <Choice disabled={busy} onClick={() => onAnswer({ gap, mode: "calculated" })}>
              Work it out
            </Choice>
          </div>
          {reveal && (
            <>
              <Input
                label={reveal === "days" ? "How many days?" : "Price before VAT (£)"}
                inputMode="decimal"
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
              <Button
                type="button"
                variant="primary"
                disabled={busy || !validNumber}
                onClick={() =>
                  onAnswer(
                    reveal === "days"
                      ? { gap, mode: "days", days: number }
                      : { gap, mode: "fixed", amount: number },
                  )
                }
              >
                Save
              </Button>
            </>
          )}
        </>
      )}

      {gap === "crew" && (
        <>
          <div className="flex flex-wrap gap-2">
            <Choice disabled={busy} onClick={() => onAnswer({ gap, people: 1 })}>
              Just me
            </Choice>
            <Choice pressed={reveal === "more"} disabled={busy} onClick={() => setReveal("more")}>
              More people
            </Choice>
          </div>
          {reveal === "more" && (
            <>
              <Input
                label="How many on site, including you?"
                inputMode="numeric"
                value={count}
                onChange={(event) => setCount(event.target.value)}
              />
              <Input
                label="Who?"
                hint="For example: me and a labourer"
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
              <Button
                type="button"
                variant="primary"
                disabled={busy || text.trim().length === 0 || !(Number(count) >= 2)}
                onClick={() =>
                  onAnswer({ gap, people: Math.round(Number(count)), description: text })
                }
              >
                Save
              </Button>
            </>
          )}
        </>
      )}

      {gap === "materials_supply" && (
        <div className="flex flex-wrap gap-2">
          <Choice disabled={busy} onClick={() => onAnswer({ gap, responsibility: "contractor" })}>
            Me
          </Choice>
          <Choice disabled={busy} onClick={() => onAnswer({ gap, responsibility: "customer" })}>
            Customer
          </Choice>
          <Choice disabled={busy} onClick={() => onAnswer({ gap, responsibility: "split" })}>
            Split
          </Choice>
        </div>
      )}

      {gap === "material_prices" && (
        <>
          <p className="text-sm text-ink-2">
            I won&apos;t guess what materials cost. You&apos;ll price those lines when you check the quote.
          </p>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => onAnswer({ gap })}>
            I&apos;ll price them myself
          </Button>
        </>
      )}

      {gap === "working_dates" && (
        <>
          <Input
            label="Dates"
            hint="For example: 26th to 29th December"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Button
            type="button"
            variant="primary"
            disabled={busy || text.trim().length === 0}
            onClick={() => onAnswer({ gap, dates: text })}
          >
            Save dates
          </Button>
        </>
      )}

      {gap !== "customer_name" && gap !== "material_prices" && (
        <Button
          type="button"
          variant="tertiary"
          disabled={busy}
          onClick={() => onAnswer({ gap, later: true })}
        >
          Sort this later
        </Button>
      )}
    </Card>
  );
};
