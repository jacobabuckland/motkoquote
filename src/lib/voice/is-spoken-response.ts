/**
 * Did this Realtime `response.done` event contain something Motko SAID?
 *
 * The controller's hard question cap (MAX_ASSISTANT_QUESTIONS) is meant to bound
 * how many times Motko has spoken to the contractor. It used to count every
 * `response.done`, and the Realtime API emits one for EVERY response -- including
 * the ones whose only output is an `update_sow` function call, which say nothing
 * aloud. Each contractor answer produces both: a silent tool-call response and
 * then a spoken one. So each answer cost two of the twelve.
 *
 * Production, all of history: 130 calls where both figures are known, an average
 * of 7.5 counted "questions" against 4.2 spoken turns. All 18 calls that ended on
 * the cap had FEWER than twelve spoken turns (between 3 and 9). The cap has never
 * once fired on twelve real questions. Session 776fcf56 ended on it after six,
 * before the customer's name was asked.
 *
 * "Spoken" is read off the event's own output: an item of type "message". A
 * function-call-only response, a cancelled or failed response with no output, and
 * an event with no `response` at all are not spoken.
 *
 * Deliberately a loose structural read of `unknown`. This runs on every frame off
 * a data channel, where a malformed one must be a `false`, not an exception.
 */
export function isSpokenResponse(event: unknown): boolean {
  if (typeof event !== "object" || event === null) return false;
  const response = (event as { response?: unknown }).response;
  if (typeof response !== "object" || response === null) return false;
  const output = (response as { output?: unknown }).output;
  if (!Array.isArray(output)) return false;
  return output.some(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as { type?: unknown }).type === "message",
  );
}
