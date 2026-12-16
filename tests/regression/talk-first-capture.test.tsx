/**
 * @vitest-environment happy-dom
 */

// VOICE-10 (spike): talk-first capture. Records, transcribes, extracts once,
// then asks for what was missed as tap-to-answer cards. Rendered with a fake
// adapter, so none of this needs a server, a microphone or a model.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TalkFirstCapture, type TalkFirstAdapter } from "@/components/voice/talk-first-capture";
import { EMPTY_SOW_STATE, mergeSowDelta, type SowDelta, type SowState } from "@/lib/schemas/sow";

afterEach(cleanup);

class FakeRecorder {
  static isTypeSupported = () => true;
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["audio"], { type: this.mimeType }) });
    this.onstop?.();
  }
}

beforeEach(() => {
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The bathroom call from session 776fcf56, as an invented customer would say it. */
const SAID_SCOPE_ONLY: SowState = mergeSowDelta(EMPTY_SOW_STATE, {
  job_type: "bathroom",
  rooms: [{ name: "Bathroom", work_items: ["Replace shower, sink and toilet"] }],
  materials_mentioned: ["shower unit", "sink", "toilet"],
});

const SAID_EVERYTHING: SowState = mergeSowDelta(SAID_SCOPE_ONLY, {
  customer_name: "Test Customer",
  pricing: { mode: "fixed", fixed_amount: 600 },
  labour_plan: { people_count: 1, crew_description: "just me", working_dates: "26th to 29th December" },
  materials_supply: { responsibility: "contractor", contractor_supplied: ["shower unit"] },
});

type Fakes = {
  adapter: TalkFirstAdapter;
  start: ReturnType<typeof vi.fn>;
  extract: ReturnType<typeof vi.fn>;
  persistDelta: ReturnType<typeof vi.fn>;
  complete: ReturnType<typeof vi.fn>;
  report: ReturnType<typeof vi.fn>;
};

const fakes = (extracted: SowState, transcript = "Bathroom refit, new shower, sink and toilet."): Fakes => {
  const start = vi.fn<() => Promise<{ jobId: string }>>(async () => ({ jobId: "job-1" }));
  const extract = vi.fn<(input?: { jobId: string; transcript: string }) => Promise<{ sowState: SowState }>>(
    async () => ({ sowState: extracted }),
  );
  let current = extracted;
  const persistDelta = vi.fn<(input?: { jobId: string; delta: SowDelta }) => Promise<{ sowState: SowState }>>(
    async (input) => {
      current = mergeSowDelta(current, input?.delta ?? {});
      return { sowState: current };
    },
  );
  const complete = vi.fn<(input?: Parameters<TalkFirstAdapter["complete"]>[0]) => Promise<void>>(
    async () => {},
  );
  const report = vi.fn<(input?: Parameters<NonNullable<TalkFirstAdapter["report"]>>[0]) => void>();
  return {
    start,
    extract,
    persistDelta,
    complete,
    report,
    adapter: {
      start,
      transcribe: async () => ({ text: transcript }),
      extract,
      persistDelta,
      complete,
      report,
    },
  };
};

const talkAndStop = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Start talking" }));
  fireEvent.click(await screen.findByRole("button", { name: "Done" }));
};

describe("recording", () => {
  it("makes no job and asks no model until the contractor taps Done", async () => {
    const f = fakes(SAID_SCOPE_ONLY);
    render(<TalkFirstCapture adapter={f.adapter} />);

    fireEvent.click(screen.getByRole("button", { name: "Start talking" }));
    await screen.findByRole("button", { name: "Done" });

    expect(f.start).not.toHaveBeenCalled();
    expect(f.extract).not.toHaveBeenCalled();
  });

  it("extracts exactly once, from the transcript", async () => {
    const f = fakes(SAID_SCOPE_ONLY, "A bathroom refit.");
    render(<TalkFirstCapture adapter={f.adapter} />);
    await talkAndStop();
    await screen.findByText(/things left/);

    expect(f.extract).toHaveBeenCalledTimes(1);
    expect(f.extract).toHaveBeenCalledWith({ jobId: "job-1", transcript: "A bathroom refit." });
  });

  it("says so, and does not extract, when nothing could be heard", async () => {
    const f = fakes(SAID_SCOPE_ONLY, "   ");
    render(<TalkFirstCapture adapter={f.adapter} />);
    await talkAndStop();

    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't hear anything/);
    expect(f.extract).not.toHaveBeenCalled();
  });

  it("explains a denied microphone instead of failing silently", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          throw new Error("denied");
        },
      },
    });
    render(<TalkFirstCapture adapter={fakes(SAID_SCOPE_ONLY).adapter} />);
    fireEvent.click(screen.getByRole("button", { name: "Start talking" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/microphone/);
  });
});

describe("gap cards", () => {
  it("shows a card for every required slot the contractor did not say", async () => {
    render(<TalkFirstCapture adapter={fakes(SAID_SCOPE_ONLY).adapter} />);
    await talkAndStop();
    await screen.findByText(/things left/);

    for (const title of [
      "Customer's name",
      "How do you want this priced?",
      "Who's on the job?",
      "Who's supplying the materials?",
      "Material prices",
      "When are you working on it?",
    ]) {
      expect(screen.getByRole("heading", { name: title })).toBeDefined();
    }
  });

  it("shows no card for anything already said, and offers to draft straight away", async () => {
    render(<TalkFirstCapture adapter={fakes(SAID_EVERYTHING).adapter} />);
    await talkAndStop();

    expect(await screen.findByText(/everything I need/)).toBeDefined();
    expect(screen.queryByTestId("gap-duration")).toBeNull();
    expect(screen.getByRole("button", { name: "Draft the quote" })).toBeDefined();
  });

  it("tapping 'Just me' saves the crew and removes only that card", async () => {
    const f = fakes(SAID_SCOPE_ONLY);
    render(<TalkFirstCapture adapter={f.adapter} />);
    await talkAndStop();
    await screen.findByText(/things left/);

    fireEvent.click(screen.getByRole("button", { name: "Just me" }));

    await waitFor(() => expect(screen.queryByTestId("gap-crew")).toBeNull());
    expect(f.persistDelta).toHaveBeenCalledWith({
      jobId: "job-1",
      delta: { labour_plan: { people_count: 1, crew_description: "just me" } },
    });
    expect(screen.getByTestId("gap-duration")).toBeDefined();
  });

  it("a fixed price needs the figure, and saves the contractor's own number", async () => {
    const f = fakes(SAID_SCOPE_ONLY);
    render(<TalkFirstCapture adapter={f.adapter} />);
    await talkAndStop();
    await screen.findByText(/things left/);

    fireEvent.click(screen.getByRole("button", { name: "Fixed price" }));
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Price before VAT (£)"), { target: { value: "600" } });
    fireEvent.click(save);

    await waitFor(() => expect(screen.queryByTestId("gap-duration")).toBeNull());
    expect(f.persistDelta).toHaveBeenCalledWith({
      jobId: "job-1",
      delta: { pricing: { mode: "fixed", fixed_amount: 600 } },
    });
  });

  it("'Sort this later' is recorded as a decline, not an answer", async () => {
    const f = fakes(SAID_SCOPE_ONLY);
    render(<TalkFirstCapture adapter={f.adapter} />);
    await talkAndStop();
    await screen.findByText(/things left/);

    const dates = screen.getByTestId("gap-working_dates");
    fireEvent.click(dates.querySelector("button:last-of-type") as HTMLButtonElement);

    await waitFor(() => expect(screen.queryByTestId("gap-working_dates")).toBeNull());
    expect(f.persistDelta).toHaveBeenCalledWith({
      jobId: "job-1",
      delta: { declined_slots: ["working_dates"] },
    });
  });
});

describe("drafting", () => {
  it("drafting with gaps open reports exactly which slots were never answered", async () => {
    const f = fakes(SAID_SCOPE_ONLY);
    render(<TalkFirstCapture adapter={f.adapter} />);
    await talkAndStop();
    await screen.findByText(/things left/);

    fireEvent.click(screen.getByRole("button", { name: "Draft it anyway" }));

    await waitFor(() => expect(f.complete).toHaveBeenCalledTimes(1));
    expect(f.complete.mock.calls[0]?.[0]).toEqual({
      jobId: "job-1",
      transcript: "Bathroom refit, new shower, sink and toilet.",
      unaskedRequired: ["duration", "crew", "materials_supply", "material_prices", "working_dates"],
    });
  });

  it("drafting with every card answered leaves nothing unasked", async () => {
    const f = fakes(SAID_EVERYTHING);
    render(<TalkFirstCapture adapter={f.adapter} />);
    await talkAndStop();
    fireEvent.click(await screen.findByRole("button", { name: "Draft the quote" }));

    await waitFor(() => expect(f.complete).toHaveBeenCalledTimes(1));
    expect(f.complete.mock.calls[0]?.[0]?.unaskedRequired).toEqual([]);
  });

  it("reports taps and gaps for the VOICE-5 comparison", async () => {
    const f = fakes(SAID_SCOPE_ONLY);
    render(<TalkFirstCapture adapter={f.adapter} />);
    await talkAndStop();
    await screen.findByText(/things left/);

    fireEvent.click(screen.getByRole("button", { name: "Just me" }));
    await waitFor(() => expect(screen.queryByTestId("gap-crew")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Draft it anyway" }));

    await waitFor(() => expect(f.report).toHaveBeenCalledTimes(1));
    const report = f.report.mock.calls[0]?.[0];
    expect(report).toMatchObject({ jobId: "job-1", gapsAfterExtraction: 6, taps: 1, gapsLeft: 5 });
  });

  it("a failed draft returns to the cards with the answers intact", async () => {
    const f = fakes(SAID_EVERYTHING);
    f.complete.mockRejectedValueOnce(new Error("boom"));
    render(<TalkFirstCapture adapter={f.adapter} />);
    await talkAndStop();
    fireEvent.click(await screen.findByRole("button", { name: "Draft the quote" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't draft/);
    expect(screen.getByRole("button", { name: "Draft the quote" })).toBeDefined();
  });
});
