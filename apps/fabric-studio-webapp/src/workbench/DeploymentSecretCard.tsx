import { useEffect, useRef, useState } from "react";
import { isDeploymentSecretKey, studioErrorMessage, type EmitPlanSecretRequest, type StudioDeploymentSecretStatus,
  type StudioFabricClient } from "@unfurl/fabric-validation-client";
import { secretDelivery } from "./overlays.js";

type SecretClient = Pick<StudioFabricClient, "getDeploymentSecrets" | "saveDeploymentSecret" | "removeDeploymentSecret">;
type Request = EmitPlanSecretRequest;

/**
 * Adapter: displays only the requested keys (a launcher variable name or a `secret://` reference, HLD-E3 §5) and write-only
 * password fields; scope identity remounts all secret inputs. On local-compose every request is served by Studio's store
 * (the only store Fabric accepts there in HLD-E3's first slice); other targets keep their secrets in their own store.
 */
export function DeploymentSecretCard(props: { readonly client: SecretClient; readonly tenantId: string; readonly environment: string;
  readonly requests: readonly Request[]; readonly targetKind: string }) {
  if (props.requests.length === 0) return null;
  if (props.targetKind !== "local-compose") return <p>Deployment secrets for this target are managed by its operator.</p>;
  return <SecretEditor {...props} key={JSON.stringify([props.tenantId, props.environment, props.requests.map(request => request.reference).sort()])} />;
}

/** Scoped Facade: reads availability, revision-checks writes, and discards late responses without retaining plaintext. */
function SecretEditor({ client, tenantId, environment, requests }: { readonly client: SecretClient; readonly tenantId: string;
  readonly environment: string; readonly requests: readonly Request[] }) {
  const [status, setStatus] = useState<StudioDeploymentSecretStatus>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const epoch = useRef(0);
  useEffect(() => {
    const asked = ++epoch.current;
    setStatus(undefined); setError(undefined); setBusy(true);
    if (!client.getDeploymentSecrets) { setError("This client cannot configure deployment secrets."); setBusy(false); return; }
    void client.getDeploymentSecrets({ tenantId, environment }).then(value => { if (asked === epoch.current) setStatus(checkedStatus(value)); })
      .catch(failure => { if (asked === epoch.current) setError(studioErrorMessage(failure)); })
      .finally(() => { if (asked === epoch.current) setBusy(false); });
    return () => { ++epoch.current; };
  }, [client, tenantId, environment, reload]);

  /** Command Adapter: never reads a saved value back and drops stale tokens after conflict until explicit refresh. */
  async function change(name: string, value?: string) {
    if (!status) return;
    const asked = epoch.current;
    setBusy(true); setError(undefined);
    try {
      const scope = { tenantId, environment, name, expectedRevision: status.revision };
      let response: StudioDeploymentSecretStatus;
      if (value === undefined) {
        if (!client.removeDeploymentSecret) throw new Error("Secret removal is unavailable.");
        response = await client.removeDeploymentSecret(scope);
      } else {
        if (!client.saveDeploymentSecret) throw new Error("Secret provisioning is unavailable.");
        response = await client.saveDeploymentSecret({ ...scope, value });
      }
      if (asked === epoch.current) setStatus(checkedStatus(response));
    } catch (failure) {
      if (asked === epoch.current) { setError(studioErrorMessage(failure)); setStatus(undefined); }
    } finally { if (asked === epoch.current) setBusy(false); }
  }

  const unique = [...new Map(requests.map(request => [request.reference, request])).values()];
  return <section className="inspector-card" aria-label="Configure deployment secrets">
    <h3>Configure deployment secrets</h3>
    <p>Values are stored encrypted on Fabric for this tenant and environment. They are never displayed or included in contracts or previews. Saving does not start or restart a deployment.</p>
    <p>For an existing installation, supply its existing encryption key.</p>
    {busy && <p role="status">Updating secret settings…</p>}
    {error && <p className="studio-error" role="alert">{error}</p>}
    {unique.map(request => <SecretInput key={`${request.reference}:${reload}`} request={request}
      configured={status ? status.configuredNames.includes(request.reference) : undefined}
      disabled={busy || !status} onSave={value => change(request.reference, value)} onRemove={() => change(request.reference)} />)}
    <button type="button" disabled={busy} onClick={() => setReload(value => value + 1)}>Refresh secret status</button>
    <p>Deploy to environment uses these saved values for this tenant and environment. Saving does not start or restart the workload.</p>
  </section>;
}

/** Response guard: malformed metadata becomes a visible error rather than a render crash or retained arbitrary fields. */
function checkedStatus(value: unknown): StudioDeploymentSecretStatus {
  if (value === null || typeof value !== "object") throw new Error("Fabric returned invalid deployment secret metadata.");
  const status = value as Partial<StudioDeploymentSecretStatus>;
  if (typeof status.revision !== "string" || !Array.isArray(status.configuredNames)
      || !status.configuredNames.every(name => typeof name === "string" && isDeploymentSecretKey(name)))
    throw new Error("Fabric returned invalid deployment secret metadata.");
  return { revision: status.revision, configuredNames: [...status.configuredNames] };
}

/** Write-only form: plaintext lives only in this input until submission and is cleared before the network request. */
function SecretInput({ request, configured, disabled, onSave, onRemove }: { readonly request: Request; readonly configured: boolean | undefined;
  readonly disabled: boolean; readonly onSave: (value: string) => Promise<void>; readonly onRemove: () => Promise<void> }) {
  const [value, setValue] = useState("");
  return <form autoComplete="off" onSubmit={event => { event.preventDefault(); if (disabled || value.length === 0) return;
    const submitted = value; setValue(""); void onSave(submitted); }}>
    <label><code style={{ overflowWrap: "anywhere" }}>{request.reference}</code>
      <input type="password" autoComplete="new-password" aria-label={`Value for ${request.reference}`} value={value}
        disabled={disabled} maxLength={16384} onChange={event => setValue(event.target.value)} /></label>
    <p><small>{secretDelivery(request)}</small></p>
    <p>{configured === undefined ? "Status unavailable" : configured ? "Configured — value hidden" : "Not configured"}</p>
    <button type="submit" disabled={disabled || value.length === 0}>Save value</button>
    <button type="button" disabled={disabled || !configured} onClick={() => void onRemove()}>Remove value</button>
  </form>;
}
