import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DRAFT_REMINDER_GAP_DAYS,
  dueDraftReminders,
  dueQuoteFollowUps,
  FOLLOW_UP_DAYS,
  type IdleDraft,
  type SentQuote,
} from "./schedule";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-12-01T09:00:00Z");
const at = (days: number) => new Date(T0 + days * DAY);

const quote = (over: Partial<SentQuote> = {}): SentQuote => ({
  id: "q1",
  contractorId: "c1",
  sentAt: new Date(T0).toISOString(),
  channel: "sms",
  acceptedAt: null,
  declinedAt: null,
  withdrawnAt: null,
  customerOptedOut: false,
  proposedSteps: [],
  ...over,
});

describe("quote follow-ups", () => {
  it("proposes nothing before day 3, step 1 on day 3, step 2 on day 7", () => {
    expect(dueQuoteFollowUps([quote()], at(2.9))).toEqual([]);
    expect(dueQuoteFollowUps([quote()], at(3)).map((p) => p.step)).toEqual([1]);
    expect(dueQuoteFollowUps([quote({ proposedSteps: [1] })], at(6.9))).toEqual([]);
    expect(dueQuoteFollowUps([quote({ proposedSteps: [1] })], at(7)).map((p) => p.step)).toEqual([2]);
    expect(dueQuoteFollowUps([quote({ proposedSteps: [1, 2] })], at(8))).toEqual([]);
  });

  it("goes over the channel the quote went by, and does nothing for a hand-copied link", () => {
    expect(dueQuoteFollowUps([quote({ channel: "email" })], at(3))[0]?.channel).toBe("email");
    expect(dueQuoteFollowUps([quote({ channel: null })], at(3))).toEqual([]);
  });

  it("stops for an accepted, declined, withdrawn or opted-out quote", () => {
    const done = new Date(T0 + DAY).toISOString();
    for (const over of [
      { acceptedAt: done },
      { declinedAt: done },
      { withdrawnAt: done },
      { customerOptedOut: true },
    ]) {
      expect(dueQuoteFollowUps([quote(over)], at(3))).toEqual([]);
    }
  });

  it("a dismissed step is not proposed again", () => {
    expect(dueQuoteFollowUps([quote({ proposedSteps: [1] })], at(4))).toEqual([]);
  });

  it("a cron that was down does not send both nudges on the day it returns", () => {
    // Nothing proposed, and it is day 8: step 1 is stale, so nothing is sent at all.
    expect(dueQuoteFollowUps([quote()], at(8))).toEqual([]);
  });

  it("two runs on the same day send nothing new the second time", () => {
    const first = dueQuoteFollowUps([quote()], at(3));
    expect(first).toHaveLength(1);
    const second = dueQuoteFollowUps([quote({ proposedSteps: first.map((p) => p.step) })], at(3));
    expect(second).toEqual([]);
  });

  it("over any schedule of cron runs: never more than two, never early, never out of order", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 20 * 24 * 4 }), { minLength: 1, maxLength: 60 }), // run times, in quarter-days
        (runs) => {
          let q = quote();
          const proposed: Array<{ step: number; day: number }> = [];
          for (const quarter of [...runs].sort((a, b) => a - b)) {
            const day = quarter / 4;
            for (const p of dueQuoteFollowUps([q], at(day))) {
              proposed.push({ step: p.step, day });
              q = { ...q, proposedSteps: [...q.proposedSteps, p.step] };
            }
          }
          expect(proposed.length).toBeLessThanOrEqual(2);
          for (const p of proposed) expect(p.day).toBeGreaterThanOrEqual(FOLLOW_UP_DAYS[p.step - 1]!);
          expect(proposed.map((p) => p.step)).toEqual([...proposed.map((p) => p.step)].sort());
          expect(new Set(proposed.map((p) => p.step)).size).toBe(proposed.length);
        },
      ),
      { numRuns: 2000, seed: 20261216 },
    );
  });
});

const draft = (over: Partial<IdleDraft> = {}): IdleDraft => ({
  id: "d1",
  contractorId: "c1",
  createdAt: new Date(T0).toISOString(),
  lastTouchedAt: new Date(T0).toISOString(),
  isEmpty: false,
  lastRemindedAt: null,
  ...over,
});

describe("draft reminders", () => {
  it("waits 48 hours, then reminds once", () => {
    expect(dueDraftReminders([draft()], at(1.9))).toEqual([]);
    expect(dueDraftReminders([draft()], at(2))).toHaveLength(1);
  });

  it("not for an empty draft, nor one older than 30 days", () => {
    expect(dueDraftReminders([draft({ isEmpty: true })], at(2))).toEqual([]);
    expect(dueDraftReminders([draft()], at(31))).toEqual([]);
  });

  it("a recent edit resets the clock", () => {
    expect(dueDraftReminders([draft({ lastTouchedAt: at(1.5).toISOString() })], at(2))).toEqual([]);
  });

  it("at most one per draft per three days, whenever the cron runs", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 28 * 24 }), { minLength: 1, maxLength: 80 }), // run times, in hours
        (runs) => {
          let d = draft();
          const reminded: number[] = [];
          for (const hour of [...runs].sort((a, b) => a - b)) {
            const now = new Date(T0 + hour * 3600 * 1000);
            const due = dueDraftReminders([d], now);
            if (due.length > 0) {
              reminded.push(hour);
              d = { ...d, lastRemindedAt: now.toISOString() };
            }
          }
          for (let i = 1; i < reminded.length; i += 1) {
            expect(reminded[i]! - reminded[i - 1]!).toBeGreaterThanOrEqual(DRAFT_REMINDER_GAP_DAYS * 24);
          }
        },
      ),
      { numRuns: 2000, seed: 20261216 },
    );
  });
});
