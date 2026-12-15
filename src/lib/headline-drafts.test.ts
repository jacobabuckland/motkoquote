import { describe, expect, it } from "vitest";
import { HEADLINE_DRAFT_MAX_AGE_DAYS, headlineDrafts } from "./headline-drafts";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString();
const draft = (id: string, total: number, days: number) => ({ id, total, created_at: daysAgo(days) });

describe("headlineDrafts", () => {
  it("drops drafts older than the cut-off, keeps the rest oldest first", () => {
    const result = headlineDrafts(
      [draft("new", 720, 1), draft("mid", 1062, 20), draft("old", 1980, 145)],
      NOW,
    );
    expect(result.map((d) => d.id)).toEqual(["mid", "new"]);
  });

  it("includes a draft exactly at the cut-off and excludes one a day past it", () => {
    const edge = headlineDrafts([draft("edge", 100, HEADLINE_DRAFT_MAX_AGE_DAYS)], NOW);
    const past = headlineDrafts([draft("past", 100, HEADLINE_DRAFT_MAX_AGE_DAYS + 1)], NOW);
    expect(edge).toHaveLength(1);
    expect(past).toHaveLength(0);
  });

  it("drops unpriced drafts and drafts with an unreadable date", () => {
    const result = headlineDrafts(
      [draft("zero", 0, 1), { id: "bad", total: 500, created_at: "not a date" }, draft("ok", 500, 1)],
      NOW,
    );
    expect(result.map((d) => d.id)).toEqual(["ok"]);
  });

  it("is empty when every draft is old, so the hero can say all square", () => {
    expect(headlineDrafts([draft("a", 100, 90), draft("b", 200, 145)], NOW)).toEqual([]);
  });
});
