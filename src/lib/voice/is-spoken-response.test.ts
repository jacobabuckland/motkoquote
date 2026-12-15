import { describe, expect, it } from "vitest";
import { isSpokenResponse } from "@/lib/voice/is-spoken-response";

const done = (output: unknown) => ({ type: "response.done", response: { output } });

describe("isSpokenResponse", () => {
  // The five cases VOICE-1 names, verbatim.
  it("is false for a response whose only output is a function call", () => {
    expect(isSpokenResponse(done([{ type: "function_call" }]))).toBe(false);
  });

  it("is true for a response that produced a message", () => {
    expect(isSpokenResponse(done([{ type: "message" }]))).toBe(true);
  });

  it("is true when a function call and a message arrive together", () => {
    expect(isSpokenResponse(done([{ type: "function_call" }, { type: "message" }]))).toBe(true);
  });

  it("is false for an empty output", () => {
    expect(isSpokenResponse(done([]))).toBe(false);
  });

  it("is false when the event has no response at all", () => {
    expect(isSpokenResponse({ type: "response.done" })).toBe(false);
  });

  // The rest are not in the ticket: these frames come off a data channel, where
  // a malformed one has to be a `false` and never an exception.
  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "response.done"],
    ["a number", 7],
    ["a null response", { type: "response.done", response: null }],
    ["a response with no output", { type: "response.done", response: {} }],
    ["a non-array output", { type: "response.done", response: { output: "message" } }],
    ["a null item in the output", done([null])],
    ["a primitive item in the output", done(["message"])],
    ["an item with no type", done([{}])],
  ])("is false for %s, without throwing", (_label, event) => {
    expect(isSpokenResponse(event)).toBe(false);
  });

  it("does not take a cancelled response for speech", () => {
    // A cancelled or failed response arrives with an empty output.
    expect(
      isSpokenResponse({ type: "response.done", response: { status: "cancelled", output: [] } }),
    ).toBe(false);
  });

  it("matches on the item's type, not on the word appearing somewhere in it", () => {
    expect(
      isSpokenResponse(done([{ type: "function_call", name: "message", arguments: '{"type":"message"}' }])),
    ).toBe(false);
  });
});
