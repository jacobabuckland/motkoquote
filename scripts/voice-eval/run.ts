/**
 * VOICE-9: the text-mode voice eval.
 *
 *   NODE_USE_ENV_PROXY=1 npm run eval:voice -- --label baseline
 *   npm run eval:voice -- --only bathroom-fixed-600 --runs 3
 *
 * Opens a REAL Realtime session with the production instructions and tools, but
 * with text output, scripts the contractor's side from tests/voice-evals/
 * scenarios/*.json, and runs the production intake machine (VOICE-4) against it,
 * so the controller's decisions -- which question, when, when to wrap -- are the
 * ones under test. Scores each run and writes JSON to harness/results/voice-eval/.
 *
 * WHAT THIS DOES NOT TEST: audio, turn detection, interruption, latency, the mic
 * gate, or how anything SOUNDS. See tests/voice-evals/README.md.
 *
 * Needs OPENAI_API_KEY, or a network proxy that injects one (then leave it unset).
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { VOICE_MODEL } from "@/lib/models";
import {
  ACCOUNT_REALTIME_TOOLS,
  BASE_REALTIME_TOOLS,
  buildJobIntakeInstructions,
  buildJobIntakeInstructionsV2,
} from "@/lib/voice/job-intake-prompt";
import { mergeSowToolDelta, type SowState } from "@/lib/schemas/sow";
import {
  initialMachineState,
  step,
  type MachineCommand,
  type MachineInput,
  type MachineState,
  type TimerId,
} from "@/lib/voice/intake-machine";
import { parseScenario, type VoiceEvalScenario } from "@/lib/voice-eval/scenario";
import { scoreRun, summarise, type EvalRunRecord, type EvalTurn } from "@/lib/voice-eval/score";

const ROOT = path.resolve(__dirname, "../..");
const SCENARIO_DIR = path.join(ROOT, "tests/voice-evals/scenarios");
const OUT_DIR = path.join(ROOT, "harness/results/voice-eval");
const RUN_TIMEOUT_MS = 150_000;
const MAX_CONTRACTOR_TURNS = 24;

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const label = flag("label") ?? "run";
const only = flag("only");
const runsPer = Number(flag("runs") ?? "1");
const variant: "v1" | "v2" = flag("variant") === "v2" ? "v2" : "v1";

const loadScenarios = (): VoiceEvalScenario[] =>
  readdirSync(SCENARIO_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => parseScenario(JSON.parse(readFileSync(path.join(SCENARIO_DIR, f), "utf8"))))
    .filter((s) => !only || s.id === only);

const mintSecret = async (scenario: VoiceEvalScenario): Promise<string> => {
  const p = scenario.personalisation;
  const build = variant === "v2" ? buildJobIntakeInstructionsV2 : buildJobIntakeInstructions;
  const instructions = build({
    firstName: p.firstName ?? null,
    trade: p.trade ?? null,
    includeAccountTools: true,
    teamMembers: p.teamMembers ?? [],
    isFirstJob: p.isFirstJob ?? false,
    hasDayRate: p.hasDayRate ?? true,
  });
  const key = process.env.OPENAI_API_KEY;
  const response = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({
      session: {
        type: "realtime",
        model: VOICE_MODEL,
        output_modalities: ["text"],
        instructions,
        tools: [...BASE_REALTIME_TOOLS, ...ACCOUNT_REALTIME_TOOLS],
        tool_choice: "auto",
      },
    }),
  });
  if (!response.ok) throw new Error(`client_secrets ${response.status}: ${await response.text()}`);
  return ((await response.json()) as { value: string }).value;
};

type Frame = {
  type: string;
  text?: string;
  name?: string;
  call_id?: string;
  arguments?: string;
  error?: { code?: string; message?: string };
};

const runOnce = async (scenario: VoiceEvalScenario): Promise<EvalRunRecord> => {
  const secret = await mintSecret(scenario);
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${VOICE_MODEL}`, {
    headers: { Authorization: `Bearer ${secret}` },
  });

  let state: MachineState = initialMachineState(variant);
  const timers = new Map<TimerId, ReturnType<typeof setTimeout>>();
  const turns: EvalTurn[] = [];
  const pendingSaves = new Set<string>();
  let endedReason = "timeout";
  let record: EvalRunRecord | null = null;
  let lastAssistantText = "";
  let contractorTurns = 0;
  const usedReplies = new Set<number>();

  const finishRun = (resolve: (r: EvalRunRecord) => void, reason: string) => {
    if (record) return;
    endedReason = reason;
    for (const t of timers.values()) clearTimeout(t);
    record = {
      scenarioId: scenario.id,
      turns,
      finalSow: state.sow,
      endedReason,
      customerNameAsked: state.customerNameAsked,
      spokenQuestions: state.questionsAsked,
      requiredSlotsAsked: state.askedRequiredSlots,
    };
    try {
      ws.close();
    } catch {
      /* already closed */
    }
    resolve(record);
  };

  return new Promise<EvalRunRecord>((resolve, reject) => {
    const overall = setTimeout(() => finishRun(resolve, "timeout"), RUN_TIMEOUT_MS);

    const send = (payload: unknown) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
    };

    const execute = (cmd: MachineCommand) => {
      switch (cmd.type) {
        case "send_response_create":
          send({
            type: "response.create",
            ...(cmd.instructions || cmd.toolChoice
              ? {
                  response: {
                    ...(cmd.instructions ? { instructions: cmd.instructions } : {}),
                    ...(cmd.toolChoice ? { tool_choice: cmd.toolChoice } : {}),
                  },
                }
              : {}),
          });
          break;
        case "send_tool_ack":
          send({
            type: "conversation.item.create",
            item: {
              type: "function_call_output",
              call_id: cmd.callId,
              output: JSON.stringify(cmd.output),
            },
          });
          break;
        case "persist_delta": {
          // No database in an eval: the merge is the same pure function the
          // server runs, so the SoW the machine sees is the SoW production builds.
          let merged: SowState | null = null;
          try {
            merged = mergeSowToolDelta(cmd.current, cmd.delta);
          } catch {
            merged = null;
          }
          pendingSaves.add(cmd.callId);
          setImmediate(() => {
            pendingSaves.delete(cmd.callId);
            feed({ type: "delta_persisted", callId: cmd.callId, sow: merged });
          });
          break;
        }
        case "start_timer": {
          const old = timers.get(cmd.id);
          if (old) clearTimeout(old);
          timers.set(
            cmd.id,
            setTimeout(() => {
              timers.delete(cmd.id);
              feed({ type: "timer", id: cmd.id });
            }, cmd.ms),
          );
          break;
        }
        case "cancel_timer": {
          const old = timers.get(cmd.id);
          if (old) clearTimeout(old);
          timers.delete(cmd.id);
          break;
        }
        case "finish":
          finishRun(resolve, cmd.summary.reason);
          break;
        default:
          break;
      }
    };

    const feed = (input: MachineInput) => {
      if (record) return;
      const result = step(state, input, { now: Date.now(), channelOpen: ws.readyState === WebSocket.OPEN });
      state = result.state;
      for (const cmd of result.commands) execute(cmd);
    };

    const contractorReply = (): string => {
      if (contractorTurns === 0) return scenario.opening;
      for (let i = 0; i < scenario.replies.length; i += 1) {
        const reply = scenario.replies[i];
        if (!reply || usedReplies.has(i)) continue;
        if (new RegExp(reply.when, "i").test(lastAssistantText)) {
          usedReplies.add(i);
          return reply.say;
        }
      }
      return scenario.fallback;
    };

    const contractorSpeaks = () => {
      if (record || contractorTurns >= MAX_CONTRACTOR_TURNS) return;
      const text = contractorReply();
      contractorTurns += 1;
      turns.push({ speaker: "contractor", text, sowAtTurn: null });
      send({
        type: "conversation.item.create",
        item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
      });
      feed({ type: "speech_started" });
      feed({ type: "transcript", speaker: "contractor", text });
      // Text mode has no server VAD to auto-create the reply, so emulate what
      // production does after every contractor turn -- unless something is
      // already running or queued, in which case that response will carry it.
      // v2 has no auto-response (create_response: false): the machine sends it.
      if (
        variant === "v1" &&
        !state.responseActive &&
        state.responseQueue.length === 0 &&
        state.toolCallsPending === 0
      ) {
        send({ type: "response.create" });
      }
    };

    ws.on("open", () => {
      // The machine opens the call exactly as the component does on dc.onopen.
      feed({ type: "channel_opened" });
    });

    ws.on("message", (raw) => {
      let frame: Frame;
      try {
        frame = JSON.parse(String(raw)) as Frame;
      } catch {
        return;
      }
      switch (frame.type) {
        case "error":
          feed({
            type: "error",
            code: frame.error?.code ?? "unknown",
            message: frame.error?.message ?? "",
          });
          break;
        case "response.created":
          feed({ type: "response_created" });
          break;
        case "response.output_text.done": {
          if (!frame.text) break;
          lastAssistantText = frame.text;
          turns.push({ speaker: "assistant", text: frame.text, sowAtTurn: state.sow });
          feed({ type: "transcript", speaker: "assistant", text: frame.text });
          break;
        }
        case "response.function_call_arguments.done":
          feed({
            type: "tool_call",
            name: frame.name ?? "",
            callId: frame.call_id ?? "",
            args: frame.arguments ?? "{}",
          });
          break;
        case "response.done": {
          const wasExtraction = state.extractionInFlight;
          feed({ type: "response_done", event: frame });
          const spoken = (frame as { response?: { output?: Array<{ type?: string }> } }).response?.output?.some(
            (item) => item.type === "message",
          );
          // The scripted contractor answers each spoken turn, after a beat so a
          // follow-up tool call lands first.
          if (spoken && !wasExtraction && !record) setTimeout(contractorSpeaks, 150);
          break;
        }
        default:
          break;
      }
    });

    ws.on("error", (err) => {
      clearTimeout(overall);
      reject(err);
    });
    ws.on("close", () => {
      clearTimeout(overall);
      if (!record) finishRun(resolve, "closed");
    });
  });
};

// Re-scores a stored run with the CURRENT scorer, no model calls. Used when the
// scoring heuristics change, so an old baseline stays comparable with a new run.
const rescore = (file: string) => {
  const stored = JSON.parse(readFileSync(file, "utf8")) as {
    results: Array<{ scenarioId: string; run: number; record: EvalRunRecord }>;
  } & Record<string, unknown>;
  const byId = new Map(loadScenarios().map((s) => [s.id, s]));
  const results = stored.results.flatMap((r) => {
    const scenario = byId.get(r.scenarioId);
    return scenario ? [{ ...r, metrics: scoreRun(scenario, r.record) }] : [];
  });
  const next = { ...stored, rescoredAt: new Date().toISOString(), summary: summarise(results.map((r) => r.metrics)), results };
  writeFileSync(file, JSON.stringify(next, null, 2));
  console.log(JSON.stringify(next.summary, null, 2));
};

const main = async () => {
  const rescoreFile = flag("rescore");
  if (rescoreFile) return rescore(path.resolve(rescoreFile));
  const scenarios = loadScenarios();
  if (scenarios.length === 0) throw new Error("no scenarios matched");
  mkdirSync(OUT_DIR, { recursive: true });

  const results: Array<{
    scenarioId: string;
    run: number;
    metrics: ReturnType<typeof scoreRun>;
    record: EvalRunRecord;
  }> = [];

  for (const scenario of scenarios) {
    for (let n = 1; n <= runsPer; n += 1) {
      process.stdout.write(`${scenario.id} #${n} … `);
      try {
        const record = await runOnce(scenario);
        const metrics = scoreRun(scenario, record);
        results.push({ scenarioId: scenario.id, run: n, metrics, record });
        console.log(
          `${record.endedReason}  slots ${(metrics.requiredSlotCompletion * 100).toFixed(0)}%  ` +
            `questions ${metrics.spokenQuestions}  name ${metrics.customerNameAsked ? "asked" : "not asked"}`,
        );
      } catch (err) {
        console.log(`FAILED: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  const summary = summarise(results.map((r) => r.metrics));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(OUT_DIR, `${label}-${stamp}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        label,
        generatedAt: new Date().toISOString(),
        model: VOICE_MODEL,
        mode: "text",
        variant,
        runsPerScenario: runsPer,
        summary,
        results,
      },
      null,
      2,
    ),
  );
  console.log("\nsummary", JSON.stringify(summary, null, 2));
  console.log(`written ${path.relative(ROOT, file)}`);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
