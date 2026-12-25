/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, act } from "@testing-library/react";

afterEach(cleanup);

const dictation = vi.hoisted(() => ({
  phase: "recording" as string,
  seconds: 7,
  level: 0.4,
  silent: false,
  failure: null as null | string,
  start: vi.fn(),
  done: vi.fn(),
  cancel: vi.fn(),
  reset: vi.fn(),
  onRecorded: null as null | ((blob: Blob, heard: boolean) => Promise<void>),
}));

vi.mock("@/lib/voice/use-dictation", () => ({
  useDictation: (cb: (blob: Blob, heard: boolean) => Promise<void>) => {
    dictation.onRecorded = cb;
    return dictation;
  },
}));

import { ListeningSheet } from "@/components/voice/listening-sheet";

const setup = (transcribe = vi.fn(async (_form?: FormData) => ({ ok: true as const, text: "hello" }))) => {
  const onText = vi.fn();
  const onClose = vi.fn();
  window.localStorage.setItem("motko.mic.explained", "1");
  render(<ListeningSheet open onClose={onClose} onText={onText} transcribe={transcribe} />);
  return { onText, onClose, transcribe };
};

describe("the listening sheet", () => {
  afterEach(() => {
    dictation.phase = "recording";
  });

  it("shows Listening, the timer, a big Done and a quiet Cancel", () => {
    setup();
    expect(screen.getAllByText("Listening").length).toBeGreaterThan(0);
    expect(screen.getByText("0:07")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("Done stops the take; Cancel throws it away and closes", () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(dictation.done).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(dictation.cancel).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("hands the transcript to the caller and closes, without sending anything", async () => {
    const { onText, onClose, transcribe } = setup();
    await act(async () => {
      await dictation.onRecorded?.(new Blob(["x"]), true);
    });
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith("hello");
    expect(onClose).toHaveBeenCalled();
  });

  it("a silent take says so rather than pretending", async () => {
    // The take has ended, so the sheet is showing the outcome, not the meter.
    dictation.phase = "idle";
    const { onText, transcribe } = setup();
    await act(async () => {
      await dictation.onRecorded?.(new Blob(["x"]), false);
    });
    expect(transcribe).not.toHaveBeenCalled();
    expect(onText).not.toHaveBeenCalled();
    expect(screen.getByText(/couldn't hear anything/i)).toBeInTheDocument();
  });

  it("a failed transcription shows the error and keeps the sheet open", async () => {
    // The take has ended, so the sheet is showing the outcome, not the meter.
    dictation.phase = "idle";
    const { onText, onClose } = setup(
      vi.fn(async (_form?: FormData) => ({ ok: false as const, error: "Nothing has been sent." }) as never),
    );
    await act(async () => {
      await dictation.onRecorded?.(new Blob(["x"]), true);
    });
    expect(screen.getByText("Nothing has been sent.")).toBeInTheDocument();
    expect(onText).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
