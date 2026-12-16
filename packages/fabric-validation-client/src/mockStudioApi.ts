import type { StudioDraftSession } from "@unfurl/fabric-scene-model";
import type { VisualCatalogEntry } from "@unfurl/visual-manifest";
import type {
  PublishedAssembly,
  ReleaseOrigin,
  CompileDraftCandidateResponse,
  AuthoringConverseResponse,
  CreateDraftCompositionRequest,
  CreateDraftCompositionResponse,
  AdmitCatalogArtifactsResponse,
  DynamicDcpProjectionResponse,
  ExtractNeedsResponse,
  ListAssembliesResponse,
  SaveDraftResponse,
  StudioCatalogSnapshot,
  StudioAssemblySnapshot,
  StudioLayoutState,
  ReplacementCandidatesResponse,
  StudioAssemblySummary,
  FetchLike,
  FetchResponseLike,
  IntentResponse,
  ListCatalogVisualsResponse,
  LoadCompositionViewResponse,
  ResolveDeploymentResponse,
  StudioVisualAsset,
  StudioFileRecord,
  StudioSessionHistoryItem,
  StudioCompileRecord,
  ContractDiffResponse,
  VerifyContractResponse,
  StudioViewId,
  ViewProjectionResponse,
  StudioOverlayId,
  OverlayAnnotationsResponse,
  StudioDeploymentEnvironment,
  EmitPlanResponse
} from "./index.js";
import { DEFAULT_STUDIO_ASSEMBLY_ID, DEFAULT_STUDIO_TENANT_ID } from "./httpClient.js";

export type MockStudioApiFixtures = {
  /** Explicit offline release fixtures; empty by default, never presented as verified live releases. */
  readonly publishedAssemblies?: readonly PublishedAssembly[];
  readonly publishedAssemblyForks?: Readonly<Record<string, { readonly session: StudioDraftSession; readonly origin: ReleaseOrigin }>>;

  readonly catalog?: ListCatalogVisualsResponse;
  readonly compositionView?: LoadCompositionViewResponse;
  readonly session?: StudioDraftSession;
  readonly admissionResponse?: AdmitCatalogArtifactsResponse;
  readonly dynamicDcpProjection?: DynamicDcpProjectionResponse;
  readonly replacementCandidates?: ReplacementCandidatesResponse;
  readonly needsResponse?: ExtractNeedsResponse;
  readonly assembliesResponse?: ListAssembliesResponse;
  /**
   * The assembly's open draft when the fixture starts (LLD-fabric-studio-api, The open draft); none by default. As in
   * Fabric, starting a draft, editing one or importing a snapshot then names it.
   */
  readonly openDraftSessionId?: string;
  readonly saveDraftResponse?: SaveDraftResponse;
  readonly catalogSnapshot?: StudioCatalogSnapshot;
  readonly assemblySnapshot?: StudioAssemblySnapshot;
  readonly layoutState?: StudioLayoutState;
  readonly intentResponse?: IntentResponse;
  readonly compileResponse?: CompileDraftCandidateResponse;
  readonly authoringResponse?: AuthoringConverseResponse;
  readonly resolveDeploymentResponse?: ResolveDeploymentResponse;
  readonly contractDiffResponse?: ContractDiffResponse;
  readonly verifyResponse?: VerifyContractResponse;
  /** Fixture view projections by view id; a view without one answers with every section unavailable. */
  readonly viewResponses?: Partial<Record<StudioViewId, ViewProjectionResponse>>;
  /** Fixture overlay answers by overlay id; an overlay without one answers unavailable with a fixture reason. */
  readonly overlayResponses?: Partial<Record<StudioOverlayId, OverlayAnnotationsResponse>>;
  /** Fixture deployment environments; saves and deletes change the fixture's copy, revision-checked like Fabric. */
  readonly environments?: readonly StudioDeploymentEnvironment[];
  /** Fixture emit-plan answers by environment name; another environment answers ENVIRONMENT_UNKNOWN. */
  readonly emitPlanResponses?: Readonly<Record<string, EmitPlanResponse>>;
  readonly asset?: StudioVisualAsset;
  readonly files?: readonly StudioFileRecord[];
  readonly sessionHistory?: readonly StudioSessionHistoryItem[];
};

export const studioApiExampleCatalog: ListCatalogVisualsResponse = {
  catalogHash: "sha256:catalog",
  entries: [
    {
      catalogEntryId: "com.unfurl.flow:orchestrator:0.1.0",
      claimHash: "sha256:claim-flow-orchestrator",
      artifactSha256: "sha256:artifact-flow-orchestrator",
      visualManifest: {
        fallbackShape: { kind: "CUBE", category: "WORKFLOW" },
        ports: [
          {
            id: "workflow-execute",
            mapsTo: "claim.offers.workflow.execute",
            kind: "OFFER",
            anchor: "right-upper",
            connectorShape: "SQUARE_SOCKET"
          }
        ],
        interactions: {
          draggable: true,
          connectable: true,
          inspectable: true
        }
      },
      dynamicComposition: {
        compositionMode: "DYNAMIC",
        dcpType: "COMPONENT",
        compatibleDescendants: [
          "component.distributed-worker",
          "component.trigger-ingress",
          "component.reference-resolver"
        ],
        selectionPolicy: {
          strategy: "POLICY_DRIVEN",
          rules: [
            { when: "profileMode == STRICT", prefer: "component.flow-orchestrator" },
            { when: "workers > 1", prefer: "component.distributed-worker" }
          ]
        },
        binding: {
          mode: "LATE_BOUND",
          validation: "REQUIRED_BEFORE_ACTIVATION"
        }
      },
      visualIntegrity: {
        visualManifestHash: "sha256:visual-flow-orchestrator",
        assets: []
      },
      warnings: []
    }
  ],
  diagnosticArtifacts: [artifact("catalog-snapshot", "application/json")]
};

export const studioApiExampleSession: StudioDraftSession = {
  tenantId: DEFAULT_STUDIO_TENANT_ID,
  assemblyId: DEFAULT_STUDIO_ASSEMBLY_ID,
  sessionId: "studio-session-123",
  baseCatalogHash: "sha256:catalog",
  compositionMode: "DYNAMIC",
  catalogFileId: "file-catalog-1",
  displayName: "assembly-demo - Tenant Catalog v1",
  sessionType: "DRAFT",
  status: "OPEN",
  createdAt: "2026-06-06T00:00:00.000Z",
  updatedAt: "2026-06-06T00:00:00.000Z",
  lastOpenedAt: "2026-06-06T00:00:00.000Z",
  currentCandidateId: "cand-abc123",
  sceneRevision: 7,
  // No trust policy, so Fabric plans permissively and says so (LLD-fabric-studio-api, Permissive trust policy warning).
  warnings: [{ code: "TRUST_POLICY_PERMISSIVE", message: "No trust policy is set for this session; every catalog entry is trusted." }],
  collaborators: [
    {
      collaboratorId: "local-operator",
      displayName: "Local Operator",
      selectedSurface: "validation",
      lastSeenAt: "2026-06-06T00:00:00.000Z"
    }
  ],
  intentLog: []
};

export const studioApiExampleDynamicDcpProjection: DynamicDcpProjectionResponse = {
  tenantId: DEFAULT_STUDIO_TENANT_ID,
  assemblyId: DEFAULT_STUDIO_ASSEMBLY_ID,
  compositionMode: "DYNAMIC",
  rootNodeId: "runtime:unfurl",
  focusNodeId: "assembly:unfurl-flow",
  nodes: [
    {
      nodeId: "runtime:unfurl",
      label: "Unfurl Runtime",
      dcpType: "COMPANY",
      level: "PARENT",
      capabilities: ["workflow.orchestration", "component.composition"],
      compatibleDescendants: ["assembly:unfurl-flow"],
      replacementAllowed: false
    },
    {
      nodeId: "assembly:unfurl-flow",
      label: "Flow Runtime Assembly",
      dcpType: "MODULE",
      level: "ASSEMBLY",
      capabilities: ["workflow.execute", "workflow.resolve", "node.dispatch"],
      compatibleDescendants: ["component.flow-orchestrator", "component.state-store"],
      replacementAllowed: false
    },
    {
      nodeId: "component.flow-orchestrator",
      label: "Flow Orchestrator",
      dcpType: "COMPONENT",
      level: "CHILD",
      catalogEntryId: "com.unfurl.flow:orchestrator:0.1.0",
      capabilities: ["node.dispatch", "workflow.state.transition", "workflow.status"],
      compatibleDescendants: ["component.flow-orchestrator", "component.distributed-worker"],
      replacementAllowed: true
    },
    {
      nodeId: "component.state-store",
      label: "Postgres State Store",
      dcpType: "ADAPTER",
      level: "CHILD",
      catalogEntryId: "com.unfurl.flow.adapter:postgres-state-store:0.1.0",
      capabilities: ["state-store.claim", "state-store.checkpoint"],
      compatibleDescendants: ["component.file-state-store", "component.in-memory-state-store"],
      replacementAllowed: true
    }
  ],
  edges: [
    { fromNodeId: "runtime:unfurl", toNodeId: "assembly:unfurl-flow", relationship: "CONTAINS" },
    { fromNodeId: "assembly:unfurl-flow", toNodeId: "component.flow-orchestrator", relationship: "CONTAINS" },
    { fromNodeId: "component.flow-orchestrator", toNodeId: "component.state-store", relationship: "CONTAINS", derivation: "DERIVED_FROM_BINDINGS" }
  ],
  substratePorts: [
    {
      portId: "substrate:event-sink",
      capability: "event-sink",
      label: "Event Sink",
      provider: "kafka",
      status: "AVAILABLE"
    }
  ],
  connections: [
    {
      sourceNodeId: "component.state-store",
      sourcePortId: "state-store-claim",
      targetNodeId: "component.flow-orchestrator",
      targetPortId: "need-state-store",
      capability: "state-store",
      status: "ALLOWED",
      reason: "Postgres State Store offers state-store required by Flow Orchestrator"
    },
    {
      sourceNodeId: "substrate:runtime",
      sourcePortId: "substrate:event-sink",
      targetNodeId: "component.flow-orchestrator",
      targetPortId: "need-event-sink",
      capability: "event-sink",
      status: "ALLOWED",
      reason: "Unfurl substrate offers event-sink required by Flow Orchestrator"
    }
  ],
  warnings: [],
  diagnosticArtifacts: [artifact("dynamic-dcp", "application/json")]
};

export const studioApiExampleReplacementCandidates: ReplacementCandidatesResponse = {
  tenantId: DEFAULT_STUDIO_TENANT_ID,
  assemblyId: DEFAULT_STUDIO_ASSEMBLY_ID,
  componentNodeId: "component.flow-orchestrator",
  candidates: [
    {
      catalogEntryId: "com.unfurl.flow:orchestrator:0.1.0",
      label: "Flow Orchestrator",
      owner: "current-selection",
      shape: "COMPONENT",
      status: "ALLOWED",
      reason: "current selected component remains valid for this dynamic DCP slot"
    },
    {
      catalogEntryId: "com.unfurl.flow:distributed-worker:0.1.0",
      label: "Distributed Worker",
      owner: "flow-team",
      shape: "CONTAINER",
      status: "ALLOWED",
      reason: "offers node execution capabilities required by the Flow assembly"
    },
    {
      catalogEntryId: "com.unfurl.flow:trigger-ingress:0.1.0",
      label: "Trigger Ingress",
      owner: "flow-team",
      shape: "SERVICE",
      status: "BLOCKED",
      reason: "does not own deterministic node scheduling"
    }
  ],
  warnings: []
};

export const studioApiExampleCompositionView: LoadCompositionViewResponse = {
  view: {
    contractId: "contract-123",
    candidateId: "cand-abc123",
    components: [
      {
        componentId: "storage-s3",
        catalogEntryId: "com.unfurl:storage-s3:1.2.0",
        name: "S3 Storage",
        coordinates: "com.unfurl:storage-s3:1.2.0",
        claimHash: "sha256:claim-storage-s3",
        artifactSha256: "sha256:artifact-storage-s3",
        visualStatus: "FALLBACK_SHAPE"
      }
    ],
    ports: [
      {
        componentId: "storage-s3",
        portId: "storage-s3:storage.put",
        capability: "storage.put",
        kind: "OFFER",
        status: "AVAILABLE"
      }
    ],
    substrate: [
      {
        port: "secrets.provider",
        status: "REQUIRED",
        profileHash: "sha256:profile"
      }
    ],
    warnings: []
  }
};

/** The example compile's record (fixture data, as Fabric returns it). */
export const studioApiExampleCompileRecord: StudioCompileRecord = {
  revision: 1,
  deploymentPolicyHash: "1".repeat(64),
  contractHash: "2".repeat(64),
  compiledEnvelopeSha256: "3".repeat(64),
  substrateProfileSha256: "4".repeat(64),
  compiledAt: "2026-01-01T00:00:00Z"
};

export const studioApiExampleCompileResponse: CompileDraftCandidateResponse = {
  status: "COMPILED",
  compileRecord: studioApiExampleCompileRecord,
  candidateId: "cand-abc123",
  contractArtifact: artifact("contract"),
  substrateProfileArtifact: artifact("profile"),
  decisionAudit: {
    selectionMode: "AUTO_SINGLE",
    alternativesConsidered: [
      { candidateId: "cand-abc123", score: 1, selected: true, reason: "only valid candidate" }
    ],
    scoreBreakdown: [
      { factor: "trust", value: 1, explanation: "trusted catalog entry" }
    ],
    planningWarnings: []
  },
  warnings: [],
  supportArtifacts: [artifact("signed-compiled-contract", "application/yaml")],
  diagnosticArtifacts: [artifact("compile-response", "application/json")]
};

export const studioApiExampleResolveDeploymentResponse: ResolveDeploymentResponse = {
  status: "RESOLVED",
  candidateId: "cand-abc123",
  selections: [
    {
      componentId: "storage-s3",
      artifactCoordinates: "com.unfurl:storage-s3:1.2.0",
      capability: "storage.put",
      deploymentShape: "IN_PROCESS_LIBRARY",
      requiredPorts: []
    }
  ],
  warnings: []
};

/** The example contract-diff answer: the example compile against itself (fixture data). */
export const studioApiExampleContractDiffResponse: ContractDiffResponse = {
  available: true,
  base: { sourceRevision: 1, contractHash: "2".repeat(64), compiledAt: "2026-01-01T00:00:00Z" },
  target: { sourceRevision: 1, contractHash: "2".repeat(64), compiledAt: "2026-01-01T00:00:00Z" },
  historical: false,
  diff: {
    leftCanonicalHash: "2".repeat(64),
    rightCanonicalHash: "2".repeat(64),
    canonicalHashChanged: false,
    contractIdChanged: false,
    addedSelections: [],
    removedSelections: [],
    changedSelections: [],
    addedDeploymentEntries: [],
    removedDeploymentEntries: [],
    changedDeploymentShapes: [],
    substrateProfileHashChanged: false,
    ports: { added: [], removed: [], changed: [] }
  },
  diagnosticArtifacts: [artifact("contract-diff", "application/json")]
};

/** The example verify answer: the example compile is unsigned, so it is not verified (fixture data). */
export const studioApiExampleVerifyResponse: VerifyContractResponse = {
  available: false,
  absentReason: { code: "NOT_SIGNED", message: "the compile at revision 1 was not signed; compile with signing to verify it" },
  provenance: { sourceRevision: 1, contractHash: "2".repeat(64), compiledAt: "2026-01-01T00:00:00Z" },
  historical: false,
  diagnosticArtifacts: [artifact("contract-verify", "application/json")]
};

export const studioApiExampleAsset: StudioVisualAsset = {
  assetId: "storage-s3-model",
  path: "META-INF/visual/storage-s3.glb",
  mediaType: "model/gltf-binary",
  sha256: "sha256:storage-s3-model",
  url: "/studio/assets/storage-s3-model/content"
};

export function createMockStudioApiFetch(fixtures: MockStudioApiFixtures = {}): FetchLike {
  let session = structuredClone(fixtures.session ?? studioApiExampleSession);
  const releaseOrigins = new Map<string, ReleaseOrigin>();
  let catalog = fixtures.catalog ?? studioApiExampleCatalog;
  let files = [...(fixtures.files ?? [catalogFile(session.tenantId, catalog, 1)])];
  let sessionHistory = [...(fixtures.sessionHistory ?? [sessionHistoryItem(session, files.length)])];
  let environments = [...(fixtures.environments ?? [])];
  let openDraft = fixtures.openDraftSessionId ?? "";
  return async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const path = url.pathname;
    if (/^\/studio\/tenants\/[^/]+\/deployment-runtime-inputs$/.test(path))
      return new Response(JSON.stringify({ error: "Runtime input storage requires a live Fabric host." }),
        { status: 400, headers: { "Content-Type": "application/json" } });
    if (/\/functional-test-capabilities$/.test(path))
      return new Response(JSON.stringify({ available: false, version: "http-functional/1", services: [], message: "Functional testing requires a live authorized execution worker." }), { headers: { "Content-Type": "application/json" } });
    if (/\/functional-tests(?:\/[^/]+\/cancel)?$/.test(path))
      return new Response(JSON.stringify({ error: "Fixture mode cannot execute functional tests." }), { status: 400, headers: { "Content-Type": "application/json" } });
    // Configuration exports are read from a live deployment: fixture mode has none to list and cannot start or serve one.
    if (/^\/studio\/tenants\/[^/]+\/configuration-exports$/.test(path) && method === "GET")
      return new Response("[]", { headers: { "Content-Type": "application/json" } });
    if (/^\/studio\/tenants\/[^/]+\/(?:configuration-exports\/[^/]+(?:\/content)?|deployment-environments\/[^/]+\/deployments\/[^/]+\/configuration-exports)$/.test(path))
      return new Response(JSON.stringify({ error: "Configuration export requires a live Fabric host and execution worker." }),
        { status: 400, headers: { "Content-Type": "application/json" } });
    if (/^\/studio\/tenants\/[^/]+\/deployment-targets$/.test(path))
      return new Response("[]", { headers: { "Content-Type": "application/json" } });
    if (/^\/studio\/tenants\/[^/]+\/deployment-environments\/[^/]+\/capabilities$/.test(path))
      return new Response(JSON.stringify({ availability: { available: false, message: "Deployment execution is unavailable in fixture mode; connect to Fabric." } }),
        { headers: { "Content-Type": "application/json" } });
    if (/^\/studio\/tenants\/[^/]+\/(?:deployment-environments\/[^/]+|assemblies\/[^/]+\/sessions\/[^/]+)\/(?:deployments|deployment-actions)$/.test(path))
      return new Response(JSON.stringify({ error: "Deployment operations require a live Fabric host; fixture mode cannot deploy." }),
        { status: 400, headers: { "Content-Type": "application/json" } });
    if (/^\/studio\/tenants\/[^/]+\/deployment-environments\/[^/]+\/secrets(?:\/[^/]+)?$/.test(path)) {
      return new Response(JSON.stringify({ error: "Deployment secret provisioning is unavailable in fixture mode; connect to Fabric." }),
        { status: 400, headers: { "Content-Type": "application/json" } });
    }
    if (/^\/studio\/tenants\/[^/]+\/signing-key(?:\/trust)?$/.test(path)) {
      return new Response(JSON.stringify({ error: "Signing key provisioning is unavailable in fixture mode; connect to Fabric for real signing keys." }),
        { status: 400, headers: { "Content-Type": "application/json" } });
    }

    if (method === "GET" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/published-assemblies`) {
      return ok(fixtures.publishedAssemblies ?? []);
    }
    const forkPrefix = `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/`;
    if (path.startsWith(forkPrefix) && path.endsWith("/fork-release")) {
      const assembly = decodeURIComponent(path.slice(forkPrefix.length, -"/fork-release".length));
      if (!assembly || assembly.includes("/")) return failed(400, { error: "ASSEMBLY_ID_INVALID" });
      if (method === "GET") return ok(releaseOrigins.get(assembly) ?? {});
      if (method === "POST") {
        const body = parseJson<{ readonly releaseId?: string; readonly displayName?: string }>(init?.body);
        const release = fixtures.publishedAssemblies?.find(item => item.id === body?.releaseId);
        const fork = body?.releaseId ? fixtures.publishedAssemblyForks?.[body.releaseId] : undefined;
        if (!release || !fork) return failed(400, { error: "RELEASE_UNKNOWN: no explicit fork fixture for this release" });
        if (releaseOrigins.has(assembly) || (assembly === session.assemblyId && openDraft)) return failed(400, { error: "ASSEMBLY_EXISTS" });
        session = { ...structuredClone(fork.session), tenantId: session.tenantId, assemblyId: assembly,
          sessionId: `${fork.session.sessionId}-fork-${assembly}`, displayName: body?.displayName || assembly, compileRecords: [] };
        releaseOrigins.set(assembly, structuredClone(fork.origin));
        openDraft = session.sessionId;
        sessionHistory = [sessionHistoryItem(session, files.length), ...sessionHistory];
        return ok<CreateDraftCompositionResponse>({ session });
      }
    }
    if (method === "GET" && (path === "/studio/catalog" || path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/catalog`)) {
      return ok(catalog);
    }
    if (method === "GET" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/files`) {
      const fileType = url.searchParams.get("fileType") ?? "";
      const sessionId = url.searchParams.get("sessionId") ?? "";
      return ok(files.filter(file =>
        (fileType === "" || file.fileType.toLowerCase() === fileType.toLowerCase())
          && (sessionId === "" || file.fileId === session.catalogFileId)));
    }
    if (method === "GET" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/sessions`) {
      const assemblyId = url.searchParams.get("assemblyId") ?? "";
      return ok(sessionHistory.filter(item => assemblyId === "" || item.assemblyId === assemblyId));
    }
    if (method === "GET" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/catalog/snapshot`) {
      return ok(fixtures.catalogSnapshot ?? {
        tenantId: session.tenantId,
        catalogHash: catalog.catalogHash,
        entries: catalog.entries,
        diagnosticArtifacts: [artifact("catalog-snapshot", "application/json")]
      });
    }
    if (method === "POST" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/catalog/snapshot`) {
      const body = parseJson<StudioCatalogSnapshot>(init?.body);
      catalog = {
        catalogHash: body?.catalogHash ?? "sha256:catalog-loaded",
        entries: body?.entries ?? [],
        diagnosticArtifacts: [artifact("catalog-snapshot-load", "application/json")]
      };
      return ok(catalog);
    }
    if (method === "DELETE" && path.startsWith(`/studio/tenants/${encodeURIComponent(session.tenantId)}/catalog/`)) {
      const catalogEntryId = decodeURIComponent(path.substring(`/studio/tenants/${encodeURIComponent(session.tenantId)}/catalog/`.length));
      catalog = {
        catalogHash: `sha256:catalog-${catalog.entries
          .filter(entry => entry.catalogEntryId !== catalogEntryId)
          .map(entry => entry.catalogEntryId)
          .sort()
          .join("|")}`,
        entries: catalog.entries.filter(entry => entry.catalogEntryId !== catalogEntryId),
        diagnosticArtifacts: [artifact("catalog-snapshot", "application/json")]
      };
      return ok({
        tenantId: session.tenantId,
        catalogEntryId,
        status: "REMOVED",
        catalog,
        diagnosticArtifacts: [artifact("catalog-removal", "application/json")]
      });
    }
    if (method === "POST" && path === "/studio/composition-view") {
      return ok(fixtures.compositionView ?? studioApiExampleCompositionView);
    }
    if (method === "POST" && (path === "/studio/sessions" || path === sessionPath(session, ""))) {
      const body = parseJson<CreateDraftCompositionRequest>(init?.body);
      const catalogFileId = body?.catalogFileId ?? files.find(file => file.fileType === "CATALOG")?.fileId ?? "";
      const createdSession = {
        ...session,
        baseCatalogHash: body?.baseCatalogHash ?? catalog.catalogHash,
        catalogFileId,
        displayName: body?.displayName ?? session.displayName ?? `${session.assemblyId} - Tenant Catalog v1`,
        sceneRevision: 0
      };
      sessionHistory = [sessionHistoryItem(createdSession, files.length), ...sessionHistory];
      openDraft = createdSession.sessionId;
      return ok<CreateDraftCompositionResponse>({ session: createdSession });
    }
    if (method === "POST" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/catalog/admissions`) {
      const body = parseJson<{ readonly assemblyId?: string; readonly artifacts?: readonly { readonly fileName: string; readonly claimYaml?: string; readonly artifactBase64?: string }[] }>(init?.body);
      const results = (body?.artifacts ?? []).map(artifact => {
        const refusal = admissionRefusal(artifact);
        return {
          fileName: artifact.fileName,
          status: refusal ? "REJECTED" : "VERIFIED",
          catalogEntryId: refusal ? "" : `uploaded:${artifact.fileName}`,
          claimHash: refusal ? "" : `sha256:claim-${artifact.fileName}`,
          warnings: refusal ? [`${refusal.path}: ${refusal.message}`] : [],
          diagnostics: refusal ? [{ severity: "ERROR", ...refusal }] : []
        };
      });
      const verifiedResults = results.filter(result => result.status === "VERIFIED");
      catalog = {
        catalogHash: `sha256:catalog-${[...catalog.entries.map(entry => entry.catalogEntryId), ...verifiedResults.map(result => result.catalogEntryId)].sort().join("|")}`,
        entries: [
          ...catalog.entries.filter(entry => !verifiedResults.some(result => result.catalogEntryId === entry.catalogEntryId)),
          ...verifiedResults.map(result => uploadedCatalogEntry(result.catalogEntryId, result.claimHash))
        ].sort((left, right) => left.catalogEntryId.localeCompare(right.catalogEntryId)),
        diagnosticArtifacts: [artifact("catalog-snapshot", "application/json")]
      };
      files = [catalogFile(session.tenantId, catalog, files.filter(file => file.logicalFileId === "tenant-catalog").length + 1), ...files];
      return ok(fixtures.admissionResponse ?? {
        tenantId: session.tenantId,
        assemblyId: body?.assemblyId ?? session.assemblyId,
        status: results.every(result => result.status === "VERIFIED") ? "VERIFIED" : "REJECTED",
        results,
        catalog,
        ...(verifiedResults.length > 0
          ? { claimBundleArtifact: claimBundleArtifact(session.tenantId) }
          : {})
      });
    }
    if (method === "POST" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/${encodeURIComponent(session.assemblyId)}/needs/extract`) {
      const body = parseJson<{ readonly targetApplicationName?: string }>(init?.body);
      return ok(fixtures.needsResponse ?? {
        tenantId: session.tenantId,
        assemblyId: session.assemblyId,
        needsId: `${session.assemblyId}-extracted-needs`,
        targetApplicationName: body?.targetApplicationName ?? "target application",
        suggestedNeedsYaml: "requiredCapabilities:\n  - capability: target.application.run\n    capabilityVersion: ^1\n",
        defaultDeploymentTarget: "",
        warnings: [],
        diagnosticArtifacts: [artifact("needs-extraction", "application/json")]
      });
    }
    if (method === "GET" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies`) {
      return ok(fixtures.assembliesResponse ?? {
        tenantId: session.tenantId,
        assemblies: [assembly(session, openDraft)]
      });
    }
    if (method === "GET" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/${encodeURIComponent(session.assemblyId)}/dynamic-dcp`) {
      return ok(fixtures.dynamicDcpProjection ?? studioApiExampleDynamicDcpProjection);
    }
    if (method === "GET" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/${encodeURIComponent(session.assemblyId)}/dynamic-dcp/replacements`) {
      return ok(fixtures.replacementCandidates ?? {
        ...studioApiExampleReplacementCandidates,
        componentNodeId: url.searchParams.get("componentNodeId") ?? studioApiExampleReplacementCandidates.componentNodeId
      });
    }
    if (method === "GET" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/${encodeURIComponent(session.assemblyId)}/snapshot`) {
      return ok(fixtures.assemblySnapshot ?? {
        tenantId: session.tenantId,
        assemblyId: session.assemblyId,
        assembly: assembly(session, openDraft),
        layout: fixtures.layoutState ?? layout(session),
        sessions: [session],
        diagnosticArtifacts: [artifact("assembly-snapshot", "application/json")]
      });
    }
    if (method === "POST" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/${encodeURIComponent(session.assemblyId)}/snapshot`) {
      const body = parseJson<StudioAssemblySnapshot>(init?.body);
      const importedSessions = body?.sessions ?? [session];
      // Fabric's rule: the summary's open draft when imported, otherwise the first imported session, otherwise none.
      const named = body?.assembly?.currentSessionId ?? "";
      openDraft = importedSessions.some(candidate => candidate.sessionId === named) ? named : importedSessions[0]?.sessionId ?? "";
      return ok({
        tenantId: session.tenantId,
        assemblyId: session.assemblyId,
        assembly: { ...(body?.assembly ?? assembly(session, openDraft)), currentSessionId: openDraft },
        layout: body?.layout ?? layout(session),
        sessions: importedSessions,
        diagnosticArtifacts: [artifact("assembly-snapshot-load", "application/json")]
      });
    }
    if (method === "POST" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies`) {
      const body = parseJson<{ readonly assemblyId: string; readonly targetApplicationName?: string; readonly defaultDeploymentTarget?: string }>(init?.body);
      return ok<StudioAssemblySummary>({
        tenantId: session.tenantId,
        assemblyId: body?.assemblyId ?? session.assemblyId,
        targetApplicationName: body?.targetApplicationName ?? "unfurl-flow",
        defaultDeploymentTarget: body?.defaultDeploymentTarget ?? "Customer Runtime Substrate",
        needsId: "",
        deploymentShape: "CONTAINERIZED_SERVICE",
        currentCandidateId: "",
        sceneRevision: 0
      });
    }
    if (method === "POST" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/${encodeURIComponent(session.assemblyId)}/drafts/save`) {
      const body = parseJson<{ readonly targetApplicationName?: string; readonly deploymentTarget?: string; readonly deploymentShape?: string; readonly needsId?: string }>(init?.body);
      return ok(fixtures.saveDraftResponse ?? {
        status: "SAVED",
        assembly: {
          ...assembly(session, openDraft),
          targetApplicationName: body?.targetApplicationName ?? "unfurl-flow",
          defaultDeploymentTarget: body?.deploymentTarget ?? "Customer Runtime Substrate",
          needsId: body?.needsId ?? "",
          deploymentShape: body?.deploymentShape ?? "CONTAINERIZED_SERVICE"
        },
        warnings: [],
        diagnosticArtifacts: [artifact("saved-draft", "application/json")]
      });
    }
    if (method === "GET" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/${encodeURIComponent(session.assemblyId)}/layout`) {
      return ok(fixtures.layoutState ?? layout(session));
    }
    if (method === "POST" && path === `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/${encodeURIComponent(session.assemblyId)}/layout`) {
      const body = parseJson<Partial<StudioLayoutState>>(init?.body);
      // Mirrors Fabric's write rule: the view state is stored as sent, and the retired activeView is never written.
      return ok(fixtures.layoutState ?? {
        tenantId: session.tenantId,
        assemblyId: session.assemblyId,
        semanticZoomLevel: body?.semanticZoomLevel ?? "ASSEMBLY_DCP",
        selectedSurface: body?.selectedSurface ?? "validation",
        camera: body?.camera ?? {},
        annotations: body?.annotations ?? [],
        ...(body?.activeViewpoint === undefined ? {} : { activeViewpoint: body.activeViewpoint }),
        activeOverlays: body?.activeOverlays ?? [],
        ...(body?.colourOverlay === undefined ? {} : { colourOverlay: body.colourOverlay }),
        ...(body?.renderer === undefined ? {} : { renderer: body.renderer }),
        ...(body?.layout === undefined ? {} : { layout: body.layout })
      });
    }
    if (method === "GET" && (path === `/studio/sessions/${encodeURIComponent(session.sessionId)}` || path === sessionPath(session, `/${encodeURIComponent(session.sessionId)}`))) {
      return ok(session);
    }
    if (method === "POST" && path === sessionPath(session, `/${encodeURIComponent(session.sessionId)}/collaborators/heartbeat`)) {
      const body = parseJson<{ readonly collaboratorId?: string; readonly displayName?: string; readonly selectedSurface?: string }>(init?.body);
      return ok({
        ...session,
        collaborators: [
          ...(session.collaborators ?? []).filter(collaborator => collaborator.collaboratorId !== body?.collaboratorId),
          {
            collaboratorId: body?.collaboratorId ?? "anonymous",
            displayName: body?.displayName ?? body?.collaboratorId ?? "anonymous",
            selectedSurface: body?.selectedSurface ?? "",
            lastSeenAt: "2026-06-06T00:00:00.000Z"
          }
        ]
      });
    }
    if (method === "POST" && (path === `/studio/sessions/${encodeURIComponent(session.sessionId)}/intents` || path === sessionPath(session, `/${encodeURIComponent(session.sessionId)}/intents`))) {
      openDraft = session.sessionId;
      return ok(fixtures.intentResponse ?? {
        status: "VALID",
        newRevision: session.sceneRevision + 1,
        updatedCandidateId: session.currentCandidateId,
        requiredSubstratePorts: ["secrets.provider"],
        warnings: [],
        session: {
          ...session,
          sceneRevision: session.sceneRevision + 1
        }
      });
    }
    if (method === "POST" && (path === `/studio/sessions/${encodeURIComponent(session.sessionId)}/compile` || path === sessionPath(session, `/${encodeURIComponent(session.sessionId)}/compile`))) {
      return ok(fixtures.compileResponse ?? studioApiExampleCompileResponse);
    }
    if (method === "POST" && path === "/studio/authoring/converse") {
      const body = parseJson<{ readonly userMessage?: string }>(init?.body);
      if (fixtures.authoringResponse) {
        return ok(fixtures.authoringResponse);
      }
      if ((body?.userMessage ?? "").toLowerCase().includes("uncatalogued")) {
        return ok<AuthoringConverseResponse>({
          kind: "gap",
          unmet: ["uncatalogued.capability"],
          assistantMessage: "No admitted catalog component offers uncatalogued.capability."
        });
      }
      if ((body?.userMessage ?? "").trim().length < 8) {
        return ok<AuthoringConverseResponse>({
          kind: "clarify",
          assistantMessage: "I need one more detail before proposing a contract.",
          questions: [
            {
              id: "deployment-target",
              label: "Where should this run?",
              type: "SINGLE_SELECT",
              required: true,
              options: [
                { label: "Customer Runtime Substrate", value: "customer-runtime-substrate" },
                { label: "Kubernetes", value: "kubernetes" }
              ]
            }
          ]
        });
      }
      return ok<AuthoringConverseResponse>({
        kind: "proposal",
        assistantMessage: "I found a catalog-backed composition proposal.",
        proposal: {
          summary: "Add the Flow Orchestrator and bind it to the state-store port.",
          needsYaml: "requiredCapabilities:\n  - capability: workflow.execute\n",
          intents: [
            {
              type: "ADD_COMPONENT",
              catalogEntryId: catalog.entries[0]?.catalogEntryId ?? "com.unfurl.flow:orchestrator:0.1.0"
            },
            {
              type: "CONNECT",
              fromPort: "workflow-execute",
              toPort: "state-store"
            }
          ],
          deploymentPolicy: {
            preferredShapes: ["CONTAINERIZED_SERVICE"],
            disallowedShapes: [],
            requireIsolationForCapabilityPatterns: ["workflow.*"],
            runtime: {
              kubernetes: true
            }
          },
          warnings: []
        }
      });
    }
    if (method === "GET" && path === sessionPath(session, `/${encodeURIComponent(session.sessionId)}/contract-diff`)) {
      return ok(fixtures.contractDiffResponse ?? studioApiExampleContractDiffResponse);
    }
    if (method === "POST" && path === sessionPath(session, `/${encodeURIComponent(session.sessionId)}/verify`)) {
      return ok(fixtures.verifyResponse ?? studioApiExampleVerifyResponse);
    }
    const environmentsPath = `/studio/tenants/${encodeURIComponent(session.tenantId)}/deployment-environments`;
    if (method === "GET" && path === environmentsPath) {
      return ok(environments);
    }
    if (path.startsWith(`${environmentsPath}/`) && (method === "PUT" || method === "DELETE")) {
      const name = decodeURIComponent(path.slice(environmentsPath.length + 1));
      const stored = environments.find(environment => environment.name === name);
      const body = method === "PUT" ? JSON.parse(String(init?.body ?? "{}")) as { expectedRevision: number; target: StudioDeploymentEnvironment["target"];
        bindings: StudioDeploymentEnvironment["bindings"]; secretStore?: StudioDeploymentEnvironment["secretStore"] } : undefined;
      const expected = body ? body.expectedRevision : Number(url.searchParams.get("expectedRevision"));
      if ((stored?.revision ?? 0) !== expected) {
        return failed(409, { code: "ENVIRONMENT_REVISION_CONFLICT", error: `environment ${name} is at revision ${stored?.revision ?? 0}`, currentRevision: stored?.revision ?? 0 });
      }
      environments = environments.filter(environment => environment.name !== name);
      if (!body) return { ok: true, status: 204, statusText: "No Content", json: async () => undefined };
      // As Fabric: the secret store is kept and hashed only when the environment names one.
      const saved: StudioDeploymentEnvironment = { name, revision: expected + 1, updatedAt: "2026-11-26T00:00:00Z",
        contentSha256: fixtureContentHash(JSON.stringify({ target: body.target, bindings: body.bindings, ...(body.secretStore ? { secretStore: body.secretStore } : {}) })),
        target: body.target, bindings: body.bindings, ...(body.secretStore ? { secretStore: body.secretStore } : {}) };
      environments = [...environments, saved].sort((left, right) => left.name.localeCompare(right.name));
      return ok(saved);
    }
    if (method === "GET" && path === sessionPath(session, `/${encodeURIComponent(session.sessionId)}/emit-plan`)) {
      const environment = url.searchParams.get("environment") ?? "";
      return ok(fixtures.emitPlanResponses?.[environment] ?? {
        tenantId: session.tenantId, assemblyId: session.assemblyId, sessionId: session.sessionId, revision: session.sceneRevision,
        environment, available: false, absentReason: { code: "ENVIRONMENT_UNKNOWN", message: `the tenant has no deployment environment named ${environment}` },
        artifacts: [], requiredSecrets: [], runtimeBindings: [], diagnosticArtifacts: []
      });
    }
    const overlayPrefix = `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/${encodeURIComponent(session.assemblyId)}/overlays/`;
    if (method === "GET" && path.startsWith(overlayPrefix)) {
      const overlay = decodeURIComponent(path.slice(overlayPrefix.length)) as StudioOverlayId;
      return ok(fixtures.overlayResponses?.[overlay] ?? {
        overlay, view: (url.searchParams.get("view") ?? "flow") as StudioViewId, tenantId: session.tenantId, assemblyId: session.assemblyId,
        sessionId: session.sessionId, revision: session.sceneRevision, available: false,
        absentReason: { code: "FIXTURE_NO_DATA", message: "the fixture supplies no data for this overlay" },
        annotations: [], findings: [], staleSources: [], diagnostics: [], diagnosticArtifacts: []
      });
    }
    const viewPrefix = `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/${encodeURIComponent(session.assemblyId)}/views/`;
    if (method === "GET" && path.startsWith(viewPrefix)) {
      const view = decodeURIComponent(path.slice(viewPrefix.length)) as StudioViewId;
      return ok(fixtures.viewResponses?.[view] ?? emptyViewProjection(session, view));
    }
    if (method === "POST" && path === "/studio/deployment/resolve") {
      // Fabric's own input rule (LLD-fabric-studio-api, Deployment Resolution), so a client that drops its scope fails
      // here as it does against Fabric.
      const inputs = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const missing = deploymentResolveMissingInputs(inputs);
      if (missing !== undefined) {
        return failed(400, { error: `DEPLOYMENT_RESOLVE_INPUTS_INVALID: deployment resolve requires catalogPath + needsPath or tenantId + assemblyId + sessionId; missing: ${missing}` });
      }
      return ok(fixtures.resolveDeploymentResponse ?? studioApiExampleResolveDeploymentResponse);
    }
    if (method === "GET" && (path.startsWith("/studio/assets/") || path.startsWith(`/studio/tenants/${encodeURIComponent(session.tenantId)}/assets/`))) {
      return ok(fixtures.asset ?? studioApiExampleAsset);
    }
    return {
      ok: false,
      status: 404,
      statusText: "Not Found",
      json: async () => ({})
    };
  };
}

/**
 * The fixture answer for a view with no fixture: every section of that view unavailable with a fixture reason, so an
 * offline preview never shows invented data.
 */
function emptyViewProjection(session: StudioDraftSession, view: StudioViewId): ViewProjectionResponse {
  const absent = { available: false, absentReason: { code: "FIXTURE_NO_DATA", message: "the fixture supplies no data for this view" }, items: [] };
  const sections: Record<StudioViewId, readonly string[]> = {
    flow: ["externalOwners", "externalProtocolOffers"],
    data: ["ownedState", "ownedDecisions", "operations", "dataMappings"],
    topology: ["transports"],
    runtime: ["monitoring", "telemetry"]
  };
  return {
    view, tenantId: session.tenantId, assemblyId: session.assemblyId, sessionId: session.sessionId, revision: session.sceneRevision,
    ...Object.fromEntries(sections[view].map(name => [name, absent])),
    ...(view === "runtime" ? { verification: studioApiExampleVerifyResponse } : {}),
    diagnostics: [], diagnosticArtifacts: []
  };
}

function sessionPath(session: StudioDraftSession, suffix: string): string {
  return `/studio/tenants/${encodeURIComponent(session.tenantId)}/assemblies/${encodeURIComponent(session.assemblyId)}/sessions${suffix}`;
}

/**
 * A fixture stand-in for Fabric's content hash: a deterministic 64-character hex digest of the content's JSON (FNV-1a
 * repeated), so equal content gives an equal value and changed content another. Fabric computes the real SHA-256.
 */
function fixtureContentHash(content: string): string {
  let digest = "";
  for (let round = 0; round < 8; round++) {
    let hash = 0x811c9dc5 ^ round;
    for (let index = 0; index < content.length; index++) {
      hash ^= content.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    digest += hash.toString(16).padStart(8, "0");
  }
  return digest;
}

/**
 * The session fields a deployment resolve request lacks when it has no complete input strategy, as Fabric reports them;
 * `undefined` when the request is complete (filesystem paths, or tenant, assembly and session).
 */
function deploymentResolveMissingInputs(inputs: Record<string, unknown>): string | undefined {
  const present = (key: string) => typeof inputs[key] === "string" && (inputs[key] as string).trim() !== "";
  if (present("catalogPath") && present("needsPath")) return undefined;
  const missing = ["tenantId", "assemblyId", "sessionId"].filter(key => !present(key));
  return missing.length === 0 ? undefined : missing.join(", ");
}

/** A non-2xx fixture answer with Fabric's JSON error body. */
function failed(status: number, body: unknown): FetchResponseLike {
  return { ok: false, status, statusText: status === 409 ? "Conflict" : "Bad Request", json: async () => body };
}

function ok<T>(body: T): FetchResponseLike {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body
  };
}

function artifact(name: string, mediaType = "application/yaml") {
  return {
    artifactId: name,
    mediaType,
    sha256: `sha256:${name}`,
    url: `/studio/assets/${name}`
  };
}

/**
 * Fixture factory: creates a tenant catalog file row equivalent to the backend
 * registry's immutable `CATALOG` versions.
 */
function catalogFile(tenantId: string, catalog: ListCatalogVisualsResponse, version: number): StudioFileRecord {
  return {
    fileId: `file-catalog-${version}`,
    tenantId,
    logicalFileId: "tenant-catalog",
    version,
    fileName: `catalog-v${version}.json`,
    fileTitle: `Tenant Catalog v${version}`,
    filePath: `/studio/tenants/${encodeURIComponent(tenantId)}/files/file-catalog-${version}/content?sha256=${catalog.catalogHash}`,
    fileType: "CATALOG",
    mediaType: "application/json",
    sha256: catalog.catalogHash,
    createdAt: `2026-06-06T00:00:0${version}.000Z`
  };
}

/**
 * Fixture projector: creates the compact tenant session history row returned by
 * the `/sessions` route.
 */
function sessionHistoryItem(session: StudioDraftSession, linkedFileCount: number): StudioSessionHistoryItem {
  return {
    tenantId: session.tenantId,
    assemblyId: session.assemblyId,
    sessionId: session.sessionId,
    displayName: session.displayName ?? session.sessionId,
    sessionType: session.sessionType ?? "DRAFT",
    status: session.status ?? "OPEN",
    baseCatalogHash: session.baseCatalogHash,
    catalogFileId: session.catalogFileId ?? "",
    createdAt: session.createdAt ?? "2026-06-06T00:00:00.000Z",
    updatedAt: session.updatedAt ?? "2026-06-06T00:00:00.000Z",
    lastOpenedAt: session.lastOpenedAt ?? "2026-06-06T00:00:00.000Z",
    linkedFileCount,
    intentCount: session.intentLog?.length ?? 0
  };
}

/**
 * Fixture factory: mirrors the backend's tenant-scoped, hash-pinned claim bundle
 * artifact returned from catalog admission.
 */
function claimBundleArtifact(tenantId: string) {
  const artifactId = `catalog-admission-${tenantId}-claims`;
  const sha256 = `sha256:${artifactId}`;
  return {
    artifactId,
    mediaType: "application/zip",
    sha256,
    url: `/studio/tenants/${encodeURIComponent(tenantId)}/catalog/admissions/${artifactId}/claims.zip?sha256=${sha256}`
  };
}

function assembly(session: StudioDraftSession, openDraft: string): StudioAssemblySummary {
  return {
    currentSessionId: openDraft,
    tenantId: session.tenantId,
    assemblyId: session.assemblyId,
    targetApplicationName: "unfurl-flow",
    defaultDeploymentTarget: "Customer Runtime Substrate",
    needsId: "",
    deploymentShape: "CONTAINERIZED_SERVICE",
    currentCandidateId: session.currentCandidateId ?? "",
    sceneRevision: session.sceneRevision
  };
}

/** Fabric's initial layout for an assembly nobody has arranged: Flow & Composition in 3D, assembly layout. */
function layout(session: StudioDraftSession): StudioLayoutState {
  return {
    tenantId: session.tenantId,
    assemblyId: session.assemblyId,
    semanticZoomLevel: "ASSEMBLY_DCP",
    selectedSurface: "validation",
    camera: {},
    annotations: [],
    activeViewpoint: "FLOW",
    activeOverlays: [],
    renderer: "THREE_D",
    layout: "ASSEMBLY"
  };
}

function uploadedCatalogEntry(catalogEntryId: string, claimHash: string): VisualCatalogEntry {
  return {
    catalogEntryId,
    claimHash,
    artifactSha256: `sha256:artifact-${catalogEntryId}`,
    visualManifest: {
      fallbackShape: { kind: "CUBE", category: "COMPONENT" },
      ports: [],
      interactions: {
        draggable: true,
        connectable: true,
        inspectable: true
      }
    },
    dynamicComposition: {
      compositionMode: "DYNAMIC",
      dcpType: "COMPONENT",
      compatibleDescendants: [],
      selectionPolicy: {
        strategy: "POLICY_DRIVEN",
        rules: []
      },
      binding: {
        mode: "LATE_BOUND",
        validation: "REQUIRED_BEFORE_ACTIVATION"
      }
    },
    visualIntegrity: {
      visualManifestHash: `sha256:visual-${catalogEntryId}`,
      assets: []
    },
    warnings: []
  };
}

/**
 * Mirrors the real Studio admission contract (DCP HLD-C §3.10): only a .jar sent with its bytes is admitted; a claim
 * document without its jar is refused as detached.
 */
function admissionRefusal(artifact: { readonly fileName: string; readonly claimYaml?: string; readonly artifactBase64?: string }):
    { readonly code: string; readonly path: string; readonly message: string } | undefined {
  if (artifact.claimYaml || !artifact.fileName.toLowerCase().endsWith(".jar")) {
    return {
      code: "CLAIM_DETACHED",
      path: artifact.claimYaml ? "claimYaml" : "fileName",
      message: "a claim is admitted only from the artifact that carries it; upload the component's .jar"
    };
  }
  if (!artifact.artifactBase64) {
    return {
      code: "CLAIM_MALFORMED",
      path: "artifactBase64",
      message: "artifactBase64 is required: send the .jar bytes so Studio can read the claim the jar carries"
    };
  }
  return undefined;
}

function parseJson<T>(body: string | undefined): T | undefined {
  return body === undefined ? undefined : JSON.parse(body) as T;
}
