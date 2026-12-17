import { useEffect, useRef, useState } from "react";
import { studioErrorMessage, type EmitPlanResponse, type StudioDeploymentOperation, type StudioFabricClient, type DeploymentPolicyDraft } from "@unfurl/fabric-validation-client";
import { SeedStateList, isSeedObservation } from "./ConfigurationExports.js";

type Client = Pick<StudioFabricClient, "deploymentCapabilities" | "deploymentHistory" | "deploySession" | "deploymentAction" | "reconcileDeployment">;

/** Facade: executes the selected target's advertised apply and polls durable history; never invents runtime health. */
export function DeploymentExecutionCard({ client, tenantId, assemblyId, plan, policy, environment: explicitEnvironment, environmentHash: explicitHash }: {
  readonly client: Client; readonly tenantId: string; readonly assemblyId: string; readonly plan?: EmitPlanResponse | undefined; readonly environment?: string; readonly environmentHash?: string | undefined;
  readonly policy?: DeploymentPolicyDraft;
}) {
  const environment = explicitEnvironment ?? plan?.environment ?? "";
  const environmentHash = explicitHash ?? plan?.environmentSha256;
  const [sourceId, setSourceId] = useState("");
  const [recoveryReason, setRecoveryReason] = useState("");
  const [acknowledgeEffects, setAcknowledgeEffects] = useState(false);
  const [confirmation, setConfirmation] = useState<string>();
  const actionIdentity = useRef<{ action: string; source: string; id: string }>();
  const [capabilities, setCapabilities] = useState<Awaited<ReturnType<NonNullable<Client["deploymentCapabilities"]>>>>();
  const [operations, setOperations] = useState<readonly StudioDeploymentOperation[]>([]);
  const [error, setError] = useState<string>();
  const [queryError, setQueryError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const operationId = useRef<string>();
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!client.deploymentCapabilities || !client.deploymentHistory) return;
    /** Query adapter: polls only this mounted scope and refuses malformed read models. */
    async function refresh() {
      try {
        const scope = { tenantId, environment };
        const [next, history] = await Promise.all([client.deploymentCapabilities!(scope), client.deploymentHistory!(scope)]);
        if (!next || typeof next.availability?.available !== "boolean" || typeof next.availability.message !== "string"
          || (next.descriptor && !Array.isArray(next.descriptor.actions))
          || !Array.isArray(history) || history.some(item => typeof item.id !== "string" || typeof item.status !== "string" || typeof item.message !== "string" || typeof item.contractHash !== "string"))
          throw new Error("Deployment status response is invalid");
        if (!cancelled) { setCapabilities(next); setOperations(history); setQueryError(undefined); }
      } catch (failure) { if (!cancelled) { setCapabilities(undefined); setQueryError(studioErrorMessage(failure)); } }
      finally { if (!cancelled) timer = setTimeout(() => { void refresh(); }, 5000); }
    }
    void refresh();
    return () => { cancelled = true; if (timer !== undefined) clearTimeout(timer); };
  }, [client, tenantId, environment, reload]);

  /** Command adapter: pins both preview snapshots; click starts a real deployment and does not run tests automatically. */
  async function deploy() {
    if (!client.deploySession || !plan?.available || !plan.provenance || !plan.environmentSha256) return;
    setBusy(true); setError(undefined);
    try {
      const accepted = await client.deploySession({ tenantId, assemblyId, sessionId: plan.sessionId, environment,
        operationId: operationId.current ?? (operationId.current = crypto.randomUUID()), contractHash: plan.provenance.contractHash,
        environmentHash: plan.environmentSha256, ...(policy ? { deploymentPolicy: policy } : {}) });
      if (!accepted || accepted.id !== operationId.current) throw new Error("Deployment acceptance could not be confirmed; refresh operation history before retrying");
      operationId.current = undefined;
      setReload(value => value + 1);
    } catch (failure) { setError(studioErrorMessage(failure)); }
    finally { setBusy(false); }
  }
  /** Command adapter: pins source identity and retains an ambiguous action's UUID until acceptance can be confirmed. */
  async function perform(action: string) {
    const source = sources.find(item => item.id === (sourceId || sources[0]?.id));
    if (!source || !environmentHash || !client.deploymentAction) return;
    setBusy(true); setError(undefined); setConfirmation(undefined);
    try {
      const previous = actionIdentity.current;
      if (previous && (previous.action !== action || previous.source !== source.id)) throw new Error("Resolve the pending lifecycle request before starting another action");
      const identity = previous ?? (actionIdentity.current = { action, source: source.id, id: crypto.randomUUID() });
      const accepted = await client.deploymentAction({ tenantId, environment, sourceDeploymentId: source.id,
        environmentHash, operationId: identity.id, action });
      if (accepted.id !== identity.id) throw new Error("Lifecycle acceptance is uncertain; refresh history");
      actionIdentity.current = undefined; setReload(value => value + 1);
    } catch (failure) { setError(studioErrorMessage(failure)); }
    finally { setBusy(false); }
  }
  /** Recovery adapter: explicit operator acknowledgment never replays an uncertain deployment or asserts rollback. */
  async function reconcile(id: string) {
    if (!client.reconcileDeployment || !recoveryReason.trim() || !acknowledgeEffects) return;
    setBusy(true); setError(undefined);
    try {
      await client.reconcileDeployment({ tenantId, environment, operationId: id, acknowledgeEffects, reason: recoveryReason });
      actionIdentity.current = undefined; operationId.current = undefined;
      setRecoveryReason(""); setAcknowledgeEffects(false); setReload(value => value + 1);
    } catch (failure) { setError(studioErrorMessage(failure)); }
    finally { setBusy(false); }
  }
  const sources = operations.filter(operation => (operation.action ?? "APPLY") === "APPLY" && !["QUEUED", "RUNNING"].includes(operation.status));
  const running = operations.some(operation => operation.status === "RUNNING" || operation.status === "QUEUED" || (operation.status === "UNKNOWN" && !["INSPECT", "VALIDATE"].includes(operation.action ?? "APPLY")));
  const canApply = client.deploySession && capabilities?.availability.available && capabilities.descriptor?.actions.includes("APPLY");
  return <section className="inspector-card" aria-label="Deployment execution">
    <h2>Deployment</h2>
    {!client.deploymentCapabilities ? <p>This API does not expose deployment execution.</p>
      : <p>{capabilities?.availability.message ?? "Checking execution host…"}</p>}
    {error && <p className="studio-error" role="alert">{error}</p>}
    {queryError && <p className="studio-error" role="alert">{queryError}</p>}
    <p>Deploy applies the current signed assembly to this environment. Apply completion does not establish application health.</p>
    <button type="button" disabled={!canApply || !plan?.available || busy || running} onClick={() => { void deploy(); }}>Deploy to environment</button>
    {client.deploymentAction && sources.length > 0 && <fieldset disabled={busy}>
      <legend>Deployed resources</legend>
      <label>Source deployment<select value={sourceId || sources[0]?.id} onChange={event => { setSourceId(event.target.value); setConfirmation(undefined); }}>
        {sources.map(source => <option key={source.id} value={source.id}>{source.id.slice(0, 8)} &middot; {source.status} &middot; {source.contractHash.slice(0, 12)}</option>)}
      </select></label>
      {[['VALIDATE', 'Validate deployment'], ['INSPECT', 'Inspect live resources'], ['STOP', 'Stop deployment'], ['RESUME', 'Resume deployment'], ['REMOVE', 'Remove deployment']].map(([action, label]) =>
        capabilities?.descriptor?.actions.includes(action!) && <button type="button" key={action} className="secondary"
          disabled={!capabilities.availability.available || !environmentHash || operations.some(item => ['RUNNING', 'QUEUED'].includes(item.status)) || (running && !['INSPECT', 'VALIDATE'].includes(action!))}
          onClick={() => ['STOP', 'REMOVE'].includes(action!) ? setConfirmation(action) : void perform(action!)}>{label}</button>)}
      {confirmation && <div role="alert"><p>{confirmation === 'REMOVE' ? 'Remove the owned workloads, Services and ConfigMaps? Namespace, Secrets and persistent data are retained.' : 'Stop the owned workloads by scaling them to zero?'}</p>
        <button type="button" onClick={() => void perform(confirmation)}>Confirm {confirmation === 'REMOVE' ? 'removal' : 'stop'}</button>
        <button type="button" className="secondary" onClick={() => setConfirmation(undefined)}>Cancel</button></div>}
    </fieldset>}
    <button type="button" className="secondary" onClick={() => setReload(value => value + 1)}>Refresh deployment status</button>
    {client.reconcileDeployment && operations.some(item => item.status === "UNKNOWN") && <fieldset disabled={busy || operations.some(item => ["RUNNING", "QUEUED"].includes(item.status))}>
      <legend>Recover uncertain operation</legend>
      <p>Inspect target resources first. Acknowledgment releases the environment; it does not replay or undo effects.</p>
      <label>Recovery reason<input value={recoveryReason} maxLength={1000} onChange={event => setRecoveryReason(event.target.value)} /></label>
      <label><input type="checkbox" checked={acknowledgeEffects} onChange={event => setAcknowledgeEffects(event.target.checked)} />I acknowledge that uncertain effects may remain</label>
      {operations.filter(item => item.status === "UNKNOWN").map(item => <button key={item.id} type="button"
        disabled={!acknowledgeEffects || !recoveryReason.trim()} onClick={() => void reconcile(item.id)}>Acknowledge uncertainty {item.id.slice(0, 8)}</button>)}
    </fieldset>}
    {operations.length > 0 && <ul aria-label="Deployment operations">{operations.map(operation => <li key={operation.id}>
      <strong>{operation.action ?? "APPLY"} {operation.status}</strong>: {operation.message}<br />Contract {operation.contractHash.slice(0, 12)}
      {operation.observations && Object.keys(operation.observations).some(key => !isSeedObservation(key)) && <ul aria-label="Startup observations">
        {Object.entries(operation.observations).filter(([resource]) => !isSeedObservation(resource))
          .map(([resource, state]) => <li key={resource}>{resource}: {state}</li>)}
      </ul>}
      <SeedStateList observations={operation.observations} />
    </li>)}</ul>}
  </section>;
}
