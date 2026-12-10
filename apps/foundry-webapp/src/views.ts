/**
 * View Builders (LLD-foundry-configurator-and-console, 9.3 and 9.4): Foundry's views turned into the generic nodes and edges
 * that `graph-layout` positions, and a run's statuses turned into the overlay `FlowPicture` draws. Pure functions: no React,
 * no requests, and nothing added that Foundry did not answer (the output gate and response node are the layout's own).
 */
import type {
  FoundryAgentView,
  FoundryBackEdgeView,
  FoundryCompositionView,
  FoundryItemStatus,
  FoundryLoopView
} from "@unfurl/foundry-client";
import type { FlowEdge, FlowNode } from "@unfurl/graph-layout";

/** The readable name of each stage of loop shape version 1; a stage this UI does not name keeps its id. */
const STAGE_LABELS: Readonly<Record<string, string>> = {
  "input-policy": "Input policy",
  "build-context": "Build context",
  reason: "Reason",
  "tool-policy": "Tool policy",
  "tool-execution": "Tool execution",
  sanitise: "Sanitise",
  "output-validation": "Output validation",
  budget: "Budget",
  release: "Release",
  "safe-failure": "Safe failure"
};

/** The readable name of a stage. */
export function stageLabel(stageId: string): string {
  return STAGE_LABELS[stageId] ?? stageId;
}

/** A back edge's limit as visible text, in the server's order, e.g. `maxToolIterations 3`. */
export function limitText(limit: FoundryBackEdgeView["limit"]): string {
  return Object.entries(limit).map(([key, value]) => `${key} ${String(value)}`).join(", ");
}

/** The loop's stages and back edges as flow nodes and edges, with each stage's summary as its detail. */
export function loopFlow(loop: FoundryLoopView): { readonly stages: FlowNode[]; readonly backEdges: FlowEdge[] } {
  return {
    stages: loop.stages.map(stage => ({ id: stage.id, label: stageLabel(stage.id), kind: "STAGE", detail: stage.summary })),
    backEdges: loop.backEdges.map(edge => ({ id: `back:${edge.id}`, from: edge.from, to: edge.to, kind: "BACK", label: `${edge.id}: ${limitText(edge.limit)}` }))
  };
}

/** Each unavailable stage with its reason, for the picture and the stage table. */
export function unavailableStages(loop: FoundryLoopView): ReadonlyMap<string, string> {
  return new Map(loop.stages.filter(stage => !stage.available).map(stage => [stage.id, stage.unavailableReason ?? "unavailable"]));
}

/** The stages the definition does not configure (drawn quieter, never hidden). */
export function unconfiguredStages(loop: FoundryLoopView): ReadonlySet<string> {
  return new Set(loop.stages.filter(stage => !stage.configured).map(stage => stage.id));
}

/**
 * The phase graph: one node per phase (its loop's back-edge count as detail), an edge from each dependency, and each
 * conditional edge with its condition. An unconditional edge is a plain flow edge.
 */
export function phaseGraphFlow(view: FoundryAgentView): { readonly nodes: FlowNode[]; readonly edges: FlowEdge[] } {
  const nodes: FlowNode[] = view.phases.map(phase => {
    const loop = view.loops[phase.id];
    return { id: phase.id, label: phase.id, kind: "PHASE", detail: loop ? `${loop.backEdges.length} back edges` : "no loop in the view" };
  });
  const edges: FlowEdge[] = view.phases.flatMap(phase => [
    ...phase.dependencies.map(dependency => ({ id: `dependency:${dependency}->${phase.id}`, from: dependency, to: phase.id, kind: "DEPENDENCY" as const })),
    ...phase.edges.map(edge => edge.when === null
      ? { id: `edge:${phase.id}->${edge.to}`, from: phase.id, to: edge.to, kind: "FLOW" as const }
      : { id: `edge:${phase.id}->${edge.to}`, from: phase.id, to: edge.to, kind: "CONDITIONAL" as const, label: edge.when })
  ]);
  return { nodes, edges };
}

/**
 * View Builder: a composition's tasks and edges for `graph-layout` (LLD 9.3 and 11.5). A conditional edge is labelled with its
 * condition; in a `ROUTER` view, the edge into the `onNoRoute` fallback is labelled "no branch matched (onNoRoute)" and the
 * fallback's detail says "fallback", from the view's `routing`.
 */
export function compositionFlow(view: FoundryCompositionView): { readonly nodes: FlowNode[]; readonly edges: FlowEdge[] } {
  const fallback = fallbackOf(view);
  return {
    nodes: view.tasks.map(task => ({ id: task.id, label: task.id, kind: "TASK",
      detail: task.id === fallback ? `${task.agentRef} (fallback)` : task.agentRef })),
    edges: view.edges.map(edge => ({
      id: `edge:${edge.from}->${edge.to}`, from: edge.from, to: edge.to, kind: "FLOW",
      ...(edge.to === fallback ? { label: FALLBACK_EDGE_LABEL } : edge.when === null ? {} : { label: edge.when })
    }))
  };
}

/** The label of the edge into a router's fallback. */
export const FALLBACK_EDGE_LABEL = "no branch matched (onNoRoute)";

/** A `ROUTER` view's fallback task: `routing.onNoRoute` when it names one of the view's tasks, otherwise null (`FAIL`, or not a router). */
export function fallbackOf(view: FoundryCompositionView): string | null {
  if (view.pattern !== "ROUTER") return null;
  const onNoRoute = view.routing?.onNoRoute;
  return typeof onNoRoute === "string" && view.tasks.some(task => task.id === onNoRoute) ? onNoRoute : null;
}

/** What became of one router branch in a run: it ran (chosen), was skipped (not chosen), was cancelled, or has no answer yet. */
export type BranchOutcome = "chosen" | "not chosen" | "cancelled" | "pending";

/** One branch of a router run: its task, its condition (null for the fallback), its status and its outcome. */
export type RouterBranch = {
  readonly taskId: string;
  readonly condition: string | null;
  readonly fallback: boolean;
  readonly status: FoundryItemStatus;
  readonly outcome: BranchOutcome;
};

/** The router's outcome in a run (LLD 11.6): the classifier and its status, each branch, and the decision as a sentence. */
export type RouterOutcome = {
  readonly classifier: { readonly taskId: string; readonly status: FoundryItemStatus };
  readonly branches: readonly RouterBranch[];
  readonly decision: string;
};

/** The run fields the router outcome reads: the tasks' statuses and the run's error code (the history's content-free summary). */
export type RouterRun = {
  readonly errorCode: string | null;
  readonly tasks: readonly { readonly taskId: string; readonly status: FoundryItemStatus }[];
};

/** The decision sentences of Foundry's routing refusals, by the run's error code (Foundry LLD 4.3). */
export const ROUTING_REFUSALS: Readonly<Record<string, string>> = {
  NO_ROUTE_MATCHED: "No branch matched, and onNoRoute is FAIL: the run failed",
  ROUTE_LIMIT_EXCEEDED: "More branches matched than maxBranches allows: the run failed"
};

/** A branch's outcome from its status: a branch that ran was chosen, a skipped one was not; nothing else is guessed. */
function branchOutcome(status: FoundryItemStatus): BranchOutcome {
  switch (status) {
    case "RUNNING": case "WAITING": case "COMPLETED": case "FAILED": return "chosen";
    case "SKIPPED": return "not chosen";
    case "CANCELLED": return "cancelled";
    case "PENDING": return "pending";
  }
}

/**
 * Projector: the router's outcome in a run (LLD 11.6), from the run's task statuses and the composition's view; null when the
 * view is not a `ROUTER` or has no single classifier. A task the run does not list is pending. The decision names Foundry's
 * routing refusal by the run's error code first, then the classifier's state, then the chosen branches.
 */
export function routerOutcome(view: FoundryCompositionView, run: RouterRun): RouterOutcome | null {
  if (view.pattern !== "ROUTER") return null;
  const reached = new Set(view.edges.map(edge => edge.to));
  const roots = view.tasks.filter(task => !reached.has(task.id));
  if (roots.length !== 1) return null;
  const classifierId = roots[0]!.id;
  const statusOf = (taskId: string): FoundryItemStatus => run.tasks.find(task => task.taskId === taskId)?.status ?? "PENDING";
  const fallback = fallbackOf(view);
  const branches: RouterBranch[] = view.tasks.filter(task => task.id !== classifierId).map(task => {
    const status = statusOf(task.id);
    return { taskId: task.id, condition: view.edges.find(edge => edge.to === task.id)?.when ?? null, fallback: task.id === fallback,
      status, outcome: branchOutcome(status) };
  });
  const classifierStatus = statusOf(classifierId);
  const chosen = branches.filter(branch => branch.outcome === "chosen");
  let decision: string;
  if (run.errorCode !== null && ROUTING_REFUSALS[run.errorCode] !== undefined) {
    decision = ROUTING_REFUSALS[run.errorCode]!;
  } else if (classifierStatus === "FAILED" || classifierStatus === "CANCELLED") {
    decision = `The classifier ${classifierStatus === "FAILED" ? "failed" : "was cancelled"}: no branch was chosen`;
  } else if (classifierStatus !== "COMPLETED") {
    decision = "The classifier has not finished: no branch is chosen yet";
  } else if (chosen.length === 1 && chosen[0]!.fallback) {
    decision = `No branch matched; the fallback ${chosen[0]!.taskId} ran`;
  } else if (chosen.length > 0) {
    decision = `Chosen: ${chosen.map(branch => branch.taskId).join(", ")}`;
  } else {
    decision = "The classifier finished; no branch has started yet";
  }
  return { classifier: { taskId: classifierId, status: classifierStatus }, branches, decision };
}

/** How a run item is drawn; a pending item has no overlay. */
export type OverlayStatus = "running" | "waiting" | "completed" | "failed" | "cancelled" | "skipped";

/** One item's overlay: its status and an optional visible note (an error code, or the tool a wait is for). */
export type OverlayMark = { readonly status: OverlayStatus; readonly note?: string };

/** The overlay status of a phase or task status; `PENDING` draws nothing. */
export function overlayStatus(status: FoundryItemStatus): OverlayStatus | undefined {
  switch (status) {
    case "RUNNING": return "running";
    case "WAITING": return "waiting";
    case "COMPLETED": return "completed";
    case "FAILED": return "failed";
    case "CANCELLED": return "cancelled";
    case "SKIPPED": return "skipped";
    case "PENDING": return undefined;
  }
}

/**
 * The run overlay for a graph: each item's status, with its error code or, for a tool wait, the tool and approval it waits
 * on. Items in `PENDING` are left undrawn.
 */
export function runOverlay(items: readonly { readonly id: string; readonly status: FoundryItemStatus; readonly errorCode: string | null;
  readonly toolWait?: { readonly toolName: string; readonly approvalId: string } | null }[]): ReadonlyMap<string, OverlayMark> {
  const overlay = new Map<string, OverlayMark>();
  for (const item of items) {
    const status = overlayStatus(item.status);
    if (!status) continue;
    const note = item.toolWait ? `waits for approval ${item.toolWait.approvalId} of ${item.toolWait.toolName}` : item.errorCode ?? undefined;
    overlay.set(item.id, note === undefined ? { status } : { status, note });
  }
  return overlay;
}

/**
 * Text helper: splits a line into at most `maxLines` lines of `maxChars`, at spaces where it can, ending with an ellipsis
 * when cut. SVG text does not wrap by itself; the full text stays visible in the tables beside each picture.
 */
export function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current === "" ? word : `${current} ${word}`;
    if (candidate.length <= maxChars) { current = candidate; continue; }
    if (current !== "") lines.push(current);
    current = word.length > maxChars ? `${word.slice(0, maxChars - 1)}…` : word;
  }
  if (current !== "") lines.push(current);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = kept[maxLines - 1]!;
  kept[maxLines - 1] = last.length >= maxChars ? `${last.slice(0, maxChars - 1)}…` : `${last}…`;
  return kept;
}
