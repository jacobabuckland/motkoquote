import type { Stage } from "@/lib/job-stages";
import { formatDate } from "@/lib/format";

// A job's five stages, laid out as a vertical list on mobile and an even
// horizontal row on wider screens. The states are made visually distinct so
// "done" never reads the same as "waiting on this now":
//   complete → solid green dot + tick (+ date)
//   current  → accent-ringed dot with a filled centre and an "In progress"
//              caption, so the active stage can't be mistaken for an empty
//              future circle
//   future   → plain muted grey outline, empty
//   declined → solid red dot + cross so the pipeline visibly stops there
//   forced   → warning-colored border and background, different icon (dash)
//              to indicate the stage was skipped but marked complete for
//              monotonicity
const dotClasses: Record<Stage["state"], string> = {
  complete: "border-green bg-green text-white",
  current: "border-green bg-green/10 text-green ring-2 ring-green/20",
  future: "border-line bg-canvas text-ink-3",
  declined: "border-red bg-red text-white",
  forced: "border-line-control bg-hivis-soft text-ink",
};

const labelClasses: Record<Stage["state"], string> = {
  complete: "text-ink",
  current: "font-semibold text-green",
  future: "text-ink-3",
  declined: "font-semibold text-red",
  forced: "text-ink",
};

export const PipelineStepper = ({ stages }: { stages: Stage[] }) => (
  <ol className="flex flex-col gap-3 sm:flex-row sm:gap-2">
    {stages.map((stage) => (
      <li
        key={stage.key}
        className="flex items-center gap-3 sm:flex-1 sm:flex-col sm:items-center sm:text-center"
      >
        <span
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${dotClasses[stage.state]}`}
          aria-hidden
        >
          {stage.state === "complete" ? (
            "✓"
          ) : stage.state === "declined" ? (
            "✕"
          ) : stage.state === "current" ? (
            <span className="h-2 w-2 rounded-full bg-green" />
          ) : stage.state === "forced" ? (
            "–"
          ) : (
            ""
          )}
        </span>
        <div className="flex flex-col sm:items-center">
          <span className={`text-sm ${labelClasses[stage.state]}`}>{stage.label}</span>
          {stage.state === "complete" && stage.date && (
            <span className="text-xs text-ink-3">{formatDate(stage.date)}</span>
          )}
          {stage.state === "current" && (
            <span className="text-xs text-green">In progress</span>
          )}
          {stage.state === "forced" && (
            <span className="text-xs text-ink">Skipped</span>
          )}
        </div>
      </li>
    ))}
  </ol>
);
