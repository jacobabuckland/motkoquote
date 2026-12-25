import { describe, expect, it, vi } from "vitest";
import {
  buildPersonaMessages,
  buildPersonaPrompt,
  personaReply,
  type ChatFn,
} from "./persona";
import { contractorStyleSchema, type JobSheet } from "./scenario";

const sheet: JobSheet = {
  facts: ["The job is skimming a lounge.", "You are working on your own."],
  lacks: ["material_prices"],
  customerName: "Test Customer",
};

describe("the simulated contractor's prompt", () => {
  it("carries the facts and the style, and nothing about what Motko needs", () => {
    const prompt = buildPersonaPrompt(sheet, "terse");
    expect(prompt).toContain("The job is skimming a lounge.");
    expect(prompt).toContain("The customer is Test Customer.");
    expect(prompt).toMatch(/terse/i);
    // It never sees the checklist, the slot names or the scoring.
    for (const leak of ["checklist", "materials_supply", "working_dates", "agreed_costs", "required slot", "score", "slot"]) {
      expect(prompt.toLowerCase()).not.toContain(leak);
    }
  });

  it("has a brief for every style", () => {
    for (const style of contractorStyleSchema.options) {
      expect(buildPersonaPrompt(sheet, style)).toContain("STYLE:");
    }
  });

  it("tells the persona to admit what it does not know rather than invent it", () => {
    expect(buildPersonaPrompt(sheet, "terse")).toMatch(/do not know|don't know/i);
  });

  it("maps Motko's turns to the user side and the persona's own to the assistant side", () => {
    const messages = buildPersonaMessages(sheet, "terse", [
      { speaker: "assistant", text: "Tell me about the job." },
      { speaker: "contractor", text: "Skimming a lounge." },
      { speaker: "assistant", text: "Who's on site?" },
    ]);
    expect(messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
  });
});

describe("personaReply", () => {
  it("returns the model's words, trimmed", async () => {
    const chat: ChatFn = vi.fn(async () => "  Just me.  ");
    expect(await personaReply(chat, sheet, "terse", [{ speaker: "assistant", text: "Who's on site?" }])).toBe(
      "Just me.",
    );
  });

  it("never says nothing: an empty reply becomes a filler", async () => {
    const chat: ChatFn = async () => "   ";
    expect(await personaReply(chat, sheet, "yeah-only", [])).toBe("Yeah.");
  });
});
