/**
 * The composition draft model (LLD-foundry-configurator-and-console 11.3, 11.4 and 12.3): Foundry's composition create request
 * `{definition}` being edited, changed only through wave 3's JSON Pointer functions, so keys the editor does not know pass
 * through untouched. Pure functions with no React and no requests; every change answers a new request (Immutable value). The
 * model holds no validation rules: whether a draft is valid is the validate route's answer alone. Where a change cannot be
 * made at all (a duplicate task id, a second task in a SINGLE draft) it is refused with the reason, and nothing changes.
 */
import { servesSupervisors, type FoundryAgentSummary, type FoundryCompositionRequest, type FoundryCompositionSource, type FoundryProfile } from "@unfurl/foundry-client";
import { edgesOf, getAt, pointer, removeAt, setAt, type DraftRequest } from "./draft.js";
import type { Draft } from "./draftStore.js";

/** A composition draft: the request being edited and the exact version it was derived from (null for a new one). */
export type CompositionDraft = Draft<FoundryCompositionRequest>;

/** A JSON object as the draft holds it. */
type JsonObject = Readonly<Record<string, unknown>>;

/** The patterns every Foundry that serves composition authoring runs (LLD 11.1): those of its slice 4. */
export const BASE_PATTERNS = ["GRAPH", "SINGLE", "ROUTER"] as const;

/** The patterns this editor edits: wave 4's and, from wave 5, `SUPERVISOR` (LLD 12.1). */
export const EDITABLE_PATTERNS = [...BASE_PATTERNS, "SUPERVISOR"] as const;

/** One pattern this editor edits. */
export type EditablePattern = typeof EDITABLE_PATTERNS[number];

/**
 * The patterns offered on this Foundry (LLD 12.1): wave 4's, and `SUPERVISOR` when the profile says the Foundry runs
 * supervisors ({@link servesSupervisors}). Without a readable profile, only wave 4's.
 */
export function offeredPatterns(profile: FoundryProfile | undefined): readonly EditablePattern[] {
  return profile !== undefined && servesSupervisors(profile) ? EDITABLE_PATTERNS : BASE_PATTERNS;
}

/** Guard: a pattern offered on this Foundry, from {@link offeredPatterns}. */
export function isOfferedPattern(pattern: string, offered: readonly EditablePattern[]): pattern is EditablePattern {
  return (offered as readonly string[]).includes(pattern);
}

/** An agent a task may run, as the editor offers it: its exact reference and the workers its agent tools name (LLD 12.4). */
export type TaskAgentChoice = { readonly ref: string; readonly workers: readonly string[] };

/** The prefix of an agent tool's reference, `agent:<id>@<version>` (Foundry LLD 6.1). */
const AGENT_TOOL_PREFIX = "agent:";

/** The agents Foundry lists as task agent choices, each with the workers of its `agent:` tool references, in list order. */
export function taskAgentChoices(agents: readonly FoundryAgentSummary[]): TaskAgentChoice[] {
  return agents.map(agent => ({ ref: `${agent.id}@${agent.version}`,
    workers: agent.toolRefs.filter(toolRef => toolRef.startsWith(AGENT_TOOL_PREFIX)).map(toolRef => toolRef.slice(AGENT_TOOL_PREFIX.length)) }));
}

/**
 * The agent a new composition's tasks start with (LLD 11.3 and 12.3): for a `SUPERVISOR`, the first listed agent with
 * workers, else the first listed agent (Foundry's `SUPERVISOR_WITHOUT_WORKERS` then stands on it); for any other pattern, the
 * first listed agent. Null when none is listed.
 */
export function defaultTaskAgent(pattern: EditablePattern, choices: readonly TaskAgentChoice[]): string | null {
  const supervisor = pattern === "SUPERVISOR" ? choices.find(choice => choice.workers.length > 0) : undefined;
  return (supervisor ?? choices[0])?.ref ?? null;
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
 * A new composition's request of a pattern (LLD 11.3 and 12.3). A `ROUTER` starts with a classifier and one branch joined by
 * an edge without a condition, and `routing: {}`: neither `maxBranches` nor `onNoRoute` is chosen for the author, so Foundry's
 * issues stand on those fields until the author chooses. A `SUPERVISOR` has one task, `supervise`, and no edges: its workers
 * are its agent's agent tools, which its task's scopes list ({@link setSupervisorAgent}).
 *
 * @param agentRef the agent each task starts with ({@link defaultTaskAgent}), or null when none is listed
 * @param choices  the listed agents, whose workers a supervisor's scopes take; unused by other patterns
 */
export function newCompositionRequest(pattern: EditablePattern, agentRef: string | null,
  choices: readonly TaskAgentChoice[] = []): FoundryCompositionRequest {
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
  if (pattern === "SUPERVISOR") {
    const supervisor = { definition: { ...common, tasks: [{ ...newTask("supervise", null), toolScope: [], permissionScope: [] }], edges: [] } };
    return agentRef === null ? supervisor : setSupervisorAgent(supervisor, agentRef, choices);
  }
  return { definition: { ...common, tasks: [newTask("main", agentRef)], edges: [] } };
}

/**
 * Chooses a supervisor's agent (LLD 12.3): the task's agent becomes `agentRef`, and both of its scopes are refilled, since a
 * composition task narrows its agent to them and Foundry refuses a supervisor whose scopes leave out a worker
 * (`SUPERVISOR_WORKER_OUT_OF_SCOPE`). The previous agent's agent tools are removed from each scope, the new agent's are
 * appended, and every other entry the author listed stays, in order. An agent not among `choices` (the agents could not be
 * listed) only changes the agent: its workers are unknown here, so the scopes are left for Foundry's issue to judge.
 */
export function setSupervisorAgent(request: FoundryCompositionRequest, agentRef: string,
  choices: readonly TaskAgentChoice[]): FoundryCompositionRequest {
  const at = (...segments: string[]) => pointer("definition", "tasks", 0, ...segments);
  const previous = workerToolsOf(String(getAt(request, at("target", "agentRef")) ?? ""), choices);
  const chosen = setAt(request, at("target", "agentRef"), agentRef);
  const next = workerToolsOf(agentRef, choices);
  if (next === null) return chosen;
  return [at("toolScope"), at("permissionScope")].reduce((draft, path) => {
    const kept = scopeAt(draft, path).filter(entry => !(previous ?? []).includes(entry) && !next.includes(entry));
    return setAt(draft, path, [...kept, ...next]);
  }, chosen);
}

/** The agent tools (`agent:<worker>`) of a listed agent, or null when `agentRef` is not among the choices. */
function workerToolsOf(agentRef: string, choices: readonly TaskAgentChoice[]): string[] | null {
  const choice = choices.find(candidate => candidate.ref === agentRef);
  return choice === undefined ? null : choice.workers.map(worker => AGENT_TOOL_PREFIX + worker);
}

/** A scope's entries as the draft holds them; anything not a list of strings reads as empty. */
function scopeAt(request: DraftRequest, path: string): string[] {
  const value = getAt(request, path);
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** Why a task cannot be added to a draft of this pattern, or null when it can (LLD 11.4 and 12.3). */
export function singleTaskReason(pattern: string): string | null {
  if (pattern === "SINGLE") return "A SINGLE composition has exactly its one task";
  if (pattern === "SUPERVISOR") return "A SUPERVISOR composition has exactly its one task; its workers are its agent's agent tools";
  return null;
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
 * (Foundry then asks for one on that edge). A `SINGLE` or `SUPERVISOR` draft has exactly its one task
 * ({@link singleTaskReason}), and a used id is refused.
 */
export function addTask(request: FoundryCompositionRequest, taskId: string, agentRef: string | null): FoundryCompositionRequest {
  if (!taskId.trim()) throw new Error("A task needs an id");
  if (taskIds(request).includes(taskId)) throw new Error(`Task ${taskId} already exists`);
  const pattern = patternOf(request);
  const single = singleTaskReason(pattern);
  if (single !== null) throw new Error(single);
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
