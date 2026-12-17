import type {
  StudioDeploymentOperation,
  StudioConfigurationExportRecord,
  StudioDeploymentTargetDescriptor,
  PublishedAssembly,
  ReleaseOrigin,
  CompileDraftCandidateRequest,
  CompileDraftCandidateResponse,
  ContractDiffRequest,
  ContractDiffResponse,
  VerifyContractRequest,
  VerifyContractResponse,
  ViewProjectionRequest,
  ViewProjectionResponse,
  OverlayAnnotationsRequest,
  OverlayAnnotationsResponse,
  StudioDeploymentEnvironment,
  StudioSigningKeyStatus,
  StudioDeploymentSecretStatus,
  SaveDeploymentEnvironmentRequest,
  DeleteDeploymentEnvironmentRequest,
  EmitPlanRequest,
  EmitPlanResponse,
  AuthoringConverseRequest,
  AuthoringConverseResponse,
  CreateDraftCompositionRequest,
  CreateDraftCompositionResponse,
  AdmitCatalogArtifactsRequest,
  AdmitCatalogArtifactsResponse,
  RemoveCatalogEntryResponse,
  SaveCatalogSnapshotRequest,
  LoadCatalogSnapshotRequest,
  ExtractNeedsRequest,
  ExtractNeedsResponse,
  CreateAssemblyRequest,
  ListAssembliesRequest,
  ListAssembliesResponse,
  SaveDraftRequest,
  SaveDraftResponse,
  SaveAssemblySnapshotRequest,
  LoadAssemblySnapshotRequest,
  SessionEventsRequest,
  LoadLayoutStateRequest,
  SaveLayoutStateRequest,
  StudioLayoutState,
  StudioAssemblySummary,
  DynamicDcpProjectionResponse,
  HeartbeatCollaboratorRequest,
  ReplacementCandidatesRequest,
  ReplacementCandidatesResponse,
  ConnectionCandidatesRequest,
  ConnectionCandidatesResponse,
  IntentResponse,
  ListCatalogVisualsResponse,
  LoadCompositionViewRequest,
  LoadCompositionViewResponse,
  ResolveDeploymentRequest,
  ResolveDeploymentResponse,
  StudioDraftSession,
  StudioFabricClient,
  StudioIntent,
  StudioCatalogSnapshot,
  StudioAssemblySnapshot,
  StudioVisualAsset,
  StudioToolCallRequest,
  StudioToolCallResult,
  ListStudioFilesRequest,
  StudioFileRecord,
  ListStudioSessionHistoryRequest,
  StudioSessionHistoryItem
} from "./index.js";
import { HttpApiError, createHttpTransport, queryString, type FetchLike } from "@unfurl/http-transport";

// The transport's fetch port, re-exported so callers that imported it from this client keep their imports
// (LLD-foundry-configurator-and-console 1.1).
export type { FetchLike, FetchResponseLike } from "@unfurl/http-transport";

export const DEFAULT_STUDIO_TENANT_ID = "tenant-local";
export const DEFAULT_STUDIO_ASSEMBLY_ID = "assembly-demo";

export const DEFAULT_STUDIO_REQUEST_TIMEOUT_MS = 120_000;

export type HttpStudioFabricClientOptions = {
  /** Host authentication port: obtain a fresh token for each request, never from model input. */
  readonly getAccessToken?: () => Promise<string>;
  readonly baseUrl: string;
  readonly fetch?: FetchLike;
  readonly defaultTenantId?: string;
  readonly defaultAssemblyId?: string;
  readonly userId?: string;
  readonly tenantMemberships?: readonly string[];
  readonly requestTimeoutMs?: number;
};

type HttpStudioAuthContext = {
  readonly userId?: string;
  readonly tenantMemberships?: readonly string[];
};

/**
 * Factory: builds the HTTP Adapter for Fabric Studio routes on the shared transport (`@unfurl/http-transport`): tenant
 * headers here, and from the transport the host's bearer token, a request timeout guard so stalled backend/proxy calls
 * become visible UI errors, and {@link StudioApiError} for a refused request.
 */
export function createHttpStudioFabricClient(options: HttpStudioFabricClientOptions): StudioFabricClient {
  // The token is resolved inside the timeout boundary and never persisted (the transport's composition order).
  const transport = createHttpTransport({
    baseUrl: options.baseUrl,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.getAccessToken ? { getAccessToken: options.getAccessToken } : {}),
    ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
    defaultRequestTimeoutMs: DEFAULT_STUDIO_REQUEST_TIMEOUT_MS,
    serviceName: "Fabric Studio API",
    createError: (message, status, body) => new StudioApiError(message, status, body)
  });
  const defaultScope = {
    tenantId: options.defaultTenantId ?? DEFAULT_STUDIO_TENANT_ID,
    assemblyId: options.defaultAssemblyId ?? DEFAULT_STUDIO_ASSEMBLY_ID
  };
  const authContext: HttpStudioAuthContext = {
    ...(options.userId ? { userId: options.userId } : {}),
    ...(options.tenantMemberships?.length ? { tenantMemberships: options.tenantMemberships } : {})
  };

  return {
    listPublishedAssemblies: async body => transport.request<readonly PublishedAssembly[]>("GET",
      `/studio/tenants/${encodeURIComponent(body.tenantId)}/published-assemblies`, undefined, tenantHeaders(body.tenantId, authContext)),
    forkPublishedAssembly: async body => transport.request<CreateDraftCompositionResponse>("POST",
      `/studio/tenants/${encodeURIComponent(body.tenantId)}/assemblies/${encodeURIComponent(body.assemblyId)}/fork-release`,
      { releaseId: body.releaseId, displayName: body.displayName }, tenantHeaders(body.tenantId, authContext)),
    loadReleaseOrigin: async body => transport.request<ReleaseOrigin>("GET",
      `/studio/tenants/${encodeURIComponent(body.tenantId)}/assemblies/${encodeURIComponent(body.assemblyId)}/fork-release`,
      undefined, tenantHeaders(body.tenantId, authContext)),
    listCatalogVisuals: async body => {
      const tenantId = body?.tenantId ?? defaultScope.tenantId;
      const query = body?.catalogFileId ? `?catalogFileId=${encodeURIComponent(body.catalogFileId)}` : "";
      return transport.request<ListCatalogVisualsResponse>(
        "GET",
        `/studio/tenants/${encodeURIComponent(tenantId)}/catalog${query}`,
        undefined,
        tenantHeaders(tenantId, authContext)
      );
    },
    listStudioFiles: async (body?: ListStudioFilesRequest) => {
      const tenantId = body?.tenantId ?? defaultScope.tenantId;
      return transport.request<readonly StudioFileRecord[]>(
        "GET",
        `/studio/tenants/${encodeURIComponent(tenantId)}/files${queryString({
          fileType: body?.fileType,
          sessionId: body?.sessionId,
          correlationId: body?.correlationId
        })}`,
        undefined,
        tenantHeaders(tenantId, authContext)
      );
    },
    listSessionHistory: async (body?: ListStudioSessionHistoryRequest) => {
      const tenantId = body?.tenantId ?? defaultScope.tenantId;
      return transport.request<readonly StudioSessionHistoryItem[]>(
        "GET",
        `/studio/tenants/${encodeURIComponent(tenantId)}/sessions${queryString({ assemblyId: body?.assemblyId })}`,
        undefined,
        tenantHeaders(tenantId, authContext)
      );
    },
    admitCatalogArtifacts: async body => {
      const scope = resolveScope(defaultScope, body);
      return transport.request<AdmitCatalogArtifactsResponse>(
        "POST",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/catalog/admissions`,
        { ...body, ...scope },
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    removeCatalogEntry: async body => {
      const tenantId = body.tenantId ?? defaultScope.tenantId;
      return transport.request<RemoveCatalogEntryResponse>(
        "DELETE",
        `/studio/tenants/${encodeURIComponent(tenantId)}/catalog/${encodeURIComponent(body.catalogEntryId)}`,
        undefined,
        tenantHeaders(tenantId, authContext)
      );
    },
    saveCatalogSnapshot: async (body?: SaveCatalogSnapshotRequest) => {
      const tenantId = body?.tenantId ?? defaultScope.tenantId;
      return transport.request<StudioCatalogSnapshot>(
        "GET",
        `/studio/tenants/${encodeURIComponent(tenantId)}/catalog/snapshot`,
        undefined,
        tenantHeaders(tenantId, authContext)
      );
    },
    loadCatalogSnapshot: async (body: LoadCatalogSnapshotRequest) => {
      const tenantId = body.tenantId ?? defaultScope.tenantId;
      return transport.request<ListCatalogVisualsResponse>(
        "POST",
        `/studio/tenants/${encodeURIComponent(tenantId)}/catalog/snapshot`,
        body.snapshot,
        tenantHeaders(tenantId, authContext)
      );
    },
    extractNeeds: async body => {
      const scope = resolveScope(defaultScope, body);
      return transport.request<ExtractNeedsResponse>(
        "POST",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/needs/extract`,
        { ...body, ...scope },
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    listAssemblies: async body => {
      const tenantId = body?.tenantId ?? defaultScope.tenantId;
      return transport.request<ListAssembliesResponse>(
        "GET",
        `/studio/tenants/${encodeURIComponent(tenantId)}/assemblies`,
        undefined,
        tenantHeaders(tenantId, authContext)
      );
    },
    createAssembly: async body => {
      const tenantId = body.tenantId ?? defaultScope.tenantId;
      return transport.request<StudioAssemblySummary>(
        "POST",
        `/studio/tenants/${encodeURIComponent(tenantId)}/assemblies`,
        { ...body, tenantId },
        tenantHeaders(tenantId, authContext)
      );
    },
    saveDraft: async body => {
      const scope = resolveScope(defaultScope, body);
      return transport.request<SaveDraftResponse>(
        "POST",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/drafts/save`,
        { ...body, ...scope },
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    saveAssemblySnapshot: async (body?: SaveAssemblySnapshotRequest) => {
      const scope = resolveScope(defaultScope, body ?? {});
      return transport.request<StudioAssemblySnapshot>(
        "GET",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/snapshot`,
        undefined,
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    loadAssemblySnapshot: async (body: LoadAssemblySnapshotRequest) => {
      const scope = resolveScope(defaultScope, body);
      return transport.request<StudioAssemblySnapshot>(
        "POST",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/snapshot`,
        body.snapshot,
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    loadLayoutState: async (body?: LoadLayoutStateRequest) => {
      const scope = resolveScope(defaultScope, body ?? {});
      return transport.request<StudioLayoutState>(
        "GET",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/layout`,
        undefined,
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    saveLayoutState: async (body: SaveLayoutStateRequest) => {
      const scope = resolveScope(defaultScope, body);
      return transport.request<StudioLayoutState>(
        "POST",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/layout`,
        { ...body, ...scope },
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    loadDynamicDcpProjection: async body => {
      const scope = resolveScope(defaultScope, body ?? {});
      const sessionQuery = body?.sessionId ? `?sessionId=${encodeURIComponent(body.sessionId)}` : "";
      return transport.request<DynamicDcpProjectionResponse>(
        "GET",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/dynamic-dcp${sessionQuery}`,
        undefined,
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    loadReplacementCandidates: async (body: ReplacementCandidatesRequest) => {
      const scope = resolveScope(defaultScope, body);
      const componentNodeId = encodeURIComponent(body.componentNodeId);
      return transport.request<ReplacementCandidatesResponse>(
        "GET",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/dynamic-dcp/replacements?componentNodeId=${componentNodeId}`,
        undefined,
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    loadConnectionCandidates: async (body: ConnectionCandidatesRequest) => {
      const scope = resolveScope(defaultScope, body);
      const catalogEntryId = encodeURIComponent(body.catalogEntryId);
      return transport.request<ConnectionCandidatesResponse>(
        "GET",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/dynamic-dcp/connection-candidates?catalogEntryId=${catalogEntryId}`,
        undefined,
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    loadCompositionView: async (body: LoadCompositionViewRequest) =>
      transport.request<LoadCompositionViewResponse>("POST", "/studio/composition-view", body),
    createDraftComposition: async (body: CreateDraftCompositionRequest) => {
      const scope = resolveScope(defaultScope, body);
      return transport.request<CreateDraftCompositionResponse>(
        "POST",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/sessions`,
        { ...body, ...scope },
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    getDraftSession: async body => {
      const sessionRef = typeof body === "string" ? { sessionId: body } : body;
      const scope = resolveScope(defaultScope, sessionRef);
      return transport.request<StudioDraftSession>(
        "GET",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/sessions/${encodeURIComponent(sessionRef.sessionId)}`,
        undefined,
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    heartbeatCollaborator: async (body: HeartbeatCollaboratorRequest) => {
      const scope = resolveScope(defaultScope, body);
      return transport.request<StudioDraftSession>(
        "POST",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/sessions/${encodeURIComponent(body.sessionId)}/collaborators/heartbeat`,
        {
          collaboratorId: body.collaboratorId,
          displayName: body.displayName ?? body.collaboratorId,
          selectedSurface: body.selectedSurface ?? ""
        },
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    sessionEventsUrl: (body: SessionEventsRequest) => {
      const scope = resolveScope(defaultScope, body);
      return `${transport.baseUrl}/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/sessions/${encodeURIComponent(body.sessionId)}/events`;
    },
    applyIntent: async (body: StudioIntent) =>
      transport.request<IntentResponse>(
        "POST",
        `/studio/tenants/${encodeURIComponent(body.tenantId)}/assemblies/${encodeURIComponent(body.assemblyId)}/sessions/${encodeURIComponent(body.sessionId)}/intents`,
        body,
        tenantHeaders(body.tenantId, authContext)
      ),
    compileCandidate: async (body: CompileDraftCandidateRequest) => {
      const scope = resolveScope(defaultScope, body);
      return transport.request<CompileDraftCandidateResponse>(
        "POST",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/sessions/${encodeURIComponent(body.sessionId)}/compile`,
        { ...body, ...scope },
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    callStudioTool: async (body: StudioToolCallRequest & { readonly toolName: string }) => {
      const tenantId = stringFromToolArguments(body.arguments, "tenantId") ?? defaultScope.tenantId;
      return transport.request<StudioToolCallResult>(
        "POST",
        `/studio/tools/${encodeURIComponent(body.toolName)}`,
        body,
        tenantHeaders(tenantId, authContext)
      );
    },
    converseAuthoring: async (body: AuthoringConverseRequest) => {
      const scope = resolveScope(defaultScope, body);
      return transport.request<AuthoringConverseResponse>(
        "POST",
        "/studio/authoring/converse",
        { ...body, ...scope },
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    resolveDeployment: async (body: ResolveDeploymentRequest) => {
      // Fabric resolves a draft session only with its tenant and assembly (LLD-fabric-studio-api, Deployment
      // Resolution), so the request carries this client's scope like every other session call.
      const scope = resolveScope(defaultScope, body);
      return transport.request<ResolveDeploymentResponse>("POST", "/studio/deployment/resolve",
        { ...body, ...scope }, tenantHeaders(scope.tenantId, authContext));
    },
    loadContractDiff: async (body: ContractDiffRequest) => {
      const scope = resolveScope(defaultScope, body);
      // The policy travels as JSON for Fabric to parse and hash; Studio never hashes it (LLD-fabric-studio-api).
      const query = queryString({
        baseRevision: String(body.baseRevision),
        revision: body.revision === undefined ? undefined : String(body.revision),
        deploymentPolicy: body.deploymentPolicy === undefined ? undefined : JSON.stringify(body.deploymentPolicy)
      });
      return transport.request<ContractDiffResponse>(
        "GET",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/sessions/${encodeURIComponent(body.sessionId)}/contract-diff${query}`,
        undefined,
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    uploadDeploymentRuntimeInput: async ({ tenantId, archive }) => transport.request<{ reference: string }>("POST",
      `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-runtime-inputs`, { archiveBase64: await runtimeArchiveBase64(archive) }, tenantHeaders(tenantId, authContext)),
    reconcileDeployment: async ({ tenantId, environment, operationId, ...body }) => transport.request("POST",
      `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/deployments/${encodeURIComponent(operationId)}/reconcile`, body, tenantHeaders(tenantId, authContext)),
    deploymentAction: async ({ tenantId, environment, ...body }) => transport.request<StudioDeploymentOperation>("POST",
      `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/deployment-actions`, body, tenantHeaders(tenantId, authContext)),
    deploymentTargets: async ({ tenantId }) => transport.request<readonly StudioDeploymentTargetDescriptor[]>("GET",
      `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-targets`, undefined, tenantHeaders(tenantId, authContext)),
    deploymentCapabilities: async ({ tenantId, environment }) => transport.request("GET",
      `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/capabilities`, undefined, tenantHeaders(tenantId, authContext)),
    functionalTestCapabilities: async ({ tenantId, environment }) => transport.request("GET",
      `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/functional-test-capabilities`, undefined, tenantHeaders(tenantId, authContext)),
    runFunctionalTests: async ({ tenantId, environment, ...body }) => transport.request("POST",
      `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/functional-tests`, body, tenantHeaders(tenantId, authContext)),
    cancelFunctionalTests: async ({ tenantId, environment, operationId }) => transport.request("POST",
      `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/functional-tests/${encodeURIComponent(operationId)}/cancel`, {}, tenantHeaders(tenantId, authContext)),
    deploymentHistory: async ({ tenantId, environment }) => transport.request<readonly StudioDeploymentOperation[]>("GET",
      `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/deployments`, undefined, tenantHeaders(tenantId, authContext)),
    startConfigurationExport: async ({ tenantId, environment, deploymentId, operationId }) => transport.request<StudioDeploymentOperation>("POST",
      `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/deployments/${encodeURIComponent(deploymentId)}/configuration-exports`,
      { operationId }, tenantHeaders(tenantId, authContext)),
    listConfigurationExports: async ({ tenantId }) => transport.request<readonly StudioConfigurationExportRecord[]>("GET",
      `/studio/tenants/${encodeURIComponent(tenantId)}/configuration-exports`, undefined, tenantHeaders(tenantId, authContext)),
    configurationExport: async ({ tenantId, reference }) => transport.request<StudioConfigurationExportRecord>("GET",
      `/studio/tenants/${encodeURIComponent(tenantId)}/configuration-exports/${encodeURIComponent(reference)}`, undefined, tenantHeaders(tenantId, authContext)),
    // A plain link could not carry the bearer token, so the ZIP is fetched as bytes through the same transport.
    downloadConfigurationExport: async ({ tenantId, reference }) => transport.requestBytes(
      `/studio/tenants/${encodeURIComponent(tenantId)}/configuration-exports/${encodeURIComponent(reference)}/content`, tenantHeaders(tenantId, authContext)),
    deploySession: async ({ tenantId, assemblyId, sessionId, ...body }) => transport.request<StudioDeploymentOperation>("POST",
      `/studio/tenants/${encodeURIComponent(tenantId)}/assemblies/${encodeURIComponent(assemblyId)}/sessions/${encodeURIComponent(sessionId)}/deployments`, body, tenantHeaders(tenantId, authContext)),
    getDeploymentSecrets: async ({ tenantId, environment }) => transport.request<StudioDeploymentSecretStatus>("GET",
      `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/secrets`, undefined, tenantHeaders(tenantId, authContext)),
    // A secret:// reference contains "/", so it travels in the body or query, never the path (LLD-fabric-studio-api).
    saveDeploymentSecret: async ({ tenantId, environment, name, expectedRevision, value }) => transport.request<StudioDeploymentSecretStatus>("PUT",
      isSecretReference(name)
        ? `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/secrets`
        : `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/secrets/${encodeURIComponent(name)}`,
      isSecretReference(name) ? { reference: name, expectedRevision, value } : { expectedRevision, value }, tenantHeaders(tenantId, authContext)),
    removeDeploymentSecret: async ({ tenantId, environment, name, expectedRevision }) => transport.request<StudioDeploymentSecretStatus>("DELETE",
      isSecretReference(name)
        ? `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/secrets${queryString({ reference: name, expectedRevision })}`
        : `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(environment)}/secrets/${encodeURIComponent(name)}${queryString({ expectedRevision })}`,
      undefined, tenantHeaders(tenantId, authContext)),
    getSigningKey: async ({ tenantId }) => transport.request<StudioSigningKeyStatus>("GET",
      `/studio/tenants/${encodeURIComponent(tenantId)}/signing-key`, undefined, tenantHeaders(tenantId, authContext)),
    generateSigningKey: async ({ tenantId }) => transport.request<StudioSigningKeyStatus>("POST",
      `/studio/tenants/${encodeURIComponent(tenantId)}/signing-key`, {}, tenantHeaders(tenantId, authContext)),
    trustSigningKey: async ({ tenantId, fingerprint }) => transport.request<StudioSigningKeyStatus>("POST",
      `/studio/tenants/${encodeURIComponent(tenantId)}/signing-key/trust`, { fingerprint }, tenantHeaders(tenantId, authContext)),
    listEnvironments: async (body: { readonly tenantId?: string }) => {
      const tenantId = body.tenantId ?? defaultScope.tenantId;
      return transport.request<readonly StudioDeploymentEnvironment[]>("GET",
        `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments`, undefined, tenantHeaders(tenantId, authContext));
    },
    saveEnvironment: async (body: SaveDeploymentEnvironmentRequest) => {
      const tenantId = body.tenantId ?? defaultScope.tenantId;
      return transport.request<StudioDeploymentEnvironment>("PUT",
        `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(body.name)}`,
        { expectedRevision: body.expectedRevision, target: body.target, bindings: body.bindings },
        tenantHeaders(tenantId, authContext));
    },
    deleteEnvironment: async (body: DeleteDeploymentEnvironmentRequest) => {
      const tenantId = body.tenantId ?? defaultScope.tenantId;
      await transport.request<undefined>("DELETE",
        `/studio/tenants/${encodeURIComponent(tenantId)}/deployment-environments/${encodeURIComponent(body.name)}${queryString({ expectedRevision: String(body.expectedRevision) })}`,
        undefined, tenantHeaders(tenantId, authContext));
    },
    loadEmitPlan: async (body: EmitPlanRequest) => {
      const scope = resolveScope(defaultScope, body);
      const query = queryString({
        environment: body.environment,
        deploymentPolicy: body.deploymentPolicy === undefined ? undefined : JSON.stringify(body.deploymentPolicy)
      });
      return transport.request<EmitPlanResponse>(
        "GET",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/sessions/${encodeURIComponent(body.sessionId)}/emit-plan${query}`,
        undefined,
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    loadOverlay: async (body: OverlayAnnotationsRequest) => {
      const scope = resolveScope(defaultScope, body);
      const query = queryString({
        sessionId: body.sessionId,
        view: body.view,
        deploymentPolicy: body.deploymentPolicy === undefined ? undefined : JSON.stringify(body.deploymentPolicy)
      });
      return transport.request<OverlayAnnotationsResponse>(
        "GET",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/overlays/${encodeURIComponent(body.overlay)}${query}`,
        undefined,
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    loadView: async (body: ViewProjectionRequest) => {
      const scope = resolveScope(defaultScope, body);
      const query = queryString({
        sessionId: body.sessionId,
        deploymentPolicy: body.deploymentPolicy === undefined ? undefined : JSON.stringify(body.deploymentPolicy)
      });
      return transport.request<ViewProjectionResponse>(
        "GET",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/views/${encodeURIComponent(body.view)}${query}`,
        undefined,
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    verifyContract: async (body: VerifyContractRequest) => {
      const scope = resolveScope(defaultScope, body);
      return transport.request<VerifyContractResponse>(
        "POST",
        `/studio/tenants/${encodeURIComponent(scope.tenantId)}/assemblies/${encodeURIComponent(scope.assemblyId)}/sessions/${encodeURIComponent(body.sessionId)}/verify`,
        { revision: body.revision, contractHash: body.contractHash, deploymentPolicy: body.deploymentPolicy },
        tenantHeaders(scope.tenantId, authContext)
      );
    },
    getVisualAsset: async (assetId: string) =>
      transport.request<StudioVisualAsset>(
        "GET",
        `/studio/tenants/${encodeURIComponent(defaultScope.tenantId)}/assets/${encodeURIComponent(assetId)}`,
        undefined,
        tenantHeaders(defaultScope.tenantId, authContext)
      )
  };
}

/**
 * A Fabric Studio API answer that was not 2xx, with Fabric's JSON body when it sent one (for example a refused
 * environment save's `problems`, or a revision conflict's `currentRevision`). The message keeps the established
 * `Fabric Studio API failed: METHOD path HTTP status` form other callers read.
 */
export class StudioApiError extends HttpApiError {
  /**
   * @param status the HTTP status.
   * @param body   Fabric's parsed JSON body, or undefined when there was none.
   */
  constructor(message: string, status: number, body: unknown) {
    super(message, status, body);
    this.name = "StudioApiError";
  }
}

/**
 * The words to show for a failed Fabric call. Fabric names why it refused in its JSON body's `error`, for example
 * `DEPLOYMENT_RESOLVE_INPUTS_INVALID: ...; missing: tenantId`, so that reason follows the request line. Any other error
 * shows its own message.
 */
export function studioErrorMessage(error: unknown): string {
  if (error instanceof StudioApiError && error.body !== null && typeof error.body === "object") {
    const reason = (error.body as { readonly error?: unknown }).error;
    if (typeof reason === "string" && reason.trim() !== "") return `${error.message}: ${reason}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Predicate: whether a deployment secret key is a `secret://` reference rather than a launcher variable name, so the
 * client routes it in the body or query (a reference contains "/"). Fabric validates the key; this only routes.
 */
export function isSecretReference(key: string): boolean {
  return key.startsWith("secret://");
}

/**
 * Response guard for deployment secret keys, the grammar Fabric stores them in (unfurl-deploy-emitter `SecretRequest` and
 * `SecretReference`): a launcher variable name, or `secret://<tenant>/<path>` with 1 to 16 path segments, at most 255
 * characters, each segment a letter or digit followed by letters, digits, ".", "_" or "-".
 */
export function isDeploymentSecretKey(key: string): boolean {
  if (/^[A-Z_][A-Z0-9_]{0,127}$/.test(key)) return true;
  const segment = "[A-Za-z0-9][A-Za-z0-9._-]*";
  return key.length <= 255 && new RegExp(`^secret://${segment}(?:/${segment}){1,16}$`).test(key);
}

/**
 * Header factory: projects host/user tenant context into the lightweight Studio API headers.
 */
function tenantHeaders(
  tenantId: string,
  authContext?: HttpStudioAuthContext
): Record<string, string> {
  return {
    "X-Unfurl-Tenant": tenantId,
    ...(authContext?.userId ? { "X-Unfurl-User": authContext.userId } : {}),
    ...(authContext?.tenantMemberships?.length
      ? { "X-Unfurl-Tenant-Memberships": authContext.tenantMemberships.join(",") }
      : {})
  };
}

/**
 * Scope resolver: applies client defaults to optional tenant/assembly request bodies.
 */
function resolveScope(
  defaults: { readonly tenantId: string; readonly assemblyId: string },
  body: { readonly tenantId?: string; readonly assemblyId?: string }
): { readonly tenantId: string; readonly assemblyId: string } {
  return {
    tenantId: body.tenantId ?? defaults.tenantId,
    assemblyId: body.assemblyId ?? defaults.assemblyId
  };
}

/**
 * Tool-call helper: reads tenant scope from top-level or nested request arguments
 * so HTTP tool calls use the same tenant headers as first-class Studio routes.
 */
function stringFromToolArguments(argumentsBody: Record<string, unknown> | undefined, key: string): string | undefined {
  const direct = argumentsBody?.[key];
  if (typeof direct === "string" && direct.trim().length > 0) {
    return direct.trim();
  }
  const nested = argumentsBody?.request;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    const nestedValue = (nested as Record<string, unknown>)[key];
    if (typeof nestedValue === "string" && nestedValue.trim().length > 0) {
      return nestedValue.trim();
    }
  }
  return undefined;
}

/** Binary input adapter: bounds ZIP size and encodes bytes for the existing authenticated JSON transport. */
async function runtimeArchiveBase64(archive: Blob): Promise<string> {
  if (archive.size === 0 || archive.size > 16 * 1024 * 1024) throw new Error("Runtime ZIP must be 1..16 MiB");
  const bytes = new Uint8Array(await archive.arrayBuffer());
  let value = "";
  for (let offset = 0; offset < bytes.length; offset += 16384)
    value += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(value);
}
