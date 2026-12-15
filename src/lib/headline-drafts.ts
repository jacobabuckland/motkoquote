// DASH-1 follow-up: which unsent drafts the dashboard headline counts.
//
// Jacob's call (15 Dec): old drafts do not count. A draft nobody has touched in
// a month is not money the contractor is sitting on, it is a quote that died,
// and a headline that says "£13,737 in 9 quotes not sent yet" over four of
// those is as misleading as "all square" was. They stay in the "Draft quotes to
// finish" list; they just stop shouting.
//
// 30 days is my choice, not his: he said "old", not how old. It is one number
// here, and the tests pin the boundary, so changing it is a one-line diff.
export const HEADLINE_DRAFT_MAX_AGE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

type HeadlineDraft = { total: number; created_at: string };

/** Priced drafts newer than the cut-off, oldest first. */
export const headlineDrafts = <T extends HeadlineDraft>(drafts: T[], now: number): T[] =>
  drafts
    .filter((draft) => {
      if (!(draft.total > 0)) return false;
      const created = Date.parse(draft.created_at);
      if (Number.isNaN(created)) return false;
      return now - created <= HEADLINE_DRAFT_MAX_AGE_DAYS * DAY_MS;
    })
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
