import { checklistRows, type Ask, type RowState } from "@/lib/voice/ask-policy";
import type { SowState } from "@/lib/schemas/sow";
import { Card } from "@/components/ui/card";

// VOICE-8: one live checklist for the v2 call, replacing the "Scope so far" and
// "Quick question" cards. Every state is a WORD as well as a mark, so it reads on
// a monochrome screenshot and to a screen reader; one column, no horizontal
// scroll at 390px.
const STATE_WORD: Record<RowState, string> = {
  empty: "Still to do",
  asking: "Asking now",
  filled: "Got it",
  declined: "Skipped",
};

const MARK: Record<RowState, string> = {
  empty: "○",
  asking: "●",
  filled: "✓",
  declined: "–",
};

export const LiveChecklist = ({ sow, ask }: { sow: SowState | null; ask: Ask | null }) => {
  const rows = checklistRows(sow, ask);
  return (
    <Card className="flex w-full flex-col gap-2 text-sm">
      <h2 className="text-xs font-medium   text-ink-2">
        Your quote so far
      </h2>
      <ul className="flex flex-col gap-1.5" aria-label="Quote checklist">
        {rows.map((row) => (
          <li
            key={row.id}
            className={`flex items-baseline justify-between gap-3 ${
              row.state === "asking" ? "font-semibold" : ""
            }`}
          >
            <span>
              <span aria-hidden="true" className="mr-2 inline-block w-4 text-center">
                {MARK[row.state]}
              </span>
              {row.label}
              {row.optional ? <span className="text-ink-2"> (optional)</span> : null}
            </span>
            <span className="shrink-0 text-xs text-ink-2">{STATE_WORD[row.state]}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
};
