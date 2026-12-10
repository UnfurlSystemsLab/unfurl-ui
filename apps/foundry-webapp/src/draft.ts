/**
 * The agent draft model (LLD-foundry-configurator-and-console 10.3 to 10.5): Foundry's create request being edited, changed
 * only by replacing values at RFC 6901 JSON Pointers, the same pointers Foundry's issues name. Pure functions with no React
 * and no requests; every change answers a new request (Immutable value), and keys the editor does not know pass through
 * untouched, so a definition edited here keeps every setting it had. The model holds no validation rules: whether a draft is
 * valid is the validate route's answer alone.
 */
import type { FoundryAgentRequest, FoundryAgentSource, FoundryDraftIssue, FoundryToolSpec } from "@unfurl/foundry-client";

/** A draft: the request being edited and the exact version it was derived from (null for a new agent). */
export type AgentDraft = { readonly sourceRef: string | null; readonly request: FoundryAgentRequest };

/** A JSON object as the draft holds it. */
type JsonObject = Readonly<Record<string, unknown>>;

/** Any create request with a definition (an agent's, or a composition's `{definition}`): what the shared helpers read. */
export type DraftRequest = { readonly definition: JsonObject };

/** The four back edges of loop shape version 1 (HLD 5.2), in the order the editor lists them. */
export const BACK_EDGE_IDS = ["tool-round", "correction", "turn", "budget-stop"] as const;

/** One back edge of shape version 1. */
export type BackEdgeId = typeof BACK_EDGE_IDS[number];

/** The budget ceilings `budget-stop` edits, in Foundry's order. */
export const BUDGET_FIELDS = ["defaultBudgetUsd", "maxBudgetUsd", "maxPromptTokens", "maxCompletionTokens", "maxTotalTokens"] as const;

/** Builder: the JSON Pointer of a path of keys and indexes, each segment escaped (`~` as `~0`, `/` as `~1`). */
export function pointer(...segments: readonly (string | number)[]): string {
  return segments.map(segment => `/${String(segment).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

/** Parser: a JSON Pointer's segments, unescaped; `""` is the whole document. */
export function parsePointer(path: string): string[] {
  if (path === "") return [];
  if (!path.startsWith("/")) throw new Error(`not a JSON Pointer: ${path}`);
  return path.slice(1).split("/").map(segment => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** The value at a pointer, or undefined when any step is missing. */
export function getAt(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const segment of parsePointer(path)) {
    if (Array.isArray(current)) current = current[Number(segment)];
    else if (current !== null && typeof current === "object") current = (current as JsonObject)[segment];
    else return undefined;
  }
  return current;
}

/**
 * A copy of `root` with `value` at `path`. Missing steps are created as objects; an array step takes an index (or its
 * length, to append). Everything off the path is shared, never changed.
 */
export function setAt<T>(root: T, path: string, value: unknown): T {
  return write(root, parsePointer(path), value, false) as T;
}

/** A copy of `root` without the value at `path` (an array element is removed, closing the gap); a missing path changes nothing. */
export function removeAt<T>(root: T, path: string): T {
  return write(root, parsePointer(path), undefined, true) as T;
}

/**
 * Recursive step of {@link setAt} and {@link removeAt}: copies only the containers on the path (structural sharing), and a
 * removal that finds nothing answers the original node, so `removeAt` of a missing path returns `root` itself.
 */
function write(node: unknown, segments: readonly string[], value: unknown, remove: boolean): unknown {
  if (segments.length === 0) return value;
  const [head, ...rest] = segments as [string, ...string[]];
  if (Array.isArray(node)) {
    const index = Number(head);
    if (!Number.isInteger(index) || index < 0 || index > node.length) throw new Error(`array index out of range: ${head}`);
    // A removal that reaches nothing answers the node itself, so a no-op removal leaves the whole draft identical.
    if (remove && index >= node.length) return node;
    if (remove && rest.length === 0) { const copy = [...node]; copy.splice(index, 1); return copy; }
    const child = write(node[index], rest, value, remove);
    if (remove && child === node[index]) return node;
    const copy = [...node];
    copy[index] = child;
    return copy;
  }
  const object: JsonObject = node !== null && typeof node === "object" ? node as JsonObject : {};
  if (remove && !(head in object)) return node;
  if (remove && rest.length === 0) {
    const { [head]: _removed, ...kept } = object;
    return kept;
  }
  const child = write(object[head], rest, value, remove);
  if (remove && child === object[head]) return node;
  return { ...object, [head]: child };
}

/** The draft's phases, as the definition lists them (an absent or malformed list is none). */
export function phasesOf(request: FoundryAgentRequest): readonly JsonObject[] {
  const phases = request.definition.phases;
  return Array.isArray(phases) ? phases.filter((phase): phase is JsonObject => phase !== null && typeof phase === "object") : [];
}

/** The draft's edges (`EdgeDefinition {from, to, when: {expression}}`), an agent's or a composition's. */
export function edgesOf(request: DraftRequest): readonly JsonObject[] {
  const edges = request.definition.edges;
  return Array.isArray(edges) ? edges.filter((edge): edge is JsonObject => edge !== null && typeof edge === "object") : [];
}

/** A string list at a pointer (absent or malformed is empty). */
export function stringsAt(request: DraftRequest, path: string): readonly string[] {
  const value = getAt(request, path);
  return Array.isArray(value) ? value.map(String) : [];
}

/** Text at a pointer for an input field: a string as is, a number as written, anything else empty. */
export function textAt(request: DraftRequest, path: string): string {
  const value = getAt(request, path);
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/**
 * A new agent's request (LLD 10.3): one phase `main` with the prompt `main` the draft brings (still to be written), the
 * given model as the default, and no tools. It sets no context policy: the author chooses it, and Foundry's issue stands on
 * that field until then.
 */
export function newAgentRequest(defaultModelRef: string | null): FoundryAgentRequest {
  return {
    definition: {
      id: "",
      version: "1.0.0",
      metadata: { promptTemplateRefs: ["main"] },
      phases: [{ id: "main", promptTemplateRef: "main", allowedToolRefs: [], dependencies: [], maxToolIterations: 1 }],
      edges: [],
      inputSchema: { type: "object" },
      defaultModelRef,
      toolRefs: [],
      skillRefs: []
    },
    prompts: { main: "" },
    tools: []
  };
}

/**
 * A draft derived from an agent's source (LLD 10.4): the same definition, prompts and tools, with the version cleared so a
 * save always makes a new version.
 */
export function draftFromSource(source: FoundryAgentSource): AgentDraft {
  return {
    sourceRef: source.agentRef,
    request: { definition: { ...source.definition, version: "" }, prompts: { ...source.prompts }, tools: source.tools.map(tool => ({ ...tool })) }
  };
}

/** The prompt references the definition declares (`metadata.promptTemplateRefs`), or null when it declares none. */
function declaredPrompts(request: FoundryAgentRequest): readonly string[] | null {
  const declared = getAt(request, "/definition/metadata/promptTemplateRefs");
  return Array.isArray(declared) ? declared.map(String) : null;
}

/**
 * Adds a phase with its own brought prompt (empty until written), declared beside the others when the definition declares
 * its prompts. A phase id already used is refused, since every reference to a phase is by id.
 */
export function addPhase(request: FoundryAgentRequest, phaseId: string): FoundryAgentRequest {
  if (!phaseId.trim()) throw new Error("A phase needs an id");
  if (phasesOf(request).some(phase => phase.id === phaseId)) throw new Error(`Phase ${phaseId} already exists`);
  const phases = phasesOf(request);
  let next = setAt(request, pointer("definition", "phases", phases.length),
    { id: phaseId, promptTemplateRef: phaseId, allowedToolRefs: [], dependencies: [], maxToolIterations: 1 });
  return bringPrompt(next, phaseId);
}

/**
 * Brings a prompt with the draft: an empty template the author writes, declared in `metadata.promptTemplateRefs` when the
 * definition declares its prompts. A prompt already brought is kept as it is.
 */
export function bringPrompt(request: FoundryAgentRequest, templateId: string): FoundryAgentRequest {
  let next = request.prompts[templateId] === undefined ? setAt(request, pointer("prompts", templateId), "") : request;
  const declared = declaredPrompts(next);
  if (declared !== null && !declared.includes(templateId)) {
    next = setAt(next, pointer("definition", "metadata", "promptTemplateRefs"), [...declared, templateId]);
  }
  return next;
}

/** Stops bringing a prompt: its text is removed (a reference to it then names a deployment prompt, or nothing). */
export function dropPrompt(request: FoundryAgentRequest, templateId: string): FoundryAgentRequest {
  return removeAt(request, pointer("prompts", templateId));
}

/**
 * Renames a phase and every reference to it: other phases' dependencies, and each edge's `from` and `to`. Nothing else
 * names a phase.
 */
export function renamePhase(request: FoundryAgentRequest, from: string, to: string): FoundryAgentRequest {
  if (from === to) return request;
  if (!to.trim()) throw new Error("A phase needs an id");
  if (phasesOf(request).some(phase => phase.id === to)) throw new Error(`Phase ${to} already exists`);
  const phases = phasesOf(request).map(phase => ({
    ...phase,
    ...(phase.id === from ? { id: to } : {}),
    ...(Array.isArray(phase.dependencies) ? { dependencies: phase.dependencies.map(dependency => dependency === from ? to : dependency) } : {})
  }));
  const edges = edgesOf(request).map(edge => ({ ...edge, from: edge.from === from ? to : edge.from, to: edge.to === from ? to : edge.to }));
  return setAt(setAt(request, "/definition/phases", phases), "/definition/edges", edges);
}

/** Removes a phase and every reference to it (dependencies on it, and edges from or to it). */
export function removePhase(request: FoundryAgentRequest, phaseId: string): FoundryAgentRequest {
  const phases = phasesOf(request).filter(phase => phase.id !== phaseId).map(phase => Array.isArray(phase.dependencies)
    ? { ...phase, dependencies: phase.dependencies.filter(dependency => dependency !== phaseId) } : phase);
  const edges = edgesOf(request).filter(edge => edge.from !== phaseId && edge.to !== phaseId);
  return setAt(setAt(request, "/definition/phases", phases), "/definition/edges", edges);
}

/** Adds (or removes) one value of a string list at a pointer, keeping the list's order. */
export function toggleListValue<R extends DraftRequest>(request: R, path: string, value: string, present: boolean): R {
  const values = stringsAt(request, path);
  if (present === values.includes(value)) return request;
  return setAt(request, path, present ? [...values, value] : values.filter(existing => existing !== value));
}

/**
 * Allows (or stops allowing) a tool in one phase, keeping the definition's declared `toolRefs` in step: a tool allowed
 * anywhere is declared, and one no phase allows any longer is no longer declared.
 */
export function allowTool(request: FoundryAgentRequest, phaseIndex: number, toolRef: string, allowed: boolean): FoundryAgentRequest {
  let next = toggleListValue(request, pointer("definition", "phases", phaseIndex, "allowedToolRefs"), toolRef, allowed);
  const stillUsed = phasesOf(next).some(phase => Array.isArray(phase.allowedToolRefs) && phase.allowedToolRefs.includes(toolRef));
  next = toggleListValue(next, "/definition/toolRefs", toolRef, stillUsed);
  return next;
}

/** Adds a tool the draft brings, with Foundry's defaults left to Foundry (method and timeout unset). */
export function addBroughtTool(request: FoundryAgentRequest, tool: FoundryToolSpec): FoundryAgentRequest {
  return setAt(request, pointer("tools", request.tools.length), tool);
}

/**
 * The pointer of the harness turn limit (LLD 10.4): the spelling the draft already uses (`mode_policies` or `modePolicies`,
 * `max_turns_default` or `maxTurnsDefault`, as Foundry reads both), else `metadata.mode_policies.harness.max_turns_default`.
 */
export function turnLimitPath(request: FoundryAgentRequest): string {
  const policies = getAt(request, "/definition/metadata/mode_policies") !== undefined ? "mode_policies"
    : getAt(request, "/definition/metadata/modePolicies") !== undefined ? "modePolicies" : "mode_policies";
  const harness = pointer("definition", "metadata", policies, "harness");
  return getAt(request, `${harness}/maxTurnsDefault`) !== undefined && getAt(request, `${harness}/max_turns_default`) === undefined
    ? `${harness}/maxTurnsDefault` : `${harness}/max_turns_default`;
}

/**
 * Reads an edited number field: blank is "not set" (undefined), a finite number is the number, anything else is kept as the
 * author's text, so Foundry's reader names it (`DEFINITION_MALFORMED` at that field) rather than the editor guessing.
 */
export function numberOrText(text: string): number | string | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : trimmed;
}

/** Sets a field from an editor's text with {@link numberOrText}: a blank field removes the setting. */
export function setNumberField<R extends DraftRequest>(request: R, path: string, text: string): R {
  const value = numberOrText(text);
  return value === undefined ? removeAt(request, path) : setAt(request, path, value);
}

/** Sets an optional text field: a blank field removes the setting, so Foundry sees it unset rather than blank. */
export function setTextField<R extends DraftRequest>(request: R, path: string, text: string): R {
  return text === "" ? removeAt(request, path) : setAt(request, path, text);
}

/**
 * Notification target (LLD 10.5): the field an issue lands on is the rendered field whose pointer is the longest prefix
 * of the issue's path, segment by segment. Null when no field claims it: the issue then belongs to the draft as a whole.
 */
export function issueTarget(path: string, targets: Iterable<string>): string | null {
  let best: string | null = null;
  let bestLength = -1;
  const issueSegments = safeSegments(path);
  if (issueSegments === null) return null;
  for (const target of targets) {
    const targetSegments = safeSegments(target);
    if (targetSegments === null || targetSegments.length > issueSegments.length || targetSegments.length <= bestLength) continue;
    if (targetSegments.every((segment, index) => issueSegments[index] === segment)) {
      best = target;
      bestLength = targetSegments.length;
    }
  }
  return best;
}

/** A pointer's segments, or null for a malformed one (never thrown from issue placement). */
function safeSegments(path: string): string[] | null {
  try {
    return parsePointer(path);
  } catch {
    return null;
  }
}

/** The issues grouped by the field each lands on; the key `""` holds those that belong to the draft as a whole. */
export function placeIssues(issues: readonly FoundryDraftIssue[], targets: Iterable<string>): ReadonlyMap<string, readonly FoundryDraftIssue[]> {
  const known = [...targets];
  const placed = new Map<string, FoundryDraftIssue[]>();
  for (const issue of issues) {
    const key = issueTarget(issue.path, known) ?? "";
    placed.set(key, [...(placed.get(key) ?? []), issue]);
  }
  return placed;
}

/** True when any issue's path lies under `prefix` (a phase or a panel holding an issue is marked in its list). */
export function hasIssueUnder(issues: readonly FoundryDraftIssue[], prefix: string): boolean {
  return issues.some(issue => issue.path === prefix || issue.path.startsWith(`${prefix}/`));
}
