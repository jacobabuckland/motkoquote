/**
 * Prints the trace the CURRENT tree's intake machine produces for a recording.
 *
 *   npx tsx scripts/replay/dump.ts recording.json
 *
 * Run once in this tree and once in a worktree of the old ref by scripts/replay/diff.ts;
 * it is its own script so each side uses that tree's own machine and nothing else.
 */
import { readFileSync } from "node:fs";
import { replayRecording, type Recording } from "@/lib/voice/recording";

const file = process.argv[2];
if (!file) {
  console.error("usage: dump.ts recording.json");
  process.exit(2);
}
const recording = JSON.parse(readFileSync(file, "utf8")) as Recording;
process.stdout.write(JSON.stringify(replayRecording(recording)));
