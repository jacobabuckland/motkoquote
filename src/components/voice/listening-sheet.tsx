"use client";

import { useCallback, useEffect, useState } from "react";
import { Sheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { MicExplainer, MicFailureScreen } from "./mic-permission-screen";
import { useDictation } from "@/lib/voice/use-dictation";

// The signature moment: a near-black sheet rises, a large hi-vis shape follows
// the REAL microphone level, and the trade says it. Done turns the take into
// text for the composer. Nothing here sends anything.

// Speech sits around 0.05 to 0.25 RMS; 0.2 is a normal voice at arm's length.
const FULL_SCALE_RMS = 0.2;
const EXPLAINED_KEY = "motko.mic.explained";

type Result = { ok: true; text: string } | { ok: false; error: string };

type Props = {
  open: boolean;
  onClose: () => void;
  /** Receives the transcript. The caller puts it in the composer to be checked. */
  onText: (text: string) => void;
  transcribe: (form: FormData) => Promise<Result>;
};

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

export const ListeningSheet = ({ open, onClose, onText, transcribe }: Props) => {
  const [explained, setExplained] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRecorded = useCallback(
    async (audio: Blob, heard: boolean) => {
      if (!heard) {
        setError("I couldn't hear anything. Check the microphone and try again.");
        return;
      }
      setWorking(true);
      setError(null);
      try {
        const form = new FormData();
        form.append("audio", audio, "chat.webm");
        const result = await transcribe(form);
        if (!result.ok) {
          setError(result.error);
        } else if (!result.text) {
          setError("I couldn't hear anything in that. Try again, a bit closer to the phone.");
        } else {
          onText(result.text);
          onClose();
        }
      } catch {
        setError("I couldn't write that down. Nothing has been sent. Try again, or type it.");
      } finally {
        setWorking(false);
      }
    },
    [onClose, onText, transcribe],
  );

  const dictation = useDictation(handleRecorded);
  const { phase, start, cancel, reset } = dictation;

  // Has the trade seen the explainer before? Read after mount: localStorage is
  // not there on the server.
  useEffect(() => {
    if (!open) return;
    // Opening the sheet is the event: reset, then read what only the browser knows.
    /* eslint-disable react-hooks/set-state-in-effect */
    setError(null);
    setWorking(false);
    const seen = (() => {
      try {
        return window.localStorage.getItem(EXPLAINED_KEY) === "1";
      } catch {
        return false;
      }
    })();
    setExplained(seen);
    /* eslint-enable react-hooks/set-state-in-effect */
    if (seen) void start();
    // start is stable; only react to the sheet opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const begin = () => {
    try {
      window.localStorage.setItem(EXPLAINED_KEY, "1");
    } catch {
      // Private mode: the explainer shows again next time. Harmless.
    }
    setExplained(true);
    void start();
  };

  const close = () => {
    cancel();
    reset();
    onClose();
  };

  const recording = phase === "recording";
  const normalised = Math.max(0, Math.min(dictation.level / FULL_SCALE_RMS, 1));

  return (
    <Sheet
      open={open}
      onClose={close}
      title={recording ? "Listening" : working ? "Writing it down" : "Speak to motko"}
      tone={recording || working ? "dark" : "light"}
      tall={recording || working}
    >
      {!explained && phase === "idle" && (
        <MicExplainer
          intro="motko writes down what you say so you can check it before anything is sent. It only listens while this screen is open."
          startLabel="Allow the microphone"
          onStart={begin}
        />
      )}

      {phase === "failed" && dictation.failure && (
        <MicFailureScreen kind={dictation.failure} onRetry={() => void start()} />
      )}

      {(recording || working) && (
        <div className="flex h-full flex-col items-center justify-between gap-6 py-4 text-center">
          <div className="flex flex-col items-center gap-2">
            <p className="text-lg font-semibold text-white" role="status">
              {working ? "Writing it down…" : "Listening"}
            </p>
            <p className="display text-4xl text-white" aria-live="off">
              {clock(dictation.seconds)}
            </p>
          </div>

          <div className="flex w-full flex-1 flex-col items-center justify-center gap-4">
            {/* The shape scales with the real level (--level). Under reduced
                motion it is replaced by a level bar: the same real signal, no
                movement of the shape itself. */}
            <div
              aria-hidden="true"
              className="listening-orb h-44 w-44 rounded-full bg-hivis motion-reduce:hidden"
              style={{ "--level": recording ? normalised : 0 } as React.CSSProperties}
            />
            <div
              aria-hidden="true"
              className="hidden h-3 w-56 overflow-hidden rounded-pill bg-white/20 motion-reduce:block"
            >
              <div
                className="h-full bg-hivis"
                style={{ width: `${Math.round((recording ? normalised : 0) * 100)}%` }}
              />
            </div>
            {recording && dictation.silent && (
              <p role="alert" className="max-w-xs text-base text-white">
                I can&apos;t hear anything yet. Check the microphone isn&apos;t covered.
              </p>
            )}
          </div>

          {recording && (
            <div className="flex w-full max-w-sm flex-col items-center gap-2">
              <Button type="button" variant="hivis" className="w-full" onClick={dictation.done}>
                Done
              </Button>
              <button
                type="button"
                onClick={close}
                className="inline-flex min-h-12 items-center px-4 text-base font-semibold text-white underline underline-offset-4"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      {error && !recording && !working && (
        <div className="flex flex-col gap-3 py-2">
          <p role="alert" className="text-base text-ink">
            {error}
          </p>
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setError(null);
              reset();
              void start();
            }}
          >
            Try again
          </Button>
          <Button type="button" variant="tertiary" onClick={close}>
            Type it instead
          </Button>
        </div>
      )}
    </Sheet>
  );
};
