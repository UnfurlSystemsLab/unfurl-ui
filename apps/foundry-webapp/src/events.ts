/**
 * Projectors over a run's stored events (LLD-foundry-configurator-and-console 13.5): what the events add to a run that its
 * checkpoints cannot give, the words for a history's completeness, and the drill-down (Foundry slice 5): the identifiers the
 * events table links and a supervisor's workers. Pure functions: no React and no requests. Nothing is
 * derived that Foundry's allow-listed events do not carry: model, validation, correction and guardrail events are not
 * stored (Foundry LLD 8), so no stage is marked from them, and tool calls are counted as calls, never as tool rounds.
 */
import type { FoundryCompletenessDetail, FoundryInstant, FoundryStoredEvent } from "@unfurl/foundry-client";
import type { OverlayMark } from "./views.js";

/** The tool step a phase is in, from its last tool event that has not ended: a call running, or a call waiting for approval. */
export type ActiveToolStep = { readonly toolName: string; readonly status: "CALLED" | "APPROVAL_REQUIRED" };

/** What a phase's stored events say: its active tool step (if any), and its tool calls and failures so far. */
export type PhaseActivity = {
  readonly activeTool: ActiveToolStep | null;
  readonly toolCalls: number;
  readonly toolFailures: number;
};

/** What a run's stored events say, by phase, with the run's token totals from its cost events. */
export type RunActivity = {
  readonly phases: ReadonlyMap<string, PhaseActivity>;
  readonly promptTokens: number;
  readonly completionTokens: number;
};

/** A string field of an event's data, or undefined. */
function text(event: FoundryStoredEvent, key: string): string | undefined {
  const value = event.data[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** A numeric field of an event's data, or 0. */
function count(event: FoundryStoredEvent, key: string): number {
  const value = event.data[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Projector (fold over the events in position order): each phase's open tool calls, its calls and failures, and the run's
 * token totals.
 * - `TOOL_CHANGED` `CALLED` or `APPROVAL_REQUIRED` opens a step for its tool (a later status of the same tool replaces it);
 *   `COMPLETED` or `FAILED` ends it. `CALLED` counts a call, `FAILED` a failure.
 * - A phase that ends (`PHASE_CHANGED` `COMPLETED`, `FAILED` or `SKIPPED`) and a run that ends (`TERMINAL`) end every open step.
 * - The active step is the one opened last that is still open.
 * - `COST_CHANGED` adds its token counts to the run's totals.
 */
export function eventActivity(events: readonly FoundryStoredEvent[]): RunActivity {
  type Working = { open: Map<string, ActiveToolStep>; toolCalls: number; toolFailures: number };
  const phases = new Map<string, Working>();
  const phase = (phaseId: string): Working => {
    let working = phases.get(phaseId);
    if (!working) { working = { open: new Map(), toolCalls: 0, toolFailures: 0 }; phases.set(phaseId, working); }
    return working;
  };
  let promptTokens = 0, completionTokens = 0;
  for (const event of events) {
    const phaseId = text(event, "phaseId");
    const status = text(event, "status");
    if (event.type === "TOOL_CHANGED" && phaseId) {
      const working = phase(phaseId);
      const toolName = text(event, "toolName") ?? "(unnamed tool)";
      // Re-inserting keeps the Map's order the order steps were last opened in.
      working.open.delete(toolName);
      if (status === "CALLED" || status === "APPROVAL_REQUIRED") working.open.set(toolName, { toolName, status });
      if (status === "CALLED") working.toolCalls++;
      if (status === "FAILED") working.toolFailures++;
    } else if (event.type === "PHASE_CHANGED" && phaseId) {
      const working = phase(phaseId);
      if (status === "COMPLETED" || status === "FAILED" || status === "SKIPPED") working.open.clear();
    } else if (event.type === "TERMINAL") {
      for (const working of phases.values()) working.open.clear();
    } else if (event.type === "COST_CHANGED") {
      promptTokens += count(event, "promptTokens");
      completionTokens += count(event, "completionTokens");
    }
  }
  return {
    phases: new Map([...phases].map(([phaseId, working]) => {
      const steps = [...working.open.values()];
      return [phaseId, { activeTool: steps[steps.length - 1] ?? null, toolCalls: working.toolCalls, toolFailures: working.toolFailures }];
    })),
    promptTokens,
    completionTokens
  };
}

/**
 * The loop stages a phase's active tool step marks (LLD 13.5): `tool-execution` while a call runs, `tool-policy` while a call
 * waits for approval. No other stage is marked, because no stored event names it.
 */
export function stageMarks(activity: PhaseActivity | undefined): ReadonlyMap<string, OverlayMark> {
  const step = activity?.activeTool;
  if (!step) return new Map();
  return step.status === "CALLED"
    ? new Map([["tool-execution", { status: "running", note: `running ${step.toolName}` }]])
    : new Map([["tool-policy", { status: "waiting", note: `waits for approval of ${step.toolName}` }]]);
}

/** The words for each reason Foundry gives a gap (Foundry LLD 8, DEPLOYMENT-REFERENCE). */
const REASON_WORDS: Readonly<Record<string, string>> = {
  TRUNCATED: "Foundry stopped storing this run's events at its per-run limit.",
  APPEND_FAILED: "Foundry could not store some events; the run itself was not affected.",
  RECOVERY: "The run was continued after a restart or by another process, so this stretch was not counted.",
  NOT_COUNTED: "The run began before the event store was in the composition.",
  CHECKPOINT_HISTORY_UNAVAILABLE: "Foundry could not read the run's checkpoints, so nothing can be reconciled."
};

/** A gap's reason in words; a reason this UI does not know is shown by its code, and no reason says what differs. */
export function reasonWords(detail: FoundryCompletenessDetail): string {
  if (detail.reason === null) return "The stored events differ from the count.";
  return REASON_WORDS[detail.reason] ?? `Foundry's reason: ${detail.reason}.`;
}

/** The sentence for each completeness state (LLD 13.5). */
export function completenessSentence(completeness: string): string {
  switch (completeness) {
    case "COMPLETE": return "Every event of this run is stored.";
    case "OPEN": return "The run is still in progress: its history is not complete yet.";
    case "INCOMPLETE": return "Some events of this run are missing or cannot be shown to be stored.";
    default: return `Foundry states this history's completeness as ${completeness}.`;
  }
}

/** One `name value` pair of an event's data, with what its value opens (LLD 13.5): an agent run, an agent, or nothing. */
export type EventDataPair = { readonly key: string; readonly value: string; readonly opens: "agent-run" | "agent" | null };

/**
 * The data keys whose value the events table links (LLD 13.5, Foundry slice 5): a `childRunId` is an agent run (a task's on
 * `TASK_CHANGED`, a worker's on `DELEGATION_CHANGED`), and a `workerRef` is the worker's agent.
 */
const OPENS: Readonly<Record<string, EventDataPair["opens"]>> = { childRunId: "agent-run", workerRef: "agent" };

/** An event's data as `name value` pairs in Foundry's order, each with what it opens; a non-text value is shown as JSON. */
export function eventDataPairs(event: FoundryStoredEvent): readonly EventDataPair[] {
  return Object.entries(event.data).map(([key, value]) => {
    const shown = typeof value === "string" ? value : JSON.stringify(value);
    return { key, value: shown, opens: typeof value === "string" && value !== "" ? OPENS[key] ?? null : null };
  });
}

/** An event's data as `name value` pairs in Foundry's order, as one line of text. */
export function eventDataText(event: FoundryStoredEvent): string {
  return eventDataPairs(event).map(pair => `${pair.key} ${pair.value}`).join(", ");
}

/**
 * One worker a supervisor run's agent tools started (LLD 12.6 and 13.5): the worker's agent, its run, its latest status in
 * words, and when it started.
 */
export type WorkerRow = { readonly workerRef: string; readonly childRunId: string; readonly status: string; readonly at: FoundryInstant };

/**
 * Projector (fold over the events in position order): a run's workers from its `DELEGATION_CHANGED` events (Foundry LLD
 * 6.3), one row per worker run in the order of its first event. The status is the latest event's: `STARTED`, or `COMPLETED`
 * with its `outcome` and any `failureCode`. A worker adopted by `continue-worker` emits `STARTED` and `COMPLETED` again for the
 * same run, so it stays one row, keeping when it first started. An event without `childRunId` or `workerRef` makes no row.
 */
export function workersFromEvents(events: readonly FoundryStoredEvent[]): readonly WorkerRow[] {
  const rows = new Map<string, WorkerRow>();
  for (const event of events) {
    if (event.type !== "DELEGATION_CHANGED") continue;
    const childRunId = text(event, "childRunId");
    const workerRef = text(event, "workerRef");
    if (childRunId === undefined || workerRef === undefined) continue;
    const status = text(event, "status") ?? "unknown";
    const outcome = text(event, "outcome");
    const failureCode = text(event, "failureCode");
    const words = `${status}${outcome ? ` (${outcome})` : ""}${failureCode ? `: ${failureCode}` : ""}`;
    rows.set(childRunId, { workerRef, childRunId, status: words, at: rows.get(childRunId)?.at ?? event.occurredAt });
  }
  return [...rows.values()];
}
