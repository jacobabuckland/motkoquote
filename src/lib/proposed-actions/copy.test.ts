import { describe, expect, it } from "vitest";
import { followUpCopy } from "./copy";

const base = { tradeName: "Burton Plumbing", customerFirstName: "Test" } as const;

describe("follow-up copy (draft, pending approval)", () => {
  const all = ([1, 2] as const).flatMap((step) =>
    (["sms", "email"] as const).map((channel) => ({ step, channel, ...followUpCopy({ step, channel, ...base }) })),
  );

  it("names the trade, greets the customer, and says nothing about money", () => {
    for (const c of all) {
      expect(c.body).toContain("Burton Plumbing");
      expect(c.body).toContain("Test");
      expect(c.body).not.toMatch(/[£$€]|\d{2,}|\bdeposit\b|\bpay\b|\bdiscount\b|\boffer\b/i);
    }
  });

  it("is plain and unpressured: no exclamation marks, no urgency, no invented availability", () => {
    for (const c of all) {
      expect(c.body).not.toContain("!");
      expect(c.body).not.toMatch(/\b(hurry|urgent|last chance|expires?|limited|hold(ing)? (a|your) (slot|date))\b/i);
    }
  });

  it("is UK English", () => {
    for (const c of all) expect(c.body).not.toMatch(/\b(color|zip|gotten|y'all)\b/i);
  });

  it("only the text message carries the opt-out, and it stays short enough to read as one message", () => {
    for (const c of all) {
      if (c.channel === "sms") {
        expect(c.body).toMatch(/Reply STOP/);
        expect(c.body.length).toBeLessThanOrEqual(320);
        expect(c.subject).toBeNull();
      } else {
        expect(c.body).not.toMatch(/STOP/);
        expect(c.subject).toContain("Burton Plumbing");
      }
    }
  });

  it("the second is a different message from the first", () => {
    expect(followUpCopy({ step: 1, channel: "sms", ...base }).body).not.toBe(
      followUpCopy({ step: 2, channel: "sms", ...base }).body,
    );
  });

  it("copes without a first name", () => {
    expect(followUpCopy({ step: 1, channel: "sms", tradeName: "Burton Plumbing", customerFirstName: null }).body).toMatch(
      /^Hello, it's Burton Plumbing/,
    );
  });
});
