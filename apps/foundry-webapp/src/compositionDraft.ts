/**
 * The composition draft model (LLD-foundry-configurator-and-console 11.3 and 11.4): Foundry's composition create request
 * `{definition}` being edited, changed only through wave 3's JSON Pointer functions, so keys the editor does not know pass
 * through untouched. Pure functions with no React and no requests; every change answers a new request (Immutable value). The
 * model holds no validation rules: whether a draft is valid is the validate route's answer alone. Where a change cannot be
 * made at all (a duplicate task id, a second task in a SINGLE draft) it is refused with the reason, and nothing changes.
 */
import type { FoundryCompositionRequest, FoundryCompositionSource } from "@unfurl/foundry-client";
import { edgesOf, getAt, pointer, removeAt, setAt, type DraftRequest } from "./draft.js";
import type { Draft } from "./draftStore.js";

/** A composition draft: the request being edited and the exact version it was derived from (null for a new one). */
export type CompositionDraft = Draft<FoundryCompositionRequest>;

/** A JSON object as the draft holds it. */
type JsonObject = Readonly<Record<string, unknown>>;

/** The patterns a new composition may have in wave 4 (LLD 11.1): those Foundry runs from its slice 4. */
export const OFFERED_PATTERNS = ["GRAPH", "SINGLE", "ROUTER"] as const;

/** One offered pattern. */
export type OfferedPattern = typeof OFFERED_PATTERNS[number];

/** Guard: a pattern this wave edits. */
export function isOfferedPattern(pattern: string): pattern is OfferedPattern {
  return (OFFERED_PATTERNS as readonly string[]).includes(pattern);
}

/** The draft's pattern (`GRAPH` when absent, as Foundry reads it). */
export function patternOf(request: DraftRequest): string {
  const pattern = request.definition.pattern;
  return typeof pattern === "string" && pattern !== "" ? pattern : "GRAPH";
}

/** The draft's tasks, as the definition lists them (an absent or malformed list is none). */
export function tasksOf(request: DraftRequest): readonly JsonObject[] {
  const tasks = request.definition.tasks;
  return Array.isArray(tasks) ? tasks.filter((task): task is JsonObject => task !== null && typeof task === "object") : [];
}

/** The ids of the draft's tasks, in definition order. */
export function taskIds(request: DraftRequest): string[] {
  return tasksOf(request).map(task => String(task.id ?? ""));
}

/** A new task running `agentRef` on the request's message: what the author then changes (LLD 11.3). */
function newTask(id: string, agentRef: string | null): JsonObject {
  return {
    id,
    target: { type: "agent", agentRef: agentRef ?? "" },
    objectiveTemplate: "Handle the request.",
    contextProjection: { userMessage: "input.userMessage" }
  };
}

/**
 * A new composition's request of a pattern (LLD 11.3). A `ROUTER` starts with a classifier and one branch joined by an edge
 * without a condition, and `routing: {}`: neither `maxBranches` nor `onNoRoute` is chosen for the author, so Foundry's issues
 * stand on those fields until the author chooses.
 *
 * @param agentRef the agent each task starts with (the first listed), or null when none is listed
 */
export function newCompositionRequest(pattern: OfferedPattern, agentRef: string | null): FoundryCompositionRequest {
  const common = {
    id: "",
    version: "1.0.0",
    pattern,
    maxParallelism: 1,
    aggregationPolicy: "DECLARATION_ORDER",
    inputSchema: { type: "object" },
    outputSchema: {}
  };
  if (pattern === "ROUTER") {
    return { definition: { ...common, tasks: [newTask("classify", agentRef), newTask("branch-1", agentRef)],
      edges: [{ from: "classify", to: "branch-1", when: null }], routing: {} } };
  }
  return { definition: { ...common, tasks: [newTask("main", agentRef)], edges: [] } };
}

/** A draft derived from a composition's source (LLD 11.4): the same definition with the version cleared, so a save makes a new version. */
export function draftFromCompositionSource(source: FoundryCompositionSource): CompositionDraft {
  return { sourceRef: source.compositionRef, request: { definition: { ...source.definition, version: "" } } };
}

/** The `ROUTER` classifier: the one task without an incoming edge, or null when there is not exactly one. */
export function classifierOf(request: DraftRequest): string | null {
  const targets = new Set(edgesOf(request).map(edge => String(edge.to)));
  const roots = taskIds(request).filter(id => !targets.has(id));
  return roots.length === 1 ? roots[0]! : null;
}

/** The router's `onNoRoute` as the draft holds it: `""` when not chosen. */
export function onNoRouteOf(request: DraftRequest): string {
  const value = getAt(request, "/definition/routing/onNoRoute");
  return typeof value === "string" ? value : "";
}

/** The index of the edge into a task (a router branch has exactly one), or -1. */
export function edgeIndexInto(request: DraftRequest, taskId: string): number {
  return edgesOf(request).findIndex(edge => edge.to === taskId);
}

/**
 * Text helper: `text` with every whole `tasks.<from>.output` reference (Foundry LLD 4.3's grammar) renamed to `<to>`. A
 * reference to another task whose id merely starts the same way is left alone.
 */
export function renameReferences(text: string, from: string, to: string): string {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`(?<![\\w.-])tasks\\.${escaped}\\.output(?![\\w-])`, "g"), `tasks.${to}.output`);
}

/** Copy helper: every string value inside a JSON value with its references renamed. */
function renameIn(value: unknown, from: string, to: string): unknown {
  if (typeof value === "string") return renameReferences(value, from, to);
  if (Array.isArray(value)) return value.map(item => renameIn(item, from, to));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renameIn(item, from, to)]));
  }
  return value;
}

/**
 * Adds a task running `agentRef`. In a `ROUTER` it is a new branch, joined from the classifier by an edge without a condition
 * (Foundry then asks for one on that edge). A `SINGLE` draft has exactly its one task, and a used id is refused.
 */
export function addTask(request: FoundryCompositionRequest, taskId: string, agentRef: string | null): FoundryCompositionRequest {
  if (!taskId.trim()) throw new Error("A task needs an id");
  if (taskIds(request).includes(taskId)) throw new Error(`Task ${taskId} already exists`);
  const pattern = patternOf(request);
  if (pattern === "SINGLE") throw new Error("A SINGLE composition has exactly its one task");
  let next = setAt(request, pointer("definition", "tasks", tasksOf(request).length), newTask(taskId, agentRef));
  if (pattern === "ROUTER") {
    const classifier = classifierOf(request);
    if (classifier !== null) next = setAt(next, pointer("definition", "edges", edgesOf(next).length), { from: classifier, to: taskId, when: null });
  }
  return next;
}

/**
 * Renames a task and every reference to it (LLD 11.3): edges' `from` and `to`, `routing.onNoRoute`, and the
 * `tasks.<id>.output` references in every task's projection and every edge's condition.
 */
export function renameTask(request: FoundryCompositionRequest, from: string, to: string): FoundryCompositionRequest {
  if (from === to) return request;
  if (!to.trim()) throw new Error("A task needs an id");
  if (taskIds(request).includes(to)) throw new Error(`Task ${to} already exists`);
  const tasks = tasksOf(request).map(task => ({
    ...task,
    ...(task.id === from ? { id: to } : {}),
    ...(task.contextProjection !== undefined ? { contextProjection: renameIn(task.contextProjection, from, to) } : {})
  }));
  const edges = edgesOf(request).map(edge => ({
    ...edge,
    from: edge.from === from ? to : edge.from,
    to: edge.to === from ? to : edge.to,
    ...(edge.when !== null && typeof edge.when === "object" ? { when: renameIn(edge.when, from, to) } : {})
  }));
  let next = setAt(setAt(request, "/definition/tasks", tasks), "/definition/edges", edges);
  if (onNoRouteOf(next) === from) next = setAt(next, "/definition/routing/onNoRoute", to);
  return next;
}

/**
 * Removes a task, its edges, and an `onNoRoute` that named it. References to it in projections and conditions stay, so
 * Foundry names each one rather than the editor deciding what they should have said.
 */
export function removeTask(request: FoundryCompositionRequest, taskId: string): FoundryCompositionRequest {
  const tasks = tasksOf(request).filter(task => task.id !== taskId);
  const edges = edgesOf(request).filter(edge => edge.from !== taskId && edge.to !== taskId);
  let next = setAt(setAt(request, "/definition/tasks", tasks), "/definition/edges", edges);
  if (onNoRouteOf(next) === taskId) next = removeAt(next, "/definition/routing/onNoRoute");
  return next;
}

/**
 * Makes `taskId` the router's classifier (LLD 11.4): every other task becomes a branch reached from it, keeping the condition
 * its own edge had (the former classifier's edge has none). An `onNoRoute` naming the new classifier is cleared.
 */
export function setClassifier(request: FoundryCompositionRequest, taskId: string): FoundryCompositionRequest {
  if (!taskIds(request).includes(taskId)) throw new Error(`No task ${taskId}`);
  const existing = edgesOf(request);
  const edges = taskIds(request).filter(id => id !== taskId).map(id => {
    const into = existing.find(edge => edge.to === id);
    return { ...(into ?? {}), from: taskId, to: id, when: into?.when ?? null };
  });
  let next = setAt(request, "/definition/edges", edges);
  if (onNoRouteOf(next) === taskId) next = removeAt(next, "/definition/routing/onNoRoute");
  return next;
}

/**
 * Chooses the router's `onNoRoute` (LLD 11.4): `""` (not chosen), `FAIL`, or a branch, which becomes the fallback and whose
 * edge loses its condition. A former fallback's edge gets back an empty condition for the author to write.
 */
export function setOnNoRoute(request: FoundryCompositionRequest, value: string): FoundryCompositionRequest {
  const previous = onNoRouteOf(request);
  let next = value === "" ? removeAt(request, "/definition/routing/onNoRoute") : setAt(request, "/definition/routing/onNoRoute", value);
  if (previous !== "" && previous !== "FAIL" && previous !== value) {
    const index = edgeIndexInto(next, previous);
    if (index >= 0) next = setAt(next, pointer("definition", "edges", index, "when"), { expression: "" });
  }
  if (value !== "" && value !== "FAIL") {
    const index = edgeIndexInto(next, value);
    if (index >= 0) next = setAt(next, pointer("definition", "edges", index, "when"), null);
  }
  return next;
}

/** The condition of edge `index` as text (`""` for none). */
export function conditionAt(request: DraftRequest, index: number): string {
  const expression = getAt(request, pointer("definition", "edges", index, "when", "expression"));
  return typeof expression === "string" ? expression : "";
}

/**
 * Sets the condition of edge `index`. A router branch keeps a condition even when blank, so Foundry asks for it there; a
 * blank condition of a `GRAPH` edge removes it (the edge then always applies).
 */
export function setConditionAt(request: FoundryCompositionRequest, index: number, text: string): FoundryCompositionRequest {
  const path = pointer("definition", "edges", index, "when");
  if (text === "" && patternOf(request) !== "ROUTER") return setAt(request, path, null);
  return setAt(request, path, { expression: text });
}

/** Parses a comma-separated list field into its non-blank items. */
export function listFromText(text: string): string[] {
  return text.split(",").map(item => item.trim()).filter(Boolean);
}
