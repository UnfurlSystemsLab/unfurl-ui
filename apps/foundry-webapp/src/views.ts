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

/** The composition canvas: one node per task (its agent as detail) and each edge with its condition. */
export function compositionFlow(view: FoundryCompositionView): { readonly nodes: FlowNode[]; readonly edges: FlowEdge[] } {
  return {
    nodes: view.tasks.map(task => ({ id: task.id, label: task.id, kind: "TASK", detail: task.agentRef })),
    edges: view.edges.map(edge => ({
      id: `edge:${edge.from}->${edge.to}`, from: edge.from, to: edge.to, kind: "FLOW",
      ...(edge.when === null ? {} : { label: edge.when })
    }))
  };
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
