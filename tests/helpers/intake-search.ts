import { mergeSowToolDelta, type SowState } from "@/lib/schemas/sow";
import {
  initialMachineState,
  step,
  type IntakeVariant,
  type MachineCommand,
  type MachineInput,
  type MachineState,
  type TimerId,
} from "@/lib/voice/intake-machine";

// Stage 1 item 5: a bounded search over every ordering of what can happen to the
// intake machine -- the model's frames, the contractor speaking, saves landing,
// timers firing, the Finish button, a network error -- checking properties after
// every step. The machine is pure, so this needs no model, no clock and no
// network, and it finds the orderings a hand-written test never thinks of.
//
// The WORLD below plays the Realtime server and the adapter faithfully enough that
// every event it offers is one the real call can produce: a response_created only
// follows a response.create the machine sent (or, for v1, a server auto-response
// after the contractor speaks); a tool call and a transcript only arrive inside a
// running response; a save result only follows a persist_delta; a timer only fires
// if the machine armed it. The machine is the only thing under test.

type Event =
  | { kind: "contractor"; text: string }
  | { kind: "auto_created" }
  | { kind: "created" }
  | { kind: "tool"; name: string; delta: unknown; label: string }
  | { kind: "say"; text: string; label: string }
  | { kind: "done" }
  | { kind: "save"; callId: string; ok: boolean }
  | { kind: "timer"; id: TimerId }
  | { kind: "finish_button" }
  | { kind: "rate_limit" }
  | { kind: "torn_down" };

export const eventLabel = (e: Event): string => {
  switch (e.kind) {
    case "contractor":
      return `contractor: "${e.text}"`;
    case "tool":
      return `model: ${e.name} ${e.label}`;
    case "say":
      return `model says: ${e.label}`;
    case "save":
      return `save ${e.ok ? "lands" : "fails"} (${e.callId})`;
    case "timer":
      return `timer ${e.id} fires`;
    default:
      return e.kind;
  }
};

// What a contractor says: an answer, a filler, a decline, and "that's it".
const CONTRACTOR: string[] = [
  "Fixed price six hundred, just me.",
  "Yeah.",
  "I'll sort the dates later.",
  "That's it.",
];

// What the model puts in an update_sow: nothing, the name, the crew, the price,
// a declined slot. Each is a delta the real schema accepts.
const DELTAS: Array<{ label: string; delta: unknown }> = [
  { label: "(nothing to record)", delta: {} },
  { label: "customer_name", delta: { customer_name: "Test Customer" } },
  {
    label: "crew",
    delta: { labour_plan: { people_count: 1, duration_days: null, crew_description: "just me" } },
  },
  { label: "pricing", delta: { pricing: { mode: "fixed", fixed_amount: 600 } } },
  { label: "declined dates", delta: { declined_slots: ["working_dates"] } },
];

const SAYS: Array<{ label: string; text: string }> = [
  { label: "a statement", text: "Got it, thanks." },
  { label: "a question", text: "Who's on site with you?" },
  { label: "the name question", text: "Who's this quote for?" },
];

type PendingSave = { callId: string; current: SowState | null; delta: unknown };

export type World = {
  variant: IntakeVariant;
  state: MachineState;
  now: number;
  // Server side.
  // `mode` is the tool_choice the response was created with: the server forces a
  // tool call for "required" and forbids one for "none", so the model cannot do
  // otherwise. "auto" is a server auto-response or a create that set none.
  active: { spoken: boolean; mode: "required" | "none" | "auto"; turnsAtStart: number } | null;
  createOutstanding: boolean; // a response.create was sent and not yet created
  createMode: "required" | "none" | "auto"; // ... and the mode it asked for
  createTurns: number; // contractor turns heard when it was sent
  createSentAt: number;
  autoOwed: boolean; // v1: the server will auto-respond to the contractor
  // Adapter side.
  saves: PendingSave[];
  timers: Partial<Record<TimerId, number>>; // deadline
  callSeq: number;
  // For properties.
  opened: boolean;
  contractorTurns: number;
  spokenSinceContractor: number;
  usedFinishButton: boolean;
  usedRateLimit: boolean;
  tornDown: boolean;
  finished: boolean;
  trail: string[];
};

export const initialWorld = (variant: IntakeVariant): World => ({
  variant,
  state: initialMachineState(variant),
  now: 1_000_000,
  active: null,
  createOutstanding: false,
  createMode: "auto",
  createTurns: 0,
  createSentAt: 0,
  autoOwed: false,
  saves: [],
  timers: {},
  callSeq: 0,
  opened: false,
  contractorTurns: 0,
  spokenSinceContractor: 0,
  usedFinishButton: false,
  usedRateLimit: false,
  tornDown: false,
  finished: false,
  trail: [],
});

const cloneWorld = (w: World): World => ({
  ...w,
  active: w.active ? { ...w.active } : null,
  saves: w.saves.map((s) => ({ ...s })),
  timers: { ...w.timers },
  trail: [...w.trail],
});

const SERVER_CONFIRMS_WITHIN_MS = 1000;

// The call is over once the machine has finished or the connection is gone.
const isOver = (w: World): boolean => w.state.ended || w.tornDown;

export const enabledEvents = (w: World): Event[] => {
  const out: Event[] = [];
  // After the end only STALE things can arrive; they are probed separately.
  if (!w.opened || isOver(w)) return out;
  // A real server confirms a create within a second. Without this the search could
  // leave one unconfirmed for as long as it liked, which no server does.
  if (w.createOutstanding && !w.active && w.now - w.createSentAt >= SERVER_CONFIRMS_WITHIN_MS) {
    return [{ kind: "created" }];
  }
  for (const text of CONTRACTOR) out.push({ kind: "contractor", text });
  if (w.createOutstanding && !w.active) out.push({ kind: "created" });
  if (w.autoOwed && !w.active) out.push({ kind: "auto_created" });
  if (w.active) {
    if (w.active.mode !== "none") {
      for (const d of DELTAS) out.push({ kind: "tool", name: "update_sow", delta: d.delta, label: d.label });
      if (w.variant === "v1") out.push({ kind: "tool", name: "wrap_up", delta: {}, label: "" });
    }
    if (!w.active.spoken && w.active.mode !== "required") {
      for (const s of SAYS) out.push({ kind: "say", text: s.text, label: s.label });
    }
    out.push({ kind: "done" });
  }
  for (const s of w.saves) {
    out.push({ kind: "save", callId: s.callId, ok: true });
    out.push({ kind: "save", callId: s.callId, ok: false });
  }
  for (const id of Object.keys(w.timers) as TimerId[]) out.push({ kind: "timer", id });
  if (!w.usedFinishButton) out.push({ kind: "finish_button" });
  if (!w.usedRateLimit) out.push({ kind: "rate_limit" });
  if (!w.tornDown) out.push({ kind: "torn_down" });
  return out;
};

export type Violation = { property: string; detail: string; trail: string[] };

type Applied = { world: World; violations: Violation[]; commands: MachineCommand[] };

const feed = (w: World, input: MachineInput, violations: Violation[]): MachineCommand[] => {
  const before = w.state;
  const result = step(w.state, input, { now: w.now, channelOpen: !w.tornDown });
  w.state = result.state;
  const fail = (property: string, detail: string) =>
    violations.push({ property, detail, trail: [...w.trail] });

  // No answer appears from nowhere: the SoW changes only when a tool delta is
  // merged or a save lands, never on a timer, a transcript or a button.
  if (
    input.type !== "tool_call" &&
    input.type !== "delta_persisted" &&
    JSON.stringify(before.sow) !== JSON.stringify(result.state.sow)
  ) {
    fail("sow-changes-only-on-extraction", `the SoW changed on a "${input.type}" input`);
  }

  for (const cmd of result.commands) {
    switch (cmd.type) {
      case "send_response_create": {
        if (before.ended) fail("nothing-after-the-end", "a response.create was sent after the call ended");
        const speaking = cmd.toolChoice !== "required";
        // v2 turns the server's auto-response off, so any overlap is the machine's.
        // v1 can race a server auto-response it could not have known about; there
        // the machine is at fault only if its own bookkeeping said one was running.
        const overlapping =
          w.variant === "v2"
            ? w.active || w.createOutstanding
            : before.responseActive || before.unconfirmedRequest !== null;
        if (overlapping) {
          fail(
            "one-response-at-a-time",
            `a response.create was sent while ${w.active ? "a response was running" : "another was outstanding"}`,
          );
        }
        // The opening is excepted: nothing has been spoken when it is sent.
        if (speaking && w.spokenSinceContractor >= 1) {
          fail(
            "no-double-speaking",
            "Motko was asked to speak again with no contractor turn since it last spoke",
          );
        }
        w.createOutstanding = true;
        w.createMode = cmd.toolChoice ?? "auto";
        w.createTurns = w.contractorTurns;
        w.createSentAt = w.now;
        break;
      }
      case "persist_delta":
        // A save after the end is allowed: an answer that arrives late is still kept.
        w.saves.push({ callId: cmd.callId, current: cmd.current, delta: cmd.delta });
        break;
      case "start_timer":
        w.timers[cmd.id] = w.now + cmd.ms;
        break;
      case "cancel_timer":
        delete w.timers[cmd.id];
        break;
      case "finish": {
        if (before.ended) fail("nothing-after-the-end", "the call finished twice");
        w.finished = true;
        const s = cmd.summary;
        const sowHasName = !!s.sow?.customer_name;
        if (s.reason !== "manual" && !sowHasName && !s.customerNameAsked) {
          fail(
            "name-before-a-non-manual-finish",
            `finished (${s.reason}) with no customer name captured and the name never asked`,
          );
        }
        break;
      }
      default:
        break;
    }
  }

  if (isOver(w)) {
    // Every timer must be resolved when the call ends.
    for (const id of Object.keys(w.timers) as TimerId[]) {
      fail("timers-resolved-at-the-end", `timer "${id}" was still armed after the call ended`);
      delete w.timers[id];
    }
  }
  return result.commands;
};

export const applyEvent = (world: World, event: Event): Applied => {
  const w = cloneWorld(world);
  const violations: Violation[] = [];
  w.trail.push(eventLabel(event));
  w.now += 400;

  switch (event.kind) {
    case "contractor":
      w.contractorTurns += 1;
      w.spokenSinceContractor = 0;
      if (w.variant === "v1") w.autoOwed = true;
      feed(w, { type: "speech_started" }, violations);
      feed(w, { type: "transcript", speaker: "contractor", text: event.text }, violations);
      break;
    case "auto_created": {
      // The server answers the contractor on its own (v1 only). A response.create
      // the machine had already sent now collides, and the server says so.
      const collided = w.createOutstanding;
      w.autoOwed = false;
      w.createOutstanding = false;
      w.active = { spoken: false, mode: "auto", turnsAtStart: w.contractorTurns };
      feed(w, { type: "response_created" }, violations);
      if (collided) {
        feed(
          w,
          {
            type: "error",
            code: "conversation_already_has_active_response",
            message: "Conversation already has an active response",
          },
          violations,
        );
      }
      break;
    }
    case "created":
      w.createOutstanding = false;
      w.autoOwed = false;
      w.active = { spoken: false, mode: w.createMode, turnsAtStart: w.createTurns };
      feed(w, { type: "response_created" }, violations);
      break;
    case "tool": {
      w.callSeq += 1;
      feed(
        w,
        { type: "tool_call", name: event.name, callId: `call_${w.callSeq}`, args: JSON.stringify(event.delta) },
        violations,
      );
      break;
    }
    case "say":
      if (w.active) w.active.spoken = true;
      feed(w, { type: "transcript", speaker: "assistant", text: event.text }, violations);
      break;
    case "done": {
      const spoken = !!w.active?.spoken;
      // A reply that BEGAN before the contractor's latest turn is not an answer to
      // it, so it does not count as Motko having spoken since that turn.
      const answeredLatest = w.active?.turnsAtStart === w.contractorTurns;
      w.active = null;
      if (spoken && answeredLatest) w.spokenSinceContractor += 1;
      feed(
        w,
        {
          type: "response_done",
          event: {
            type: "response.done",
            response: { output: [{ type: spoken ? "message" : "function_call" }] },
          },
        },
        violations,
      );
      break;
    }
    case "save": {
      const i = w.saves.findIndex((s) => s.callId === event.callId);
      const save = w.saves[i];
      if (!save) break;
      w.saves.splice(i, 1);
      let merged: SowState | null = null;
      if (event.ok) {
        try {
          merged = mergeSowToolDelta(save.current, save.delta);
        } catch {
          merged = null;
        }
      }
      feed(w, { type: "delta_persisted", callId: save.callId, sow: merged }, violations);
      break;
    }
    case "timer": {
      const deadline = w.timers[event.id] ?? w.now;
      w.now = Math.max(w.now, deadline);
      delete w.timers[event.id];
      feed(w, { type: "timer", id: event.id }, violations);
      break;
    }
    case "finish_button":
      w.usedFinishButton = true;
      feed(w, { type: "finish_pressed" }, violations);
      break;
    case "rate_limit":
      w.usedRateLimit = true;
      // A refused create is no longer outstanding; the server sends the error.
      w.createOutstanding = false;
      feed(
        w,
        { type: "error", code: "rate_limit_exceeded", message: "Rate limit reached" },
        violations,
      );
      break;
    case "torn_down":
      w.tornDown = true;
      w.active = null;
      w.createOutstanding = false;
      feed(w, { type: "call_torn_down" }, violations);
      break;
  }
  return { world: w, violations, commands: [] };
};

// The deterministic "cooperative" driver: complete whatever is running, land every
// save, fire timers, and let the contractor say they are finished. A reachable
// state from which this cannot end the call is a stuck call.
const cooperativeNext = (w: World, usedTool: boolean): Event | null => {
  const events = enabledEvents(w);
  const pick = (pred: (e: Event) => boolean) => events.find(pred) ?? null;
  const response = w.active;
  return (
    pick((e) => e.kind === "created") ??
    pick((e) => e.kind === "auto_created") ??
    (response && !usedTool
      ? pick((e) => e.kind === "tool" && e.name === "update_sow" && e.label === "(nothing to record)")
      : null) ??
    (response && !response.spoken
      ? pick((e) => e.kind === "say" && e.label === "a statement")
      : null) ??
    pick((e) => e.kind === "done") ??
    pick((e) => e.kind === "save" && e.ok) ??
    pick((e) => e.kind === "timer") ??
    pick((e) => e.kind === "contractor" && e.text === "That's it.")
  );
};

export const driveToEnd = (start: World, maxSteps = 250): { ended: boolean; world: World } => {
  let w = start;
  let usedTool = false; // the cooperative model records at most once per response
  for (let i = 0; i < maxSteps && !isOver(w); i += 1) {
    const event = cooperativeNext(w, usedTool);
    if (!event) break;
    if (event.kind === "tool") usedTool = true;
    if (event.kind === "created" || event.kind === "auto_created") usedTool = false;
    w = applyEvent(w, event).world;
  }
  return { ended: isOver(w), world: w };
};

// After the call ends, late frames still arrive (a stale timer, a response that
// was in flight, a save result). None may restart anything.
export const probeAfterEnd = (w: World): Violation[] => {
  const violations: Violation[] = [];
  // A torn-down connection delivers no more frames, so only a call the machine
  // itself finished can receive late ones.
  if (!w.state.ended) return violations;
  const stale: MachineInput[] = [
    { type: "timer", id: "detour" },
    { type: "timer", id: "defer" },
    { type: "response_created" },
    {
      type: "response_done",
      event: { type: "response.done", response: { output: [{ type: "message" }] } },
    },
    { type: "transcript", speaker: "contractor", text: "Hello?" },
    { type: "transcript", speaker: "assistant", text: "Who's this quote for?" },
    { type: "tool_call", name: "update_sow", callId: "late", args: "{}" },
    { type: "finish_pressed" },
  ];
  for (const input of stale) {
    const probe = cloneWorld(w);
    probe.trail.push(`(late) ${input.type}`);
    const result = step(probe.state, input, { now: probe.now + 1000, channelOpen: false });
    const bad = result.commands.filter(
      (c) => c.type === "send_response_create" || c.type === "finish",
    );
    if (bad.length > 0) {
      violations.push({
        property: "nothing-after-the-end",
        detail: `a late "${input.type}" after the call ended made the machine ${bad.map((b) => b.type).join(", ")}`,
        trail: probe.trail,
      });
    }
  }
  return violations;
};

const key = (w: World): string => {
  const s = w.state;
  const timers = Object.fromEntries(
    Object.entries(w.timers).map(([id, deadline]) => [id, (deadline as number) - w.now]),
  );
  return JSON.stringify([
    { ...s, sessionStartedAt: 0 },
    w.active,
    w.createOutstanding,
    w.createMode,
    w.createTurns === w.contractorTurns,
    w.autoOwed,
    w.saves.map((x) => [x.callId, x.delta]),
    timers,
    Math.min(w.contractorTurns, 3),
    w.spokenSinceContractor,
    w.usedFinishButton,
    w.usedRateLimit,
    w.tornDown,
  ]);
};

// Opens the call the way the adapter does: channel_opened sends the opening.
export const openedWorld = (variant: IntakeVariant, violations: Violation[] = []): World => {
  const root = initialWorld(variant);
  root.trail.push("channel opened");
  root.opened = true;
  feed(root, { type: "channel_opened" }, violations);
  return root;
};

export type SearchResult = {
  variant: IntakeVariant;
  depth: number;
  statesExplored: number;
  /** The deepest level searched to the end; a truncated search stopped inside the next. */
  depthCompleted: number;
  truncated: boolean;
  stuck: number;
  endedStates: number;
  violations: Violation[];
};

export const searchOrderings = (
  variant: IntakeVariant,
  options: { depth: number; maxStates?: number; livenessEvery?: number } = { depth: 12 },
): SearchResult => {
  const maxStates = options.maxStates ?? 400_000;
  const livenessEvery = options.livenessEvery ?? 50;

  const rootViolations: Violation[] = [];
  const root = openedWorld(variant, rootViolations);

  const seen = new Set<string>([key(root)]);
  let frontier: World[] = [root];
  let explored = 1;
  let truncated = false;
  let stuck = 0;
  let endedStates = 0;
  const violations: Violation[] = [...rootViolations];
  const reported = new Set<string>();
  const report = (v: Violation) => {
    const id = `${v.property}|${v.detail}`;
    if (reported.has(id)) return; // keep the SHORTEST trail: BFS finds it first
    reported.add(id);
    violations.push(v);
  };
  rootViolations.forEach((v) => reported.add(`${v.property}|${v.detail}`));

  let depthCompleted = 0;
  for (let depth = 0; depth < options.depth && frontier.length > 0 && !truncated; depth += 1) {
    const next: World[] = [];
    for (const w of frontier) {
      for (const event of enabledEvents(w)) {
        const applied = applyEvent(w, event);
        applied.violations.forEach(report);
        const k = key(applied.world);
        if (seen.has(k)) continue;
        seen.add(k);
        explored += 1;
        if (isOver(applied.world)) {
          endedStates += 1;
          probeAfterEnd(applied.world).forEach(report);
        } else {
          next.push(applied.world);
          if (explored % livenessEvery === 0) {
            const driven = driveToEnd(applied.world);
            if (!driven.ended) {
              stuck += 1;
              report({
                property: "every-path-terminates",
                detail: "from this state the call cannot be brought to an end by a cooperative contractor and model",
                trail: applied.world.trail,
              });
            } else {
              // The cooperative path also has to leave no timer armed.
              probeAfterEnd(driven.world).forEach(report);
            }
          }
        }
        if (explored >= maxStates) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
    }
    frontier = next;
    if (!truncated) depthCompleted = depth + 1;
  }
  return {
    variant,
    depth: options.depth,
    statesExplored: explored,
    depthCompleted,
    truncated,
    stuck,
    endedStates,
    violations,
  };
};

// A small seeded generator so a failing walk can be replayed exactly.
const rng = (seed: number) => {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 0x100000000;
  };
};

export type WalkResult = {
  variant: IntakeVariant;
  walks: number;
  depth: number;
  endedWalks: number;
  violations: Violation[];
};

// Exhaustive search is blocked by branching well before depth 12, so the deeper
// orderings are covered by many seeded random walks of up to `depth` events. Same
// world, same properties; only the choice of the next event differs.
export const randomWalks = (
  variant: IntakeVariant,
  options: { walks: number; depth: number; seed: number },
): WalkResult => {
  const random = rng(options.seed);
  const violations: Violation[] = [];
  const reported = new Set<string>();
  const report = (v: Violation) => {
    const id = `${v.property}|${v.detail}`;
    if (reported.has(id)) return;
    reported.add(id);
    violations.push(v);
  };
  let endedWalks = 0;
  for (let n = 0; n < options.walks; n += 1) {
    let w = openedWorld(variant);
    for (let i = 0; i < options.depth && !isOver(w); i += 1) {
      const events = enabledEvents(w);
      const event = events[Math.floor(random() * events.length)];
      if (!event) break;
      const applied = applyEvent(w, event);
      applied.violations.forEach(report);
      w = applied.world;
    }
    if (isOver(w)) {
      endedWalks += 1;
      probeAfterEnd(w).forEach(report);
    } else {
      const driven = driveToEnd(w);
      if (!driven.ended) {
        report({
          property: "every-path-terminates",
          detail: "a cooperative contractor and model cannot bring this call to an end",
          trail: w.trail,
        });
      }
    }
  }
  return { variant, walks: options.walks, depth: options.depth, endedWalks, violations };
};
