"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { classifyMicError, type MicFailureKind } from "@/lib/mic";
import { press, tap } from "@/lib/haptics";

// Record from the microphone, expose the live level, hand back an audio blob.
// It does not transcribe and never sends anything: the caller decides.

export const DICTATION_MAX_SECONDS = 150;
// RMS below this for the whole take means the mic heard nothing.
const SILENT_RMS = 0.01;
// How long to listen before telling the trade the mic is silent.
export const SILENT_AFTER_SECONDS = 3;

export type DictationPhase = "idle" | "recording" | "stopped" | "failed";

const pickMimeType = (): string | undefined => {
  if (typeof MediaRecorder === "undefined") return undefined;
  return ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((type) =>
    MediaRecorder.isTypeSupported?.(type),
  );
};

export const useDictation = (onRecorded: (audio: Blob, heardAnything: boolean) => void) => {
  const [phase, setPhase] = useState<DictationPhase>("idle");
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [silent, setSilent] = useState(false);
  const [failure, setFailure] = useState<MicFailureKind | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const ctxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef(0);
  const peakRef = useRef(0);
  const cancelledRef = useRef(false);
  const onRecordedRef = useRef(onRecorded);
  useEffect(() => {
    onRecordedRef.current = onRecorded;
  }, [onRecorded]);

  const cleanup = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (tickRef.current) clearInterval(tickRef.current);
    tickRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    void ctxRef.current?.close().catch(() => undefined);
    ctxRef.current = null;
    setLevel(0);
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const finish = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === "inactive") return;
    recorder.stop();
  }, []);

  const start = useCallback(async () => {
    setFailure(null);
    setSilent(false);
    setSeconds(0);
    peakRef.current = 0;
    cancelledRef.current = false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      // The level is the REAL microphone signal, read from an analyser. If it
      // is flat the meter is flat: nothing here animates on its own.
      const AudioCtx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        ctxRef.current = ctx;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const data = new Float32Array(analyser.fftSize);
        let smoothed = 0;
        const read = () => {
          analyser.getFloatTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i += 1) sum += data[i] * data[i];
          const rms = Math.sqrt(sum / data.length);
          smoothed = smoothed * 0.6 + rms * 0.4;
          peakRef.current = Math.max(peakRef.current, smoothed);
          setLevel(smoothed);
          rafRef.current = requestAnimationFrame(read);
        };
        rafRef.current = requestAnimationFrame(read);
      }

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
        const heard = peakRef.current > SILENT_RMS;
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || mimeType || "audio/webm",
        });
        cleanup();
        if (cancelledRef.current) {
          setPhase("idle");
          return;
        }
        setPhase("stopped");
        onRecordedRef.current(blob, heard);
      };
      recorderRef.current = recorder;
      recorder.start();
      startedAtRef.current = Date.now();
      setPhase("recording");
      press();
      tickRef.current = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setSeconds(elapsed);
        if (elapsed >= SILENT_AFTER_SECONDS && peakRef.current <= SILENT_RMS) setSilent(true);
        else setSilent(false);
        if (elapsed >= DICTATION_MAX_SECONDS) finish();
      }, 250);
    } catch (error) {
      cleanup();
      setFailure(classifyMicError(error));
      setPhase("failed");
    }
  }, [cleanup, finish]);

  const done = useCallback(() => {
    tap();
    finish();
  }, [finish]);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    else {
      cleanup();
      setPhase("idle");
    }
  }, [cleanup]);

  const reset = useCallback(() => {
    setPhase("idle");
    setFailure(null);
    setSilent(false);
  }, []);

  return { phase, seconds, level, silent, failure, start, done, cancel, reset };
};
