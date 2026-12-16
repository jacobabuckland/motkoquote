/**
 * Differential replay: run recorded calls through the old and the new intake
 * machine and classify every difference.
 *
 *   npm run replay -- tests/replay/recordings/*.json                 # old = origin/main
 *   npm run replay -- rec.json --old <git-ref> --allow ask_text
 *
 * Exit status 1 if any recording behaves differently in a way that is not
 * expected (see EXPECTED_KINDS in src/lib/voice/recording.ts, plus --allow), so a
 * voice or drafting PR cannot merge with an unexplained difference.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, copyFileSync, mkdirSync, symlinkSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { diffTraces, EXPECTED_KINDS, type ReplayTrace, type TraceDifference } from "@/lib/voice/recording";

const ROOT = path.resolve(__dirname, "../..");
const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const oldRef = flag("old") ?? "origin/main";
const allowed = new Set((flag("allow") ?? "").split(",").filter(Boolean));
const files = args.filter((a, i) => a.endsWith(".json") && args[i - 1] !== "--old" && args[i - 1] !== "--allow");
if (files.length === 0) {
  console.error("usage: replay -- <recording.json>... [--old <git-ref>] [--allow kind,kind]");
  process.exit(2);
}

const dump = (cwd: string, file: string): ReplayTrace =>
  JSON.parse(
    execFileSync("npx", ["tsx", "scripts/replay/dump.ts", path.resolve(file)], {
      cwd,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, NODE_NO_WARNINGS: "1" },
    }),
  ) as ReplayTrace;

// The old tree: a throwaway worktree of the ref, sharing this tree's node_modules.
// The replay library itself may not exist at the old ref, so it is copied in.
const tmp = mkdtempSync(path.join(os.tmpdir(), "replay-old-"));
const oldTree = path.join(tmp, "tree");
let exit = 0;
try {
  execFileSync("git", ["worktree", "add", "--detach", oldTree, oldRef], { cwd: ROOT, stdio: "ignore" });
  symlinkSync(path.join(ROOT, "node_modules"), path.join(oldTree, "node_modules"));
  mkdirSync(path.join(oldTree, "scripts/replay"), { recursive: true });
  copyFileSync(path.join(ROOT, "src/lib/voice/recording.ts"), path.join(oldTree, "src/lib/voice/recording.ts"));
  copyFileSync(path.join(ROOT, "scripts/replay/dump.ts"), path.join(oldTree, "scripts/replay/dump.ts"));

  for (const file of files) {
    const before = dump(oldTree, file);
    const after = dump(ROOT, file);
    const diffs: TraceDifference[] = diffTraces(before, after);
    const bad = diffs.filter((d) => !EXPECTED_KINDS.has(d.kind) && !allowed.has(d.kind));
    console.log(`${path.basename(file)}: ${diffs.length === 0 ? "identical" : `${diffs.length} difference(s), ${bad.length} unexplained`}`);
    for (const d of diffs) {
      const mark = bad.includes(d) ? "  !" : "   ";
      console.log(`${mark} [${d.kind}] ${d.index === null ? "at the end" : `input ${d.index} (${d.inputType})`}: ${d.detail}`);
    }
    if (bad.length > 0) exit = 1;
  }
} finally {
  try {
    execFileSync("git", ["worktree", "remove", "--force", oldTree], { cwd: ROOT, stdio: "ignore" });
  } catch {
    /* already gone */
  }
  if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true });
}
process.exit(exit);
