/**
 * The typed Foundry client (LLD-foundry-configurator-and-console, 9.2): an Adapter from Foundry's management HTTP routes to
 * typed calls, built on the shared `@unfurl/http-transport`. It imports no React. The types mirror Foundry's own view records
 * (`ManagementViews`, `ConfiguratorViews`, `CheckpointHistoryProjector`). Wave 1 carries the read-only calls; wave 3 adds
 * agent editing (LLD 10.2): an agent's editable source, the dry-run validate route, create, start, and the model and tool
 * choices. Wave 4 adds composition editing (LLD 11.2): discovery, a composition's editable source, validate, create and start.
 * Wave 5 adds no call (LLD 12.2): the supervisor fields of the run view and histories, and `servesSupervisors`.
 */
import { HttpApiError, createHttpTransport, queryString, type AccessTokenProvider, type FetchLike, type HttpMethod } from "@unfurl/http-transport";

/** The fetch a caller may pass to {@link createFoundryClient} (a test double, or a platform fetch), as the transport defines it. */
export type { FetchLike, FetchResponseLike } from "@unfurl/http-transport";

/** Foundry serializes instants as epoch seconds (a number, possibly fractional); an ISO string is read too. */
export type FoundryInstant = number | string;

/** Status of an agent or composition run (Foundry `AgentRunStatus`, `CompositionRunStatus`). */
export type FoundryRunStatus = "PENDING" | "RUNNING" | "WAITING" | "COMPLETED" | "FAILED" | "CANCELLED";

/** Status of an agent phase or a composition task; tasks add `SKIPPED`. */
export type FoundryItemStatus = FoundryRunStatus | "SKIPPED";

/** Safe identity of the assembled deployment (`ProfileView`); `routes` are in route-catalog form, e.g. `GET /management/agents/*`. */
export type FoundryProfile = {
  readonly id: string;
  readonly version: string;
  readonly engine: string;
  readonly servedCapabilities: readonly string[];
  readonly bindings: readonly { readonly kind: string; readonly name: string; readonly adapter: string }[];
  readonly authentication: string;
  readonly routes: readonly string[];
};

/** One discoverable agent version (`AgentDefinitionView`). */
export type FoundryAgentSummary = {
  readonly id: string;
  readonly version: string;
  readonly definitionDigest: string;
  readonly defaultAgent: boolean;
  readonly phases: readonly string[];
  readonly executionModes: readonly string[];
  readonly toolRefs: readonly string[];
  readonly source: string;
};

/** An outgoing phase edge; `when` is the condition's expression, or null when unconditional. */
export type FoundryConditionalEdge = { readonly to: string; readonly when: string | null };

/** One phase node of an agent view. */
export type FoundryPhaseNode = { readonly id: string; readonly dependencies: readonly string[]; readonly edges: readonly FoundryConditionalEdge[] };

/** One loop stage; `unavailableReason` is set exactly when `available` is false. */
export type FoundryStageView = {
  readonly id: string;
  readonly configured: boolean;
  readonly available: boolean;
  readonly unavailableReason: string | null;
  readonly summary: string;
};

/** One bounded back edge of a loop, with its limit settings in the server's order. */
export type FoundryBackEdgeView = {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly limit: Readonly<Record<string, unknown>>;
};

/** The fixed loop of one phase. The UI draws only the shape versions it knows. */
export type FoundryLoopView = {
  readonly loopShapeVersion: number;
  readonly stages: readonly FoundryStageView[];
  readonly backEdges: readonly FoundryBackEdgeView[];
};

/** One agent version as the Configurator draws it (`ConfiguratorViews.AgentView`). */
export type FoundryAgentView = {
  readonly agentRef: string;
  readonly digest: string;
  readonly source: string;
  readonly phases: readonly FoundryPhaseNode[];
  readonly loops: Readonly<Record<string, FoundryLoopView>>;
};

/** One composition version as the canvas draws it (`ConfiguratorViews.CompositionView`). */
export type FoundryCompositionView = {
  readonly ref: string;
  readonly digest: string;
  readonly source: string;
  readonly pattern: string;
  readonly tasks: readonly { readonly id: string; readonly agentRef: string }[];
  readonly edges: readonly { readonly from: string; readonly to: string; readonly kind: string; readonly when: string | null }[];
  readonly routing: Readonly<Record<string, unknown>> | null;
  readonly handoff: Readonly<Record<string, unknown>> | null;
  readonly workers: readonly { readonly supervisorTaskId: string; readonly agentRef: string }[];
};

/**
 * A phase's tool wait identity; the arguments stay protected (Foundry `ToolWaitView`). An `APPROVAL` wait has its `approvalId`;
 * a `WORKER` wait (from Foundry slice 5, LLD 12.2) is a supervisor waiting on its worker's run `childRunId`, the agent tool
 * `toolName` having started it. Before slice 5 `waitKind` is absent, and the wait is an approval.
 */
export type FoundryToolWait = {
  readonly toolCallId: string;
  readonly approvalId: string | null;
  readonly toolName: string;
  readonly waitKind?: "APPROVAL" | "WORKER" | string;
  readonly childRunId?: string | null;
};

/** True for a supervisor's wait on its worker run (LLD 12.1). */
export function isWorkerWait(wait: FoundryToolWait): wait is FoundryToolWait & { readonly waitKind: "WORKER"; readonly childRunId: string } {
  return wait.waitKind === "WORKER" && typeof wait.childRunId === "string" && wait.childRunId !== "";
}

/** One phase of an agent run. */
export type FoundryPhaseRun = {
  readonly phaseId: string;
  readonly status: FoundryItemStatus;
  readonly errorCode: string | null;
  readonly startedAt: FoundryInstant | null;
  readonly completedAt: FoundryInstant | null;
  readonly toolWait: FoundryToolWait | null;
};

/** Token and cost accounting of a run. */
export type FoundryRunCost = { readonly promptTokens: number; readonly completionTokens: number; readonly estimatedCostUsd: number | null };

/** An agent run (`AgentRunView`). `output` is the completed output of a COMPLETED run only. */
export type FoundryAgentRun = {
  readonly tenantId: string;
  readonly runId: string;
  readonly agentId: string;
  readonly agentVersion: string;
  readonly status: FoundryRunStatus;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: FoundryInstant;
  readonly updatedAt: FoundryInstant;
  readonly phases: readonly FoundryPhaseRun[];
  readonly cost: FoundryRunCost;
  readonly output: Readonly<Record<string, unknown>> | null;
};

/** The content-free agent run summary of a history (never the output). */
export type FoundryAgentRunSummary = Omit<FoundryAgentRun, "tenantId" | "agentId" | "agentVersion" | "output"> & { readonly agentRef: string };

/**
 * One composition task of a run summary. From Foundry slice 5 (LLD 12.2) a dispatched task names its latest activation and
 * the agent run it started; a task never dispatched has neither.
 */
export type FoundryTaskRun = {
  readonly taskId: string;
  readonly status: FoundryItemStatus;
  readonly attempts: number;
  readonly startedAt: FoundryInstant | null;
  readonly completedAt: FoundryInstant | null;
  readonly childRunId?: string;
  readonly activationId?: string;
};

/** The content-free composition run summary of a history (no input or output). */
export type FoundryCompositionRunSummary = {
  readonly runId: string;
  readonly compositionRef: string;
  readonly definitionDigest: string;
  readonly status: FoundryRunStatus;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: FoundryInstant;
  readonly updatedAt: FoundryInstant;
  readonly tasks: readonly FoundryTaskRun[];
};

/** A checkpoint of the run's history: its status and its phases' or tasks' statuses. */
export type FoundryCheckpointEntry = {
  readonly type: "CHECKPOINT";
  readonly sequence: number;
  readonly at: FoundryInstant;
  readonly status: FoundryRunStatus;
  readonly items: readonly { readonly id: string; readonly status: FoundryItemStatus; readonly errorCode: string | null }[];
  readonly pendingWait: { readonly kind: string; readonly referenceId: string } | null;
};

/** The worker an agent tool's call started (Foundry slice 5, LLD 12.2): the worker agent, its run and the activation. */
export type FoundryDelegation = { readonly workerRef: string; readonly childRunId: string; readonly activationId: string };

/**
 * An external call of the run (model, tool or child agent), with its latest journal status; never its request or result. An
 * agent tool's `TOOL` call whose worker started carries `delegation`.
 */
export type FoundryCallEntry = {
  readonly type: "CALL";
  readonly callId: string;
  readonly kind: string;
  readonly bindingRef: string;
  readonly status: string;
  readonly failureCode: string | null;
  readonly at: FoundryInstant;
  readonly updatedAt: FoundryInstant;
  readonly delegation?: FoundryDelegation;
};

/** One timeline entry, ordered by time. */
export type FoundryTimelineEntry = FoundryCheckpointEntry | FoundryCallEntry;

/**
 * A run's history. `source: CHECKPOINT` (no run-event store in the assembly) carries no `completeness`: per-event detail is
 * not kept, and the run is drawn from its checkpoints.
 */
export type FoundryHistory<Run> = {
  readonly source: "CHECKPOINT" | "EVENTS";
  readonly completeness: string | null;
  readonly details: readonly unknown[];
  readonly run: Run;
  readonly counters: {
    readonly checkpoints: number;
    readonly calls: Readonly<Record<string, number>>;
    readonly callOutcomes: Readonly<Record<string, number>>;
  };
  readonly timeline: readonly FoundryTimelineEntry[];
  readonly nextCursor: string | null;
};

/** One page request of a history: `limit` from 1 to 500, and the previous page's `nextCursor`. */
export type FoundryHistoryPage = { readonly limit: number; readonly after?: string };

/** One HTTP tool an agent brings, as the create request and an agent's source carry it (`AgentCreation.ToolSpec`). */
export type FoundryToolSpec = {
  readonly name: string;
  readonly endpoint: string;
  readonly method?: string | null;
  readonly timeoutSeconds?: number | null;
  readonly protectedService?: string | null;
};

/**
 * Foundry's create request: the agent definition as JSON (kept as the author's map, so fields an editor has no panel for
 * survive), the Markdown prompts it brings by template id, and the HTTP tools it brings.
 */
export type FoundryAgentRequest = {
  readonly definition: Readonly<Record<string, unknown>>;
  readonly prompts: Readonly<Record<string, string>>;
  readonly tools: readonly FoundryToolSpec[];
};

/** One problem with a draft (`DraftIssue`): a stable code, the RFC 6901 JSON Pointer of the element in the request, and why. */
export type FoundryDraftIssue = { readonly code: string; readonly path: string; readonly message: string };

/** The dry-run answer (`AgentValidationView`): `view` (with `source: "draft"`) is present exactly when the draft is valid. */
export type FoundryAgentValidation = {
  readonly valid: boolean;
  readonly issues: readonly FoundryDraftIssue[];
  readonly view: FoundryAgentView | null;
};

/** An agent version's editable source (`AgentSourceView`), in the create request's shape. */
export type FoundryAgentSource = FoundryAgentRequest & { readonly agentRef: string; readonly source: string; readonly digest: string };

/** The answer of a create (`CreatedAgentView`): `created` is false when an identical agent already existed. */
export type FoundryCreatedAgent = {
  readonly agentRef: string;
  readonly tenantId: string;
  readonly digest: string;
  readonly source: string;
  readonly created: boolean;
};

/** One model provider of the deployment (`ProviderStatus`); its `name` is what a definition's `modelRef` names. */
export type FoundryProviderStatus = {
  readonly name: string;
  readonly binding: string;
  readonly capabilities: Readonly<Record<string, unknown>> | null;
  readonly credentials: Readonly<Record<string, unknown>>;
};

/** The deployment's tools as the caller's tenant sees them (`ToolRegistryStatus`); a binding's `name` is a tool reference. */
export type FoundryToolRegistryStatus = {
  readonly source: string;
  readonly tenantId: string | null;
  readonly toolCount: number;
  readonly bindings: readonly { readonly name: string; readonly binding: string; readonly bindingType: string; readonly reference: string }[];
};

/** One discoverable composition version (`CompositionSummary`): deployment or created, with its pattern. */
export type FoundryCompositionSummary = { readonly ref: string; readonly digest: string; readonly source: string; readonly pattern: string };

/** Foundry's composition create request: the definition as JSON, kept as the author's map so fields without a panel survive. */
export type FoundryCompositionRequest = { readonly definition: Readonly<Record<string, unknown>> };

/** The composition dry run's answer (`CompositionValidationView`): `view` (`source: "draft"`) is present exactly when valid. */
export type FoundryCompositionValidation = {
  readonly valid: boolean;
  readonly issues: readonly FoundryDraftIssue[];
  readonly view: FoundryCompositionView | null;
};

/** A composition version's editable source (`CompositionSourceView`), in the create request's shape. */
export type FoundryCompositionSource = FoundryCompositionRequest & { readonly compositionRef: string; readonly source: string; readonly digest: string };

/** The answer of a composition create (`CompositionCreated`): `created` is false when an identical one already existed. */
export type FoundryCreatedComposition = {
  readonly compositionRef: string;
  readonly tenantId: string;
  readonly digest: string;
  readonly source: string;
  readonly pattern: string;
  readonly created: boolean;
};

/**
 * The fields of a started composition run's checkpoint the webapp reads. The checkpoint also carries the run's input and
 * output; the Console reads the run from the history route instead, which never does.
 */
export type FoundryCompositionRunStart = {
  readonly runId: string;
  readonly status: FoundryRunStatus;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
};

/** The largest history page Foundry serves (`MAX_HISTORY_PAGE`). */
export const MAX_HISTORY_PAGE = 500;

/**
 * One Foundry operation the client calls: method, OpenAPI path template and the permission Foundry enforces on it
 * (`x-dcp-permission`). A test checks every entry against a recorded copy of Foundry's served `/openapi.json`.
 */
export type FoundryOperation = { readonly method: HttpMethod; readonly path: string; readonly permission: string };

/** The route table of every call the client makes (LLD 9.2). */
export const FOUNDRY_OPERATIONS = {
  profile: { method: "GET", path: "/management/profile", permission: "foundry.profile.read" },
  listAgents: { method: "GET", path: "/management/agents", permission: "foundry.agent.discover" },
  agentView: { method: "GET", path: "/management/agents/{agentRef}/view", permission: "foundry.agent.discover" },
  compositionView: { method: "GET", path: "/management/compositions/{compositionRef}/view", permission: "foundry.composition.discover" },
  agentRun: { method: "GET", path: "/management/agents/runs/{runId}", permission: "foundry.agent.read" },
  agentHistory: { method: "GET", path: "/management/agents/runs/{runId}/events", permission: "foundry.agent.read" },
  compositionHistory: { method: "GET", path: "/management/compositions/runs/{runId}/events", permission: "foundry.composition.read" },
  agentSource: { method: "GET", path: "/management/agents/{agentRef}/definition", permission: "foundry.agent.create" },
  validateAgent: { method: "POST", path: "/management/agents/validate", permission: "foundry.agent.create" },
  createAgent: { method: "POST", path: "/management/agents", permission: "foundry.agent.create" },
  startAgent: { method: "POST", path: "/management/agents/start", permission: "foundry.agent.start" },
  providers: { method: "GET", path: "/management/providers", permission: "foundry.provider.read" },
  tools: { method: "GET", path: "/management/tools", permission: "foundry.tool.read" },
  listCompositions: { method: "GET", path: "/management/compositions", permission: "foundry.composition.discover" },
  compositionSource: { method: "GET", path: "/management/compositions/{compositionRef}/definition", permission: "foundry.composition.create" },
  validateComposition: { method: "POST", path: "/management/compositions/validate", permission: "foundry.composition.create" },
  createComposition: { method: "POST", path: "/management/compositions", permission: "foundry.composition.create" },
  startComposition: { method: "POST", path: "/compositions/start", permission: "foundry.composition.start" }
} as const satisfies Readonly<Record<string, FoundryOperation>>;

/** The name of one of the client's operations. */
export type FoundryOperationName = keyof typeof FOUNDRY_OPERATIONS;

/**
 * A Foundry refusal or failure: the HTTP status, Foundry's envelope `{error, code, issues?}`, and the permission the refused
 * route needs. Foundry's 403 says only "operation is not permitted"; the client knows the route, so the screen can name it.
 */
export class FoundryApiError extends HttpApiError {
  /** Foundry's machine code (`FORBIDDEN`, `NOT_FOUND`, `TENANT_REQUIRED`, ...), when its envelope carried one. */
  readonly code: string | undefined;
  /** Foundry's own words for the refusal, when its envelope carried them. */
  readonly reason: string | undefined;
  /** Every problem of a refused agent or composition request, each at its JSON Pointer (LLD 10.2, 11.2); empty when none. */
  readonly issues: readonly FoundryDraftIssue[];

  /**
   * @param message    the request line and status
   * @param status     the HTTP status
   * @param body       Foundry's parsed envelope, or undefined
   * @param operation  the client operation that was refused
   * @param permission the permission that operation needs
   */
  constructor(message: string, status: number, body: unknown, readonly operation: FoundryOperationName, readonly permission: string) {
    super(message, status, body);
    this.name = "FoundryApiError";
    const envelope = body !== null && typeof body === "object" ? body as { readonly error?: unknown; readonly code?: unknown; readonly issues?: unknown } : {};
    this.code = typeof envelope.code === "string" ? envelope.code : undefined;
    this.reason = typeof envelope.error === "string" ? envelope.error : undefined;
    this.issues = Array.isArray(envelope.issues) ? envelope.issues.filter(isDraftIssue) : [];
  }

  /** True for a refusal of who the caller is or what it may do (401, 403). */
  get denied(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

/** The words to show for a failed Foundry call: Foundry's reason, and for a denial the permission the route needs. */
export function foundryErrorMessage(error: unknown): string {
  if (error instanceof FoundryApiError) {
    const reason = error.reason ? `: ${error.reason}` : "";
    if (error.status === 403) return `Not permitted: this needs the ${error.permission} permission${reason}`;
    if (error.status === 401) return `Not authenticated: Foundry refused the request (${error.code ?? "UNAUTHENTICATED"})${reason}. It needs the ${error.permission} permission.`;
    return `${error.message}${error.code ? ` (${error.code})` : ""}${reason}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Configuration of {@link createFoundryClient}. */
export type FoundryClientOptions = {
  /** Foundry's base URL (the host's `componentBaseUrl`, or the standalone `componentBaseUrl`). */
  readonly baseUrl: string;
  /** The fetch implementation; `globalThis.fetch` when absent. */
  readonly fetch?: FetchLike;
  /** Present exactly when identity is in the contract: every request then carries a fresh bearer token. */
  readonly getAccessToken?: AccessTokenProvider;
  /** The caller's tenant: sent as `X-Unfurl-Tenant` when identity is absent. */
  readonly tenantId: string;
  /** The caller's user: sent as `X-Unfurl-User` when identity is absent. */
  readonly userId: string;
  /** Request timeout in ms (default {@link DEFAULT_FOUNDRY_REQUEST_TIMEOUT_MS}; 0 disables it). */
  readonly requestTimeoutMs?: number;
};

/** The default request timeout. */
export const DEFAULT_FOUNDRY_REQUEST_TIMEOUT_MS = 60_000;

/** Guard: one well-formed issue of a refusal's envelope. */
function isDraftIssue(value: unknown): value is FoundryDraftIssue {
  if (value === null || typeof value !== "object") return false;
  const issue = value as Record<string, unknown>;
  return typeof issue.code === "string" && typeof issue.path === "string" && typeof issue.message === "string";
}

/** The client's calls: wave 1's reads, wave 3's agent editing and wave 4's composition editing. */
export type FoundryClient = {
  /** True when identity is in the contract (the client sends bearer tokens), false on a trusted network. */
  readonly identity: boolean;
  readonly profile: () => Promise<FoundryProfile>;
  readonly listAgents: () => Promise<readonly FoundryAgentSummary[]>;
  readonly agentView: (agentRef: string) => Promise<FoundryAgentView>;
  readonly compositionView: (compositionRef: string) => Promise<FoundryCompositionView>;
  readonly agentRun: (runId: string) => Promise<FoundryAgentRun>;
  readonly agentHistory: (runId: string, page: FoundryHistoryPage) => Promise<FoundryHistory<FoundryAgentRunSummary>>;
  readonly compositionHistory: (runId: string, page: FoundryHistoryPage) => Promise<FoundryHistory<FoundryCompositionRunSummary>>;
  /** An agent version's editable source; served only with the created-agent store. */
  readonly agentSource: (agentRef: string) => Promise<FoundryAgentSource>;
  /** The dry run of {@link FoundryClient.createAgent}: every issue, or the draft's view. Stores nothing. */
  readonly validateAgent: (request: FoundryAgentRequest) => Promise<FoundryAgentValidation>;
  /** Stores a new agent version for the caller's tenant; a refusal's issues are on {@link FoundryApiError.issues}. */
  readonly createAgent: (request: FoundryAgentRequest) => Promise<FoundryCreatedAgent>;
  /** Starts an exact agent version with its input; answers the run as it stands when the start returns. */
  readonly startAgent: (agentRef: string, input: Readonly<Record<string, unknown>>) => Promise<FoundryAgentRun>;
  /** The deployment's model providers, for the model choices. */
  readonly providers: () => Promise<readonly FoundryProviderStatus[]>;
  /** The deployment's tools for the caller's tenant, for the tool choices. */
  readonly tools: () => Promise<FoundryToolRegistryStatus>;
  /** The tenant's compositions: the deployment's and, with the store, the tenant's created ones. */
  readonly listCompositions: () => Promise<readonly FoundryCompositionSummary[]>;
  /** A composition version's editable source; served only with the composition store. */
  readonly compositionSource: (compositionRef: string) => Promise<FoundryCompositionSource>;
  /** The dry run of {@link FoundryClient.createComposition}: every issue, or the draft's view. Stores nothing. */
  readonly validateComposition: (request: FoundryCompositionRequest) => Promise<FoundryCompositionValidation>;
  /** Stores a new composition version for the caller's tenant; a refusal's issues are on {@link FoundryApiError.issues}. */
  readonly createComposition: (request: FoundryCompositionRequest) => Promise<FoundryCreatedComposition>;
  /**
   * Starts an exact composition version with its input. Without identity the caller is named in the body's `context`, as
   * Foundry reads it on its runtime routes; with identity the token names it and no context is sent (LLD 11.2).
   */
  readonly startComposition: (compositionRef: string, input: Readonly<Record<string, unknown>>) => Promise<FoundryCompositionRunStart>;
};

/**
 * Factory: the Foundry client over the shared transport. With `getAccessToken` (identity in the contract) the token names
 * the caller and no tenant or user header is sent; without it (identity absent) both headers are sent on every call, as
 * Foundry requires on a trusted network. A refused call throws {@link FoundryApiError} naming the route's permission.
 */
export function createFoundryClient(options: FoundryClientOptions): FoundryClient {
  const identity = options.getAccessToken !== undefined;
  if (!identity && (!options.tenantId.trim() || !options.userId.trim())) {
    throw new Error("Without identity, Foundry needs the caller's tenant and user");
  }
  // One transport for every operation; each call re-types the transport's error with its own operation and permission.
  const transport = createHttpTransport({
    baseUrl: options.baseUrl,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.getAccessToken ? { getAccessToken: options.getAccessToken } : {}),
    ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
    defaultRequestTimeoutMs: DEFAULT_FOUNDRY_REQUEST_TIMEOUT_MS,
    serviceName: "Foundry API"
  });
  const callerHeaders: Record<string, string> = identity ? {} : { "X-Unfurl-Tenant": options.tenantId, "X-Unfurl-User": options.userId };

  /**
   * Adapter step: one operation, its path parameters encoded, its JSON body when it has one, its failure typed with the
   * operation's permission.
   */
  async function call<T>(name: FoundryOperationName, parameters: Readonly<Record<string, string>> = {}, query = "", body?: unknown): Promise<T> {
    const operation = FOUNDRY_OPERATIONS[name];
    const path = operation.path.replace(/\{(\w+)\}/g, (_match, key: string) => {
      const value = parameters[key];
      if (value === undefined || value.trim() === "") throw new Error(`${key} is required`);
      return encodeURIComponent(value);
    });
    try {
      return await transport.request<T>(operation.method, path + query, body, callerHeaders);
    } catch (error) {
      if (error instanceof HttpApiError) {
        throw new FoundryApiError(error.message, error.status, error.body, name, operation.permission);
      }
      throw error;
    }
  }

  /** Guard: a history page Foundry would accept. */
  function pageQuery(page: FoundryHistoryPage): string {
    if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > MAX_HISTORY_PAGE) {
      throw new Error(`limit must be an integer from 1 to ${MAX_HISTORY_PAGE}`);
    }
    return queryString({ limit: String(page.limit), after: page.after });
  }

  // Every call is async, so a refused argument is a rejected promise like any other failure, never a synchronous throw.
  return {
    identity,
    profile: async () => call("profile"),
    listAgents: async () => call("listAgents"),
    agentView: async agentRef => call("agentView", { agentRef }),
    compositionView: async compositionRef => call("compositionView", { compositionRef }),
    agentRun: async runId => call("agentRun", { runId }),
    agentHistory: async (runId, page) => call("agentHistory", { runId }, pageQuery(page)),
    compositionHistory: async (runId, page) => call("compositionHistory", { runId }, pageQuery(page)),
    agentSource: async agentRef => call("agentSource", { agentRef }),
    validateAgent: async request => call("validateAgent", {}, "", request),
    createAgent: async request => call("createAgent", {}, "", request),
    startAgent: async (agentRef, input) => {
      if (!agentRef.trim()) throw new Error("agentRef is required");
      return call("startAgent", {}, "", { agentRef, input });
    },
    providers: async () => call("providers"),
    tools: async () => call("tools"),
    listCompositions: async () => call("listCompositions"),
    compositionSource: async compositionRef => call("compositionSource", { compositionRef }),
    validateComposition: async request => call("validateComposition", {}, "", request),
    createComposition: async request => call("createComposition", {}, "", request),
    startComposition: async (compositionRef, input) => {
      if (!compositionRef.trim()) throw new Error("compositionRef is required");
      // The runtime route reads a trusted caller from the body, never from headers (LLD 11.2).
      return call("startComposition", {}, "", { compositionRef, input,
        ...(identity ? {} : { context: { tenantId: options.tenantId, userId: options.userId } }) });
    }
  };
}

/** Reads a Foundry instant (epoch seconds, or an ISO string) as a Date; null stays null. */
export function instantToDate(instant: FoundryInstant | null): Date | null {
  if (instant === null) return null;
  const date = typeof instant === "number" ? new Date(instant * 1000) : new Date(instant);
  if (Number.isNaN(date.getTime())) throw new Error(`not a Foundry instant: ${String(instant)}`);
  return date;
}

/** True for a run status that will not change again. */
export function isTerminalRunStatus(status: FoundryRunStatus): boolean {
  return status === "COMPLETED" || status === "FAILED" || status === "CANCELLED";
}

/** True when the profile serves the composition view and history routes (Foundry LLD 7.1: `composition.run` served). */
export function servesCompositionViews(profile: FoundryProfile): boolean {
  return profile.routes.includes("GET /management/compositions/*");
}

/**
 * True when the profile serves composition discovery, `GET /management/compositions` (Foundry LLD 10.2, from its slice 4). A
 * Foundry that serves composition views without it opens a composition by its exact reference only.
 */
export function servesCompositionListing(profile: FoundryProfile): boolean {
  return profile.routes.includes("GET /management/compositions");
}

/** True when the profile serves agent authoring: create, validate and an agent's source (Foundry LLD 10.1, the store bound). */
export function servesAgentAuthoring(profile: FoundryProfile): boolean {
  return profile.routes.includes("POST /management/agents");
}

/**
 * True when the profile serves composition authoring: create, validate and a composition's source (Foundry LLD 10.2, the
 * composition store bound).
 */
export function servesCompositionAuthoring(profile: FoundryProfile): boolean {
  return profile.routes.includes("POST /management/compositions");
}

/**
 * True when the Foundry runs supervisors: the profile serves `POST /management/agents/continue-worker`, which Foundry adds in
 * the slice that runs the `SUPERVISOR` pattern (its slice 5; LLD 12.1). A Foundry before it refuses the pattern with
 * `PATTERN_NOT_AVAILABLE`, so the editor does not offer it there.
 */
export function servesSupervisors(profile: FoundryProfile): boolean {
  return profile.routes.includes("POST /management/agents/continue-worker");
}

/** Splits an exact `id@version` reference; anything else is refused, as Foundry refuses it. */
export function parseExactRef(reference: string): { readonly id: string; readonly version: string } {
  const at = reference.lastIndexOf("@");
  const id = reference.slice(0, at), version = reference.slice(at + 1);
  if (at <= 0 || !id.trim() || !version.trim() || id.includes("@")) throw new Error(`not an exact id@version reference: ${reference}`);
  return { id, version };
}
