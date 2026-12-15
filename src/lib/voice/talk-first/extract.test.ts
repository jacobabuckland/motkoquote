import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  create: vi.fn<(args?: Record<string, unknown>) => Promise<{ content: unknown[] }>>(async () => ({
    content: [],
  })),
}));

vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: h.create };
  },
}));

import { EMPTY_SOW_STATE } from "@/lib/schemas/sow";
import { extractSowFromTranscript, sowFromExtraction, TALK_FIRST_EXTRACTION_SYSTEM } from "./extract";

describe("sowFromExtraction", () => {
  it("files a stated fixed price as the contractor's own figure", () => {
    const sow = sowFromExtraction({
      job_type: "bathroom",
      pricing: { mode: "fixed", fixed_amount: 600 },
    });
    expect(sow.pricing).toEqual({ mode: "fixed", fixed_amount: 600 });
  });

  it("leaves unstated slots null, so their cards stay open", () => {
    const sow = sowFromExtraction({ job_type: "bathroom" });
    expect(sow.pricing).toBeNull();
    expect(sow.materials_supply).toBeNull();
    expect(sow.labour_plan).toBeNull();
  });

  it("yields the empty state for a missing, null or malformed input, never a throw", () => {
    expect(sowFromExtraction(undefined)).toEqual(EMPTY_SOW_STATE);
    expect(sowFromExtraction(null)).toEqual(EMPTY_SOW_STATE);
    expect(sowFromExtraction("nonsense")).toEqual(EMPTY_SOW_STATE);
    expect(sowFromExtraction({ rooms: "not an array" })).toEqual(EMPTY_SOW_STATE);
  });
});

describe("extractSowFromTranscript", () => {
  beforeEach(() => h.create.mockClear());

  it("does not call the model for a blank transcript", async () => {
    expect(await extractSowFromTranscript("  \n ")).toEqual(EMPTY_SOW_STATE);
    expect(h.create).not.toHaveBeenCalled();
  });

  it("forces one record_job tool call at temperature 0 and returns what it filed", async () => {
    h.create.mockResolvedValueOnce({
      content: [
        { type: "tool_use", name: "record_job", input: { job_type: "bathroom", customer_name: "Test Customer" } },
      ],
    });

    const sow = await extractSowFromTranscript("It's a bathroom for Test Customer.");

    expect(sow.customer_name).toBe("Test Customer");
    const args = h.create.mock.calls[0]?.[0];
    expect(args).toMatchObject({
      temperature: 0,
      tool_choice: { type: "tool", name: "record_job" },
    });
    expect(JSON.stringify(args?.messages)).toContain("It's a bathroom for Test Customer.");
  });

  it("falls back to the empty state if the model returned no tool call", async () => {
    h.create.mockResolvedValueOnce({ content: [{ type: "text", text: "Sure!" }] });
    expect(await extractSowFromTranscript("a bathroom")).toEqual(EMPTY_SOW_STATE);
  });

  it("tells the model not to infer a slot the contractor never addressed", () => {
    expect(TALK_FIRST_EXTRACTION_SYSTEM).toMatch(/Never infer a slot/);
    expect(TALK_FIRST_EXTRACTION_SYSTEM).toMatch(/Never invent a price/);
  });
});
