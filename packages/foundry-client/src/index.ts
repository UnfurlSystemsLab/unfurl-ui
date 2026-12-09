/**
 * The typed Foundry client (LLD-foundry-configurator-and-console, 9.2): an Adapter from Foundry's management HTTP routes to
 * typed calls, built on the shared `@unfurl/http-transport`. It imports no React. The types mirror Foundry's own view records
 * (`ManagementViews`, `ConfiguratorViews`, `CheckpointHistoryProjector`); wave 1 carries the read-only calls.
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

/** A phase's tool-approval wait identity; the arguments stay protected. */
export type FoundryToolWait = { readonly toolCallId: string; readonly approvalId: string; readonly toolName: string };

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

/** One composition task of a run summary. */
export type FoundryTaskRun = {
  readonly taskId: string;
  readonly status: FoundryItemStatus;
  readonly attempts: number;
  readonly startedAt: FoundryInstant | null;
  readonly completedAt: FoundryInstant | null;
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

/** An external call of the run (model, tool or child agent), with its latest journal status; never its request or result. */
export type FoundryCallEntry = {
  readonly type: "CALL";
  readonly callId: string;
  readonly kind: string;
  readonly bindingRef: string;
  readonly status: string;
  readonly failureCode: string | null;
  readonly at: FoundryInstant;
  readonly updatedAt: FoundryInstant;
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
  compositionHistory: { method: "GET", path: "/management/compositions/runs/{runId}/events", permission: "foundry.composition.read" }
} as const satisfies Readonly<Record<string, FoundryOperation>>;

/** The name of one of the client's operations. */
export type FoundryOperationName = keyof typeof FOUNDRY_OPERATIONS;

/**
 * A Foundry refusal or failure: the HTTP status, Foundry's envelope `{error, code}`, and the permission the refused route
 * needs. Foundry's 403 says only "operation is not permitted"; the client knows the route, so the screen can name it.
 */
export class FoundryApiError extends HttpApiError {
  /** Foundry's machine code (`FORBIDDEN`, `NOT_FOUND`, `TENANT_REQUIRED`, ...), when its envelope carried one. */
  readonly code: string | undefined;
  /** Foundry's own words for the refusal, when its envelope carried them. */
  readonly reason: string | undefined;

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
    const envelope = body !== null && typeof body === "object" ? body as { readonly error?: unknown; readonly code?: unknown } : {};
    this.code = typeof envelope.code === "string" ? envelope.code : undefined;
    this.reason = typeof envelope.error === "string" ? envelope.error : undefined;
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

/** The wave 1 calls (read-only). */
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

  /** Adapter step: one operation, its path parameters encoded, its failure typed with the operation's permission. */
  async function call<T>(name: FoundryOperationName, parameters: Readonly<Record<string, string>> = {}, query = ""): Promise<T> {
    const operation = FOUNDRY_OPERATIONS[name];
    const path = operation.path.replace(/\{(\w+)\}/g, (_match, key: string) => {
      const value = parameters[key];
      if (value === undefined || value.trim() === "") throw new Error(`${key} is required`);
      return encodeURIComponent(value);
    });
    try {
      return await transport.request<T>(operation.method, path + query, undefined, callerHeaders);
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
    compositionHistory: async (runId, page) => call("compositionHistory", { runId }, pageQuery(page))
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

/** Splits an exact `id@version` reference; anything else is refused, as Foundry refuses it. */
export function parseExactRef(reference: string): { readonly id: string; readonly version: string } {
  const at = reference.lastIndexOf("@");
  const id = reference.slice(0, at), version = reference.slice(at + 1);
  if (at <= 0 || !id.trim() || !version.trim() || id.includes("@")) throw new Error(`not an exact id@version reference: ${reference}`);
  return { id, version };
}
