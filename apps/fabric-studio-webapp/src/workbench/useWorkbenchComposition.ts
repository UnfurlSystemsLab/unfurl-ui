import { useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_STUDIO_ASSEMBLY_ID,
  DEFAULT_STUDIO_TENANT_ID,
  type AuthoringProposal,
  type CompileDraftCandidateResponse,
  type ContractDiffResponse,
  type OverlayAnnotationsResponse,
  type EmitPlanResponse,
  type SaveDeploymentEnvironmentRequest,
  type StudioDeploymentEnvironment,
  type StudioOverlay,
  type StudioViewpoint,
  type VerifyContractResponse,
  type ViewProjectionResponse,
  type DeploymentPolicyDraft,
  type DeploymentShape,
  type ResolveDeploymentResponse,
  type StudioAssemblySnapshot,
  type StudioAssemblySummary,
  type StudioFabricClient,
  type StudioFileRecord,
  type StudioReplacementCandidate,
  studioErrorMessage
} from "@unfurl/fabric-validation-client";
import type { VisualCatalogEntry } from "@unfurl/visual-manifest";
import type { AuthoringPromptSeed } from "../AuthoringConversationPanel.js";
import {
  applyDraftIntent,
  compileDraftWorkspace,
  compileResponseProducedBy,
  createDraftWorkspace,
  type DraftWorkspaceState
} from "../draftWorkspace.js";
import {
  createAllShapesDeploymentPlannerState,
  createDefaultDeploymentPlannerState,
  deploymentPolicyFromPlannerState,
  type DeploymentPlannerState
} from "../deploymentPlanner.js";
import { resolveDeploymentForDraft } from "../deploymentPlannerView.js";
import { createIntentHistory } from "../intentHistory.js";
import { reconcileSession, watchSession } from "../sessionReconciliation.js";
import type { SceneDropTarget, ThreeAssemblySelection } from "../ThreeAssemblyScene.js";
import {
  appendDraftComponentItem,
  draftComponentForNodeId,
  draftComponentsFromSession,
  draftDisplayName,
  filterProjectionForDraftDisplay,
  firstOfferPortId,
  componentsToAdd,
  intentAccepted,
  labelForCatalogEntry,
  projectionNodeIdForCatalogEntry,
  readDraftInventory,
  removeDraftComponentItem,
  replaceDraftComponentItem,
  replayDraftInventoryIntents,
  selectedCatalogFile,
  toReplacementCandidates,
  writeDraftInventory,
  downloadJson,
  safeFilePart,
  type DraftComponentItem,
  type ReplacementCandidate
} from "./draftInventory.js";
import { environmentOutcome, type EnvironmentOutcome } from "./environments.js";
import {
  chosenEnvironmentKey,
  currentCompileRecord,
  failedProjectionLoad,
  OVERLAY_ROUTE_IDS,
  pin,
  pinEmitPlan,
  pinOverlay,
  pinView,
  policyKey,
  VIEW_ROUTE_IDS,
  projectionFor,
  projectionInputsFor,
  type InputsPinned,
  type ProjectionLoad,
  type DraftReopen,
  type WorkbenchData
} from "./workbenchData.js";

/** The client operations the workbench uses; every composition fact comes through them. */
export type WorkbenchClient = Pick<
  StudioFabricClient,
  | "saveDraft" | "saveAssemblySnapshot" | "loadAssemblySnapshot" | "loadLayoutState" | "saveLayoutState"
  | "loadDynamicDcpProjection" | "loadReplacementCandidates" | "loadConnectionCandidates" | "listCatalogVisuals"
  | "listStudioFiles" | "listSessionHistory" | "createDraftComposition" | "applyIntent" | "getDraftSession"
  | "compileCandidate" | "resolveDeployment" | "converseAuthoring" | "heartbeatCollaborator" | "sessionEventsUrl"
  | "listAssemblies" | "loadContractDiff" | "verifyContract" | "loadView" | "loadOverlay"
  | "listPublishedAssemblies" | "forkPublishedAssembly" | "loadReleaseOrigin"
  | "getSigningKey" | "generateSigningKey" | "trustSigningKey"
  | "getDeploymentSecrets" | "saveDeploymentSecret" | "removeDeploymentSecret"
  | "functionalTestCapabilities" | "runFunctionalTests" | "cancelFunctionalTests"
  | "deploymentCapabilities" | "deploymentHistory" | "deploySession"
  | "reconcileDeployment" | "deploymentAction" | "deploymentTargets" | "uploadDeploymentRuntimeInput"
  | "startConfigurationExport" | "listConfigurationExports" | "downloadConfigurationExport"
  | "listEnvironments" | "saveEnvironment" | "deleteEnvironment" | "loadEmitPlan"
>;

/** The hover preview of a catalog entry: what it could connect to or replace, from Fabric. */
export type CompatibilityPreview = {
  readonly catalogEntryId: string;
  readonly connectionNodes: ReadonlySet<string>;
  readonly replacementNodes: ReadonlySet<string>;
  readonly portIds: ReadonlySet<string>;
};

export type WorkbenchCompositionOptions = {
  readonly client: WorkbenchClient;
  readonly tenantId: string;
  readonly assemblyId: string;
  readonly initialBaseCatalogHash?: string;
  /** The host's verified operator id, used for presence; absent for no presence. */
  readonly operatorId?: string;
  /** The current scene selection, which replacement candidates are loaded for. */
  readonly selection: ThreeAssemblySelection;
  /** Called after an accepted intent with the selection the workbench should move to. */
  readonly onSelect: (selection: ThreeAssemblySelection) => void;
  /** Start the planner allowing every shape (`policy=all-shapes`, kept from the retired planner route). */
  readonly allShapesPolicy?: boolean;
  /** The view the workbench shows; Fabric's overlays are asked for it. */
  readonly activeView?: StudioViewpoint;
};

/**
 * Controller (Facade over the Fabric client): all composition state of the workbench and every command that changes it,
 * moved out of the retired `DraftWorkspacePanel` (LLD-studio-viewpoints-and-perspectives §7, "Workbench store").
 *
 * Composition state comes only from Fabric: the draft session, its projection, catalog, replacement candidates, compile
 * and deployment resolution. View state (view, overlays, renderer) never enters here (LLD §1 rule 1), so no overlay or
 * renderer choice can produce an intent. Compile and resolution responses are pinned to the session revision they were
 * produced at (§4.3 rule 6). Nothing is defaulted or invented: a value Fabric has not supplied stays absent.
 */
export function useWorkbenchComposition(options: WorkbenchCompositionOptions) {
  const { client, selection, onSelect } = options;
  const tenantId = options.tenantId.trim() || DEFAULT_STUDIO_TENANT_ID;
  const assemblyId = options.assemblyId.trim() || DEFAULT_STUDIO_ASSEMBLY_ID;

  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<DraftWorkspaceState | undefined>();
  // The open draft is reopened from Fabric before anything is drawn (§4.3 rule 6). A client that cannot list
  // assemblies has no open draft to reopen.
  const [reopen, setReopen] = useState<DraftReopen | undefined>(() => client.listAssemblies ? { status: "REOPENING" } : undefined);
  const [reopenRequest, setReopenRequest] = useState(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [catalog, setCatalog] = useState<readonly VisualCatalogEntry[]>([]);
  const [catalogFiles, setCatalogFiles] = useState<readonly StudioFileRecord[]>([]);
  const [selectedCatalogFileId, setSelectedCatalogFileId] = useState("");
  const [baseCatalogHash, setBaseCatalogHash] = useState(options.initialBaseCatalogHash ?? "");
  const [catalogError, setCatalogError] = useState<string | undefined>();
  const [commandError, setCommandError] = useState<string | undefined>();
  const [status, setStatus] = useState<string | undefined>();
  // The last multi-add's outcome, shown in the palette next to its actions (LLD §5.8).
  const [multiAddOutcome, setMultiAddOutcome] = useState<string | undefined>();
  const [projectionLoad, setProjectionLoad] = useState<ProjectionLoad | undefined>();
  const [projectionRequest, setProjectionRequest] = useState(0);
  // While the open draft is reopened its inventory comes from Fabric's intent log; the browser copy is used only by a
  // client that cannot reopen one.
  const [draftComponents, setDraftComponents] = useState<readonly DraftComponentItem[] | undefined>(
    () => client.listAssemblies ? undefined : readDraftInventory(tenantId, assemblyId));
  const [fabricReplacements, setFabricReplacements] = useState<readonly StudioReplacementCandidate[] | undefined>();
  const [replacementError, setReplacementError] = useState<string | undefined>();
  const [replacementEntryId, setReplacementEntryId] = useState("");
  const [preview, setPreview] = useState<CompatibilityPreview | undefined>();
  const [planner, setPlanner] = useState<DeploymentPlannerState>(() =>
    options.allShapesPolicy ? createAllShapesDeploymentPlannerState() : createDefaultDeploymentPlannerState());
  const [deployment, setDeployment] = useState<InputsPinned<ResolveDeploymentResponse> | undefined>();
  const [deploymentError, setDeploymentError] = useState<string | undefined>();
  const [compileResult, setCompileResult] = useState<InputsPinned<CompileDraftCandidateResponse> | undefined>();
  const [contractDiff, setContractDiff] = useState<InputsPinned<ContractDiffResponse> | undefined>();
  const [verification, setVerification] = useState<InputsPinned<VerifyContractResponse> | undefined>();
  const [views, setViews] = useState<Partial<Record<StudioViewpoint, InputsPinned<ViewProjectionResponse>>>>({});
  const [viewErrors, setViewErrors] = useState<Partial<Record<StudioViewpoint, string>>>({});
  const [overlays, setOverlays] = useState<Partial<Record<StudioOverlay, InputsPinned<OverlayAnnotationsResponse>>>>({});
  const [overlayErrors, setOverlayErrors] = useState<Partial<Record<StudioOverlay, string>>>({});
  const [environments, setEnvironments] = useState<readonly StudioDeploymentEnvironment[] | undefined>();
  const [environmentsError, setEnvironmentsError] = useState<string | undefined>();
  const [environmentsRequest, setEnvironmentsRequest] = useState(0);
  const [environment, setEnvironment] = useState<string | undefined>();
  const [emitPlan, setEmitPlan] = useState<InputsPinned<EmitPlanResponse> | undefined>();
  const [emitPlanError, setEmitPlanError] = useState<string | undefined>();
  const [sign, setSign] = useState(false);
  const [assembly, setAssembly] = useState<StudioAssemblySummary | undefined>();
  const [syncError, setSyncError] = useState<string | undefined>();
  const [authoringSeed, setAuthoringSeed] = useState<AuthoringPromptSeed | undefined>();
  const seedCounter = useRef(0);
  const hoverDebounce = useRef<ReturnType<typeof setTimeout> | undefined>();
  const hoverGeneration = useRef(0);

  const readySession = state?.status === "READY" ? state.session : undefined;
  const deploymentPolicy: DeploymentPolicyDraft = useMemo(() => deploymentPolicyFromPlannerState(planner), [planner]);
  const knownCatalogEntryIds = useMemo(() => new Set(catalog.map(entry => entry.catalogEntryId)), [catalog]);
  // The projection is read only for the inputs it was loaded for (§4.3 rule 6): every reader below, the views, the
  // inspector and the intents that address a node, sees `projection`, which is absent while it is out of date.
  const currentProjectionInputs = projectionInputsFor(tenantId, assemblyId, readySession);
  const projectionView = projectionFor(projectionLoad, currentProjectionInputs);
  const projection = projectionView.projection;
  const displayProjection = useMemo(() => filterProjectionForDraftDisplay(projection, draftComponents), [projection, draftComponents]);

  // Views: every view's typed data for the current session, revision, policy and compile record (LLD-fabric-studio-api,
  // StudioViewProjection). All four are loaded, because Data & State and Runtime & Telemetry are offered only when their
  // data exists (LLD §3.2, §3.4). Each answer is pinned to the inputs it was asked with, so a stale one is never drawn
  // and a recompile or an edit asks again (§4.3 rule 6). A failed request pins nothing and is named per view.
  const viewSessionKey = readySession ? `${readySession.sessionId}@${readySession.sceneRevision}` : "";
  const viewRecordKey = readySession ? currentCompileRecord(readySession) : null;
  const viewPolicyKey = policyKey(deploymentPolicy);
  useEffect(() => {
    const session = readySession;
    if (!session || !client.loadView) return;
    let cancelled = false;
    const policy = deploymentPolicy;
    for (const view of Object.keys(VIEW_ROUTE_IDS) as StudioViewpoint[]) {
      void client.loadView({ tenantId: session.tenantId, assemblyId: session.assemblyId, sessionId: session.sessionId,
        view: VIEW_ROUTE_IDS[view], deploymentPolicy: policy })
        .then(response => {
          if (cancelled) return;
          // Pinned to what Fabric answered, not to what was asked (§4.3 rule 6): an answer for a later revision is held
          // back until the session reaches it, and the session is refreshed now to get there.
          const result = pinView(session, policy, view, response);
          if (result.status === "REFUSED") {
            setViewErrors(current => ({ ...current, [view]: result.reason }));
            return;
          }
          setViews(current => ({ ...current, [view]: result.pinned }));
          setViewErrors(current => { const { [view]: _cleared, ...rest } = current; return rest; });
          if (result.newerRevision) {
            void client.getDraftSession({ tenantId: session.tenantId, assemblyId: session.assemblyId, sessionId: session.sessionId })
              .then(next => {
                if (!cancelled) setState(current => current?.status === "READY" ? { ...current, session: reconcileSession(current.session, next) } : current);
              })
              .catch(() => { /* the session watcher keeps refreshing; the held answer stays undrawn until it matches */ });
          }
        })
        .catch(error => { if (!cancelled) setViewErrors(current => ({ ...current, [view]: message(error) })); });
    }
    return () => { cancelled = true; };
    // The keys name exactly the inputs a view depends on; the objects themselves change identity on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, viewSessionKey, viewRecordKey, viewPolicyKey]);

  // Deployment environments: the tenant's, as Fabric lists them (LLD-fabric-studio-api, Deployment Environments). A
  // chosen environment that no longer exists is no longer chosen.
  useEffect(() => {
    if (!client.listEnvironments) return;
    let cancelled = false;
    void client.listEnvironments({ tenantId })
      .then(listed => {
        if (cancelled) return;
        setEnvironments(listed);
        setEnvironmentsError(undefined);
        setEnvironment(current => current !== undefined && listed.some(candidate => candidate.name === current) ? current : undefined);
      })
      .catch(error => { if (!cancelled) setEnvironmentsError(message(error)); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, tenantId, environmentsRequest]);

  // Emit plan: Fabric's preview of the current compile for the chosen environment (StudioEmitPlanPreview), asked again
  // after a new compile record, a policy change or an environment save, and pinned to what it describes (§4.3 rule 6).
  const environmentKey = chosenEnvironmentKey({ deploymentPolicy, signingRequested: false,
    ...(environments ? { environments } : {}), ...(environment !== undefined ? { environment } : {}) });
  useEffect(() => {
    const session = readySession;
    if (!session || !client.loadEmitPlan || environment === undefined) return;
    let cancelled = false;
    const policy = deploymentPolicy;
    const asked = environment;
    void client.loadEmitPlan({ tenantId: session.tenantId, assemblyId: session.assemblyId, sessionId: session.sessionId,
      environment: asked, deploymentPolicy: policy })
      .then(response => {
        if (cancelled) return;
        const result = pinEmitPlan(session, policy, asked, response);
        if (result.status === "REFUSED") {
          setEmitPlanError(result.reason);
          return;
        }
        setEmitPlan(result.pinned);
        setEmitPlanError(undefined);
        if (result.newerRevision) {
          void client.getDraftSession({ tenantId: session.tenantId, assemblyId: session.assemblyId, sessionId: session.sessionId })
            .then(next => {
              if (!cancelled) setState(current => current?.status === "READY" ? { ...current, session: reconcileSession(current.session, next) } : current);
            })
            .catch(() => { /* the session watcher keeps refreshing; the held answer stays undrawn until it matches */ });
        }
      })
      .catch(error => { if (!cancelled) setEmitPlanError(message(error)); });
    return () => { cancelled = true; };
    // The keys name exactly the inputs the emit plan depends on; the objects themselves change identity on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, viewSessionKey, viewRecordKey, viewPolicyKey, environmentKey]);

  // Overlays: Fabric's Security, Performance and Compliance answers for the active view and the current inputs
  // (LLD-fabric-studio-api, StudioOverlayAnnotations), pinned to what each answer describes (§4.3 rule 6), like views.
  const overlayView = VIEW_ROUTE_IDS[options.activeView ?? "FLOW"];
  useEffect(() => {
    const session = readySession;
    if (!session || !client.loadOverlay) return;
    let cancelled = false;
    const policy = deploymentPolicy;
    for (const overlay of Object.keys(OVERLAY_ROUTE_IDS) as StudioOverlay[]) {
      void client.loadOverlay({ tenantId: session.tenantId, assemblyId: session.assemblyId, sessionId: session.sessionId,
        overlay: OVERLAY_ROUTE_IDS[overlay]!, view: overlayView, deploymentPolicy: policy })
        .then(response => {
          if (cancelled) return;
          const result = pinOverlay(session, policy, overlay, response);
          if (result.status === "REFUSED") {
            setOverlayErrors(current => ({ ...current, [overlay]: result.reason }));
            return;
          }
          setOverlays(current => ({ ...current, [overlay]: result.pinned }));
          setOverlayErrors(current => { const { [overlay]: _cleared, ...rest } = current; return rest; });
          if (result.newerRevision) {
            void client.getDraftSession({ tenantId: session.tenantId, assemblyId: session.assemblyId, sessionId: session.sessionId })
              .then(next => {
                if (!cancelled) setState(current => current?.status === "READY" ? { ...current, session: reconcileSession(current.session, next) } : current);
              })
              .catch(() => { /* the session watcher keeps refreshing; the held answer stays undrawn until it matches */ });
          }
        })
        .catch(error => { if (!cancelled) setOverlayErrors(current => ({ ...current, [overlay]: message(error) })); });
    }
    return () => { cancelled = true; };
    // The keys name exactly the inputs an overlay depends on; the objects themselves change identity on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, viewSessionKey, viewRecordKey, viewPolicyKey, overlayView]);

  // Catalog: the tenant's catalog files and the selected file's visual entries.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let fileId = selectedCatalogFileId;
      if (client.listStudioFiles) {
        const files = await client.listStudioFiles({ tenantId, fileType: "CATALOG" });
        if (cancelled) return;
        setCatalogFiles(files);
        if (fileId === "" || !files.some(file => file.fileId === fileId)) {
          fileId = files[0]?.fileId ?? "";
          setSelectedCatalogFileId(fileId);
        }
      }
      const response = await client.listCatalogVisuals({ tenantId, ...(fileId === "" ? {} : { catalogFileId: fileId }) });
      if (cancelled) return;
      setBaseCatalogHash(response.catalogHash);
      setCatalog(response.entries);
      setCatalogError(undefined);
    })().catch(error => { if (!cancelled) setCatalogError(message(error)); });
    return () => { cancelled = true; };
  }, [client, tenantId, selectedCatalogFileId]);

  // Reopening the open draft (§4.3 rule 6): Fabric's summary of the assembly (also its default deployment target) names
  // the open draft; Studio loads that session and rebuilds the inventory from its intent log before any projection is
  // requested. A draft started or opened meanwhile is kept. Failure is shown with Retry, never replaced by the
  // assembly-wide projection.
  useEffect(() => {
    if (!client.listAssemblies) {
      setReopen(undefined);
      return;
    }
    const listAssemblies = client.listAssemblies;
    let cancelled = false;
    setReopen({ status: "REOPENING" });
    void (async () => {
      const response = await listAssemblies({ tenantId });
      if (cancelled) return;
      const summary = response.assemblies.find(candidate => candidate.assemblyId === assemblyId);
      setAssembly(summary);
      const sessionId = summary?.currentSessionId ?? "";
      const session = sessionId === "" ? undefined : await client.getDraftSession({ tenantId, assemblyId, sessionId });
      if (cancelled) return;
      if (stateRef.current === undefined) {
        if (session) {
          setState({ status: "READY", session, history: createIntentHistory(session.sceneRevision) });
          setDraftComponents(draftComponentsFromSession(session));
        } else {
          // No open draft: the browser's copy belonged to a session, so it is cleared. There is no inventory at all (not
          // an empty draft's), so the assembly's own projection is drawn whole.
          writeDraftInventory(tenantId, assemblyId, []);
          setDraftComponents(undefined);
        }
      }
      setReopen(undefined);
    })().catch(error => { if (!cancelled) setReopen({ status: "FAILED", error: message(error) }); });
    return () => { cancelled = true; };
  }, [client, tenantId, assemblyId, reopenRequest]);

  // The draft projection, reloaded on every change of scope, session or revision, and on Retry. Each outcome is pinned
  // to the inputs it was requested for; a late response for earlier inputs is discarded.
  useEffect(() => {
    // Nothing is requested until the open draft is settled, so the assembly-wide projection never stands in for it.
    if (reopen !== undefined) return;
    const inputs = projectionInputsFor(tenantId, assemblyId, readySession);
    if (!client.loadDynamicDcpProjection) {
      setProjectionLoad(previous => failedProjectionLoad(previous, inputs, "This client does not provide Fabric's dynamic DCP projection"));
      return;
    }
    let cancelled = false;
    void client.loadDynamicDcpProjection({ tenantId, assemblyId, ...(inputs.sessionId === undefined ? {} : { sessionId: inputs.sessionId }) })
      .then(response => { if (!cancelled) setProjectionLoad({ status: "LOADED", inputs, response }); })
      .catch(error => { if (!cancelled) setProjectionLoad(previous => failedProjectionLoad(previous, inputs, message(error))); });
    return () => { cancelled = true; };
  }, [client, tenantId, assemblyId, readySession?.sessionId, readySession?.sceneRevision, projectionRequest, reopen]);

  // Authoritative session snapshots, retried after transient failures (sessionReconciliation).
  useEffect(() => {
    if (!readySession) return;
    return watchSession(
      () => client.getDraftSession({ tenantId: readySession.tenantId, assemblyId: readySession.assemblyId, sessionId: readySession.sessionId }),
      session => setState(current => current?.status === "READY" ? { ...current, session: reconcileSession(current.session, session) } : current),
      connected => setSyncError(connected ? undefined : "Session updates disconnected. Retrying authoritative snapshot reads."));
  }, [client, readySession?.tenantId, readySession?.assemblyId, readySession?.sessionId]);

  // Presence, with the host's verified operator identity only.
  useEffect(() => {
    if (!readySession || !client.heartbeatCollaborator || !options.operatorId) return;
    let cancelled = false;
    const operatorId = options.operatorId;
    const heartbeat = () => {
      void client.heartbeatCollaborator?.({
        tenantId: readySession.tenantId, assemblyId: readySession.assemblyId, sessionId: readySession.sessionId,
        collaboratorId: operatorId, displayName: operatorId, selectedSurface: selection.surface
      }).then(session => {
        if (!cancelled) setState(current => current?.status === "READY" ? { ...current, session: reconcileSession(current.session, session) } : current);
      }).catch(() => {
        // Presence is advisory; revisioned Fabric intents remain authoritative.
      });
    };
    heartbeat();
    const handle = setInterval(heartbeat, 30000);
    return () => { cancelled = true; clearInterval(handle); };
  }, [client, readySession?.tenantId, readySession?.assemblyId, readySession?.sessionId, selection.surface, options.operatorId]);

  // Fabric's replacement candidates for the selected projected component.
  const selectedNodeId = selection.kind === "component" && displayProjection?.nodes.some(node => node.nodeId === selection.surface)
    ? selection.surface : undefined;
  useEffect(() => {
    if (!client.loadReplacementCandidates || !selectedNodeId) {
      setFabricReplacements(undefined);
      setReplacementError(undefined);
      return;
    }
    let cancelled = false;
    void client.loadReplacementCandidates({ tenantId, assemblyId, componentNodeId: selectedNodeId })
      .then(response => { if (!cancelled) { setFabricReplacements(response.candidates); setReplacementError(undefined); } })
      .catch(error => { if (!cancelled) { setFabricReplacements(undefined); setReplacementError(message(error)); } });
    return () => { cancelled = true; };
  }, [client, tenantId, assemblyId, selectedNodeId]);

  const replacementCandidates: readonly ReplacementCandidate[] = useMemo(
    () => fabricReplacements ? toReplacementCandidates(fabricReplacements) : [], [fabricReplacements]);
  useEffect(() => {
    if (!replacementCandidates.some(candidate => candidate.catalogEntryId === replacementEntryId)) {
      setReplacementEntryId(replacementCandidates[0]?.catalogEntryId ?? "");
    }
  }, [replacementCandidates, replacementEntryId]);

  useEffect(() => {
    if (draftComponents !== undefined) writeDraftInventory(tenantId, assemblyId, draftComponents);
  }, [tenantId, assemblyId, draftComponents]);

  /** Runs a command with the busy flag held, recording a failure instead of throwing into React. */
  async function run(command: () => Promise<void>) {
    setBusy(true);
    setCommandError(undefined);
    try {
      await command();
    } catch (error) {
      setCommandError(message(error));
    } finally {
      setBusy(false);
    }
  }

  /** Applies one intent through Fabric and returns the next state, recording it. */
  async function intent(current: DraftWorkspaceState, body: Parameters<typeof applyDraftIntent>[2]): Promise<DraftWorkspaceState> {
    const next = await applyDraftIntent(client, current, body);
    setState(next);
    return next;
  }

  function componentSelection(catalogEntryId: string): ThreeAssemblySelection {
    const nodeId = projectionNodeIdForCatalogEntry(projection, catalogEntryId);
    const surface = nodeId ?? `draft:${catalogEntryId}`;
    return { id: `component:${surface}`, kind: "component", surface, label: labelForCatalogEntry(catalogEntryId) };
  }

  const substrateSelection: ThreeAssemblySelection = { id: "substrate:base", kind: "substrate", surface: "substrate", label: "Substrate base plate" };

  /** Forgets every compile and resolution result, when the open session is replaced (§4.3 rule 6). */
  function clearDerivedResults() {
    setViews({});
    setViewErrors({});
    setOverlays({});
    setOverlayErrors({});
    setEmitPlan(undefined);
    setEmitPlanError(undefined);
    setCompileResult(undefined);
    setContractDiff(undefined);
    setVerification(undefined);
    setDeployment(undefined);
    setDeploymentError(undefined);
  }

  function clearPreview() {
    if (hoverDebounce.current !== undefined) {
      clearTimeout(hoverDebounce.current);
      hoverDebounce.current = undefined;
    }
    hoverGeneration.current += 1;
    setPreview(undefined);
  }

  const commands = {
    /** Creates a Fabric-backed draft and starts an empty inventory. */
    create: () => run(async () => {
      setState(await createDraftWorkspace(client, {
        tenantId, assemblyId, baseCatalogHash,
        ...(selectedCatalogFileId === "" ? {} : { catalogFileId: selectedCatalogFileId }),
        displayName: draftDisplayName(assemblyId, selectedCatalogFile(catalogFiles, selectedCatalogFileId))
      }));
      setDraftComponents([]);
      clearDerivedResults();
      onSelect(substrateSelection);
    }),

    /** ADD_COMPONENT through Fabric; only a live catalog entry can be added. */
    add: (catalogEntryId: string) => run(async () => {
      if (state?.status !== "READY") return;
      if (!knownCatalogEntryIds.has(catalogEntryId)) throw new Error(`Component '${catalogEntryId}' is not in the catalog`);
      const next = await intent(state, { type: "ADD_COMPONENT", catalogEntryId });
      if (intentAccepted(next)) {
        setDraftComponents(current => appendDraftComponentItem(current ?? [], catalogEntryId));
        onSelect(componentSelection(catalogEntryId));
        clearPreview();
      }
    }),

    /**
     * Adds several catalog entries (LLD §5.8): those not yet in the draft, in the order given, each one ADD_COMPONENT
     * through Fabric at the current revision. A refusal or failed request stops the run; what was added stays, and the
     * status names the count, the refused entry and Fabric's reason.
     */
    addMany: (catalogEntryIds: readonly string[]) => run(async () => {
      if (state?.status !== "READY") return;
      setMultiAddOutcome(undefined);
      const wanted = componentsToAdd(catalogEntryIds, draftComponents ?? []);
      const unknown = wanted.filter(entryId => !knownCatalogEntryIds.has(entryId));
      if (unknown.length > 0) throw new Error(`Not in the catalog: ${unknown.join(", ")}`);
      let current: DraftWorkspaceState = state;
      const added: string[] = [];
      let stopped: string | undefined;
      for (const catalogEntryId of wanted) {
        const next = await intent(current, { type: "ADD_COMPONENT", catalogEntryId });
        if (!intentAccepted(next)) {
          const response = next.status === "READY" ? next.lastResponse : undefined;
          const reason = next.status === "READY" && next.lastError ? next.lastError
            : response?.status === "INVALID" ? `${response.reason}${response.details ? `: ${response.details}` : ""}`
            : response?.status === "STALE_REVISION"
              ? `STALE_REVISION: Fabric is at revision ${response.expectedRevision}, the add was sent at ${response.receivedRevision}`
              : "no answer from Fabric";
          stopped = `${labelForCatalogEntry(catalogEntryId)} was refused (${reason})`;
          break;
        }
        added.push(catalogEntryId);
        current = next;
      }
      if (added.length > 0) {
        setDraftComponents(items => added.reduce((list, entryId) => appendDraftComponentItem(list, entryId), items ?? []));
        onSelect(componentSelection(added[added.length - 1]!));
        clearPreview();
      }
      const summary = `Added ${added.length} of ${wanted.length} component${wanted.length === 1 ? "" : "s"}`;
      const outcome = stopped ? `${summary}; stopped because ${stopped}.` : `${summary}.`;
      setMultiAddOutcome(outcome);
      // A stopped run is also a command error, so the guided-fix strip lists it.
      if (stopped) throw new Error(outcome);
    }),

    /** ADD_COMPONENT, then CONNECT its first offer port to a target port, both through Fabric. */
    addAndConnect: (catalogEntryId: string, targetPortId: string) => run(async () => {
      if (state?.status !== "READY") return;
      const added = await intent(state, { type: "ADD_COMPONENT", catalogEntryId });
      if (!intentAccepted(added)) return;
      setDraftComponents(current => appendDraftComponentItem(current ?? [], catalogEntryId));
      onSelect(componentSelection(catalogEntryId));
      const sourcePortId = firstOfferPortId(catalogEntryId, catalog);
      if (!sourcePortId) {
        throw new Error(`Added ${labelForCatalogEntry(catalogEntryId)}, but its visual manifest declares no offer port to connect.`);
      }
      await intent(added, { type: "CONNECT", fromPort: sourcePortId, toPort: targetPortId });
      clearPreview();
    }),

    /** CONNECT two ports through Fabric. */
    connect: (fromPort: string, toPort: string) => run(async () => {
      if (state?.status !== "READY") return;
      const next = await intent(state, { type: "CONNECT", fromPort, toPort });
      if (intentAccepted(next)) { onSelect(substrateSelection); clearPreview(); }
    }),

    /** DISCONNECT the selected pipe through Fabric. */
    disconnect: (pipeId: string) => run(async () => {
      if (state?.status !== "READY") return;
      await intent(state, { type: "DISCONNECT", pipeId });
    }),

    /** Batch Command: removes checked draft components sequentially through Fabric; stops at the first refusal. */
    removeMany: (catalogEntryIds: readonly string[]) => run(async () => {
      if (state?.status !== "READY") return;
      setMultiAddOutcome(undefined);
      const wanted = [...new Set(catalogEntryIds)].filter(entryId =>
        (draftComponents ?? []).some(component => component.catalogEntryId === entryId));
      let current: DraftWorkspaceState = state;
      let removed = 0;
      for (const catalogEntryId of wanted) {
        const componentId = projectionNodeIdForCatalogEntry(projection, catalogEntryId) ?? `draft:${catalogEntryId}`;
        const next = await intent(current, { type: "REMOVE_COMPONENT", componentId, catalogEntryId });
        if (!intentAccepted(next)) {
          const response = next.status === "READY" ? next.lastResponse : undefined;
          const reason = next.status === "READY" && next.lastError ? next.lastError
            : response?.status === "INVALID" ? `${response.reason}${response.details ? `: ${response.details}` : ""}`
            : response?.status === "STALE_REVISION" ? `STALE_REVISION: Fabric is at revision ${response.expectedRevision}`
            : "no answer from Fabric";
          const outcome = `Removed ${removed} of ${wanted.length} components; stopped at ${labelForCatalogEntry(catalogEntryId)} (${reason}).`;
          setMultiAddOutcome(outcome);
          throw new Error(outcome);
        }
        current = next;
        removed++;
        setDraftComponents(items => removeDraftComponentItem(items ?? [], catalogEntryId));
        onSelect(substrateSelection);
        clearPreview();
      }
      setMultiAddOutcome(`Removed ${removed} of ${wanted.length} components.`);
    }),

    /** REMOVE_COMPONENT through Fabric. */
    remove: (component: DraftComponentItem) => run(async () => {
      if (state?.status !== "READY") return;
      const componentId = projectionNodeIdForCatalogEntry(projection, component.catalogEntryId) ?? `draft:${component.catalogEntryId}`;
      const next = await intent(state, { type: "REMOVE_COMPONENT", componentId, catalogEntryId: component.catalogEntryId });
      if (intentAccepted(next)) {
        setDraftComponents(current => removeDraftComponentItem(current ?? [], component.catalogEntryId));
        onSelect(substrateSelection);
        clearPreview();
      }
    }),

    /** REPLACE_COMPONENT at a projected node through Fabric, only with an allowed, live candidate. */
    replace: (nodeId: string, newCatalogEntryId: string) => run(async () => {
      if (state?.status !== "READY") return;
      if (!knownCatalogEntryIds.has(newCatalogEntryId)) throw new Error(`Replacement '${newCatalogEntryId}' is not in the catalog`);
      const oldComponent = draftComponentForNodeId(nodeId, projection, draftComponents);
      const next = await intent(state, {
        type: "REPLACE_COMPONENT",
        oldComponentId: nodeId,
        ...(oldComponent === undefined ? {} : { oldCatalogEntryId: oldComponent.catalogEntryId }),
        newCatalogEntryId
      });
      if (intentAccepted(next)) {
        setDraftComponents(current => replaceDraftComponentItem(current ?? [], oldComponent, newCatalogEntryId));
        onSelect(componentSelection(newCatalogEntryId));
        clearPreview();
      }
    }),

    /** Routes a 3D-scene drop to add, replace or add-and-connect, using Fabric's latest compatibility preview only. */
    drop: (catalogEntryId: string, target: SceneDropTarget) => {
      if (busy) return;
      setCommandError(undefined);
      if (target.kind === "empty") { void commands.add(catalogEntryId); return; }
      if (target.kind === "component") {
        const replaceable = preview?.catalogEntryId === catalogEntryId && preview.replacementNodes.has(target.nodeId);
        if (replaceable) void commands.replace(target.nodeId, catalogEntryId);
        else setCommandError(`${labelForCatalogEntry(catalogEntryId)} is not a valid replacement there, according to Fabric.`);
        return;
      }
      const connectable = preview?.catalogEntryId === catalogEntryId && preview.portIds.has(target.portId);
      if (connectable) void commands.addAndConnect(catalogEntryId, target.portId);
      else setCommandError(`${labelForCatalogEntry(catalogEntryId)} cannot connect to ${target.portId}, according to Fabric.`);
    },

    /** Debounced hover preview from Fabric; a late response for an earlier hover is discarded. */
    hover: (catalogEntryId: string) => {
      if (!catalogEntryId || !knownCatalogEntryIds.has(catalogEntryId) || !client.loadConnectionCandidates) return;
      if (hoverDebounce.current !== undefined) clearTimeout(hoverDebounce.current);
      const generation = ++hoverGeneration.current;
      hoverDebounce.current = setTimeout(() => {
        hoverDebounce.current = undefined;
        void client.loadConnectionCandidates!({ tenantId, assemblyId, catalogEntryId }).then(response => {
          if (generation !== hoverGeneration.current) return;
          setPreview({
            catalogEntryId,
            connectionNodes: new Set(response.connections.map(edge => edge.targetNodeId)),
            replacementNodes: new Set(response.replacements.map(edge => edge.targetNodeId)),
            portIds: new Set(response.connections.map(edge => edge.targetPortId))
          });
        }).catch(() => {
          // A failed preview leaves the scene as it was; the preview is advisory.
        });
      }, 150);
    },
    clearPreview,

    /** Requests the projection for the current inputs again, after a failed load (§4.3 rule 6). */
    reloadProjection: () => setProjectionRequest(count => count + 1),

    /** Reads the assembly's open draft from Fabric again, after reopening it failed (§4.3 rule 6). */
    reopenDraft: () => setReopenRequest(count => count + 1),

    /**
     * Compiles through Fabric with the planner's policy, pinning the response to the session, revision and policy sent.
     * Only a response this request produced is pinned (§4.3 rule 6): starting clears the earlier result, and a failure
     * shows as the state's `lastError`, including retries with signing at an unchanged revision.
     */
    compile: () => run(async () => {
      if (state?.status !== "READY") return;
      // A failed signed retry at the same revision must not keep presenting the previous unsigned response.
      setCompileResult(undefined);
      const session = state.session;
      const policy = deploymentPolicy;
      const next = await compileDraftWorkspace(client, state, { sign, deploymentPolicy: policy });
      setState(next);
      const produced = compileResponseProducedBy(state, next);
      // A successful compile is about the record it appended; a refused one about the record that was current then.
      if (produced) {
        setCompileResult(pin(session, policy, produced,
          produced.status === "COMPILED" ? produced.compileRecord.contractHash : currentCompileRecord(session)));
      }
    }),

    /**
     * Compares a past compile record with the current one through Fabric (LLD-fabric-studio-api, Contract diff and
     * verification), sending the planner's policy for Fabric to check; Studio never hashes it. Fabric answers whether
     * the comparison is current; the answer is also pinned to the session, revision and policy sent, so an edit after
     * it makes it out of date here too (§4.3 rule 6). A failed request pins nothing and shows as the command error.
     */
    diffContract: (baseRevision: number) => run(async () => {
      if (state?.status !== "READY") return;
      if (!client.loadContractDiff) throw new Error("This client cannot compare compile records.");
      const session = state.session;
      const policy = deploymentPolicy;
      const response = await client.loadContractDiff({
        tenantId: session.tenantId, assemblyId: session.assemblyId, sessionId: session.sessionId, baseRevision,
        deploymentPolicy: policy
      });
      // Pinned to the record Fabric compared against, so a later compile, even at this revision, makes it out of date.
      setContractDiff(pin(session, policy, response,
        response.target && !response.historical ? response.target.contractHash : currentCompileRecord(session)));
    }),

    /**
     * Verifies the current compile's signed contract through Fabric with its configured trust keys, pinned like the
     * contract diff. An unsigned compile, or a Fabric without trust keys, answers with its absent reason.
     */
    verifyContract: () => run(async () => {
      if (state?.status !== "READY") return;
      if (!client.verifyContract) throw new Error("This client cannot verify compiled contracts.");
      const session = state.session;
      const policy = deploymentPolicy;
      const response = await client.verifyContract({
        tenantId: session.tenantId, assemblyId: session.assemblyId, sessionId: session.sessionId,
        deploymentPolicy: policy
      });
      // Pinned to the record Fabric verified, so a recompile, signed or unsigned, makes it out of date.
      setVerification(pin(session, policy, response,
        response.provenance && !response.historical ? response.provenance.contractHash : currentCompileRecord(session)));
    }),

    /** Resolves deployment shapes through Fabric, pinning the response to the session, revision and policy sent. */
    resolveDeployment: () => run(async () => {
      if (state?.status !== "READY") return;
      const session = state.session;
      const policy = deploymentPolicy;
      try {
        setDeployment(pin(session, policy, await resolveDeploymentForDraft(client, state, planner)));
        setDeploymentError(undefined);
      } catch (error) {
        setDeploymentError(message(error));
      }
    }),

    /** Saves the draft with a deployment target and shape through Fabric. */
    saveDraft: (deploymentTarget: string, deploymentShape: DeploymentShape) => run(async () => {
      if (!client.saveDraft) throw new Error("This client cannot save drafts.");
      const response = await client.saveDraft({
        tenantId, assemblyId, targetApplicationName: assembly?.targetApplicationName ?? assemblyId, needsId: readySession?.needsId ?? "",
        deploymentTarget, deploymentShape,
        ...(readySession?.currentCandidateId === undefined ? {} : { currentCandidateId: readySession.currentCandidateId }),
        sceneRevision: readySession?.sceneRevision ?? 0
      });
      setAssembly(response.assembly);
      setStatus(`Draft ${response.status.toLowerCase()} for ${response.assembly.defaultDeploymentTarget} using ${response.assembly.deploymentShape}.`);
    }),

    /** Downloads Fabric's assembly snapshot. */
    saveSnapshot: () => run(async () => {
      if (!client.saveAssemblySnapshot) throw new Error("This client cannot save assembly snapshots.");
      const snapshot = await client.saveAssemblySnapshot({ tenantId, assemblyId });
      downloadJson(`assembly-${safeFilePart(snapshot.tenantId)}-${safeFilePart(snapshot.assemblyId)}.json`, snapshot);
      setStatus(`Assembly snapshot saved for ${snapshot.assemblyId}.`);
    }),

    /** Loads an assembly snapshot through Fabric; returns Fabric's layout for the workbench to restore. */
    loadSnapshot: (file: File, applyLayout: (layout: StudioAssemblySnapshot["layout"]) => void) => run(async () => {
      if (!client.loadAssemblySnapshot) throw new Error("This client cannot load assembly snapshots.");
      const input = JSON.parse(await file.text()) as StudioAssemblySnapshot;
      const snapshot = await client.loadAssemblySnapshot({ tenantId, assemblyId, snapshot: input });
      // The open session is replaced: no compile or resolution of the previous one may survive (§4.3 rule 6).
      clearDerivedResults();
      applyLayout(snapshot.layout);
      // Fabric removes the assembly's existing sessions on import, so a snapshot without one leaves no open session:
      // the removed session and its inventory are cleared, and no command can target it (§4.3 rule 6).
      // The open draft is the one Fabric names after the import (LLD-fabric-studio-api, The open draft).
      const openDraft = snapshot.assembly?.currentSessionId ?? "";
      const session = snapshot.sessions.find(candidate => candidate.sessionId === openDraft);
      if (session) {
        setState({ status: "READY", session, history: createIntentHistory(session.sceneRevision) });
        setDraftComponents(draftComponentsFromSession(session));
      } else {
        setState(undefined);
        setDraftComponents([]);
      }
      clearPreview();
      onSelect(substrateSelection);
      setStatus(`Assembly snapshot loaded for ${snapshot.assemblyId}.`);
    }),

    /** Folds an accepted authoring proposal's deployment policy into the planner; applies no intent. */
    applyAuthoringPolicy: (proposal: { readonly deploymentPolicy?: DeploymentPolicyDraft }) => {
      const policy = proposal.deploymentPolicy;
      if (!policy) return;
      setPlanner(current => ({
        ...current,
        preferredShapes: policy.preferredShapes,
        disallowedShapes: policy.disallowedShapes,
        requireIsolationForCapabilityPatterns: policy.requireIsolationForCapabilityPatterns,
        runtime: policy.runtime
      }));
    },

    /** Mirrors the authoring intents Fabric accepted into the inventory. */
    applyAuthoringInventory: (proposal: AuthoringProposal, appliedIntentCount: number) => {
      setDraftComponents(current => replayDraftInventoryIntents(current ?? [], proposal.intents.slice(0, appliedIntentCount)));
    },

    /** Chooses the deployment environment the emit plan is previewed for; undefined chooses none (§5.5). */
    chooseEnvironment: (name: string | undefined) => setEnvironment(name),

    /**
     * Saves an environment through Fabric, which checks it, and lists the tenant's environments again. Returns what the
     * save came to: saved, Fabric's problems by field path, a revision conflict, or a failure.
     */
    saveEnvironment: async (request: SaveDeploymentEnvironmentRequest): Promise<EnvironmentOutcome> => {
      if (!client.saveEnvironment) return { status: "FAILED", message: "this Studio client cannot save deployment environments" };
      try {
        const saved = await client.saveEnvironment({ ...request, tenantId });
        setEnvironmentsRequest(current => current + 1);
        return { status: "SAVED", environment: saved };
      } catch (error) {
        return environmentOutcome(error);
      }
    },

    /** Deletes an environment through Fabric at the revision the editor holds, and lists the environments again. */
    deleteEnvironment: async (name: string, expectedRevision: number): Promise<EnvironmentOutcome> => {
      if (!client.deleteEnvironment) return { status: "FAILED", message: "this Studio client cannot delete deployment environments" };
      try {
        await client.deleteEnvironment({ tenantId, name, expectedRevision });
        setEnvironmentsRequest(current => current + 1);
        return { status: "SAVED" };
      } catch (error) {
        return environmentOutcome(error);
      }
    },

    /** Lists the tenant's environments again, for example after a conflict. */
    reloadEnvironments: () => setEnvironmentsRequest(current => current + 1),

    /** Seeds the authoring panel with one action context; the panel asks before proposing intents. */
    ask: (seed: Omit<AuthoringPromptSeed, "id">) => {
      seedCounter.current += 1;
      setAuthoringSeed({ ...seed, id: seedCounter.current });
    }
  };

  const data: WorkbenchData = {
    ...(readySession ? { session: readySession } : {}),
    ...(displayProjection ? { projection: displayProjection } : {}),
    ...(projectionView.error ? { projectionError: projectionView.error } : {}),
    ...(projectionView.outOfDate ? { projectionOutOfDate: projectionView.outOfDate } : {}),
    ...(reopen ? { reopen } : {}),
    ...(compileResult ? { compile: compileResult } : {}),
    ...(contractDiff ? { contractDiff } : {}),
    ...(verification ? { verification } : {}),
    views,
    viewErrors,
    overlays,
    overlayErrors,
    ...(environments ? { environments } : {}),
    ...(environmentsError ? { environmentsError } : {}),
    ...(environment !== undefined ? { environment } : {}),
    ...(emitPlan ? { emitPlan } : {}),
    ...(emitPlanError ? { emitPlanError } : {}),
    ...(deployment ? { deployment } : {}),
    ...(deploymentError ? { deploymentError } : {}),
    deploymentPolicy,
    ...(assembly ? { assembly } : {}),
    signingRequested: sign
  };

  return {
    tenantId, assemblyId, busy, state, readySession, data, secretClient: client,
    catalog: { entries: catalog, files: catalogFiles, selectedFileId: selectedCatalogFileId, error: catalogError, knownIds: knownCatalogEntryIds, baseCatalogHash },
    selectCatalogFile: setSelectedCatalogFileId,
    draftComponents,
    replacement: { candidates: replacementCandidates, error: replacementError, selectedEntryId: replacementEntryId, select: setReplacementEntryId },
    preview, planner, setPlanner, sign, setSign, syncError, status, commandError, authoringSeed, commands, multiAddOutcome,
    /** Adopts a state the authoring panel produced by applying Fabric-validated intents itself. */
    adoptState: setState
  };
}

/** The type the workbench regions read. */
export type WorkbenchComposition = ReturnType<typeof useWorkbenchComposition>;

/** A failed call's words for the workbench: Fabric's reason when it gave one ({@link studioErrorMessage}). */
function message(error: unknown): string {
  return studioErrorMessage(error);
}
