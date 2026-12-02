import { useEffect, useRef, useState } from "react";
import { studioErrorMessage, type StudioDeploymentSecretStatus, type StudioFabricClient } from "@unfurl/fabric-validation-client";

type SecretClient = Pick<StudioFabricClient, "getDeploymentSecrets" | "saveDeploymentSecret" | "removeDeploymentSecret">;
type Request = { readonly name: string; readonly boundComponentId: string; readonly targetStoreHint: string };

/** Adapter: displays only requested names and write-only password fields; scope identity remounts all secret inputs. */
export function DeploymentSecretCard(props: { readonly client: SecretClient; readonly tenantId: string; readonly environment: string;
  readonly requests: readonly Request[]; readonly targetKind: string }) {
  if (props.requests.length === 0) return null;
  if (props.targetKind !== "local-compose") return <p>Deployment secrets for this target are managed by its operator.</p>;
  return <SecretEditor {...props} key={JSON.stringify([props.tenantId, props.environment, props.requests.map(request => request.name).sort()])} />;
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

  const unique = [...new Map(requests.map(request => [request.name, request])).values()];
  return <section className="inspector-card" aria-label="Configure deployment secrets">
    <h3>Configure deployment secrets</h3>
    <p>Values are stored encrypted on Fabric for this tenant and environment. They are never displayed or included in contracts or previews. Saving does not start or restart a deployment.</p>
    <p>For an existing installation, supply its existing encryption key.</p>
    {busy && <p role="status">Updating secret settings…</p>}
    {error && <p className="studio-error" role="alert">{error}</p>}
    {unique.map(request => request.targetStoreHint === "local-compose-env"
      ? <SecretInput key={`${request.name}:${reload}`} request={request} configured={status ? status.configuredNames.includes(request.name) : undefined}
          disabled={busy || !status} onSave={value => change(request.name, value)} onRemove={() => change(request.name)} />
      : <p key={request.name}>{request.name}: configure through the {request.targetStoreHint} operator store.</p>)}
    <button type="button" disabled={busy} onClick={() => setReload(value => value + 1)}>Refresh secret status</button>
    <p>Deploy to environment uses these saved values for this tenant and environment. Saving does not start or restart the workload.</p>
  </section>;
}

/** Response guard: malformed metadata becomes a visible error rather than a render crash or retained arbitrary fields. */
function checkedStatus(value: unknown): StudioDeploymentSecretStatus {
  if (value === null || typeof value !== "object") throw new Error("Fabric returned invalid deployment secret metadata.");
  const status = value as Partial<StudioDeploymentSecretStatus>;
  if (typeof status.revision !== "string" || !Array.isArray(status.configuredNames)
      || !status.configuredNames.every(name => typeof name === "string" && /^[A-Z_][A-Z0-9_]{0,127}$/.test(name)))
    throw new Error("Fabric returned invalid deployment secret metadata.");
  return { revision: status.revision, configuredNames: [...status.configuredNames] };
}

/** Write-only form: plaintext lives only in this input until submission and is cleared before the network request. */
function SecretInput({ request, configured, disabled, onSave, onRemove }: { readonly request: Request; readonly configured: boolean | undefined;
  readonly disabled: boolean; readonly onSave: (value: string) => Promise<void>; readonly onRemove: () => Promise<void> }) {
  const [value, setValue] = useState("");
  return <form autoComplete="off" onSubmit={event => { event.preventDefault(); if (disabled || value.length === 0) return;
    const submitted = value; setValue(""); void onSave(submitted); }}>
    <label><code style={{ overflowWrap: "anywhere" }}>{request.name}</code>
      <input type="password" autoComplete="new-password" aria-label={`Value for ${request.name}`} value={value}
        disabled={disabled} maxLength={16384} onChange={event => setValue(event.target.value)} /></label>
    <p>{configured === undefined ? "Status unavailable" : configured ? "Configured — value hidden" : "Not configured"}</p>
    <button type="submit" disabled={disabled || value.length === 0}>Save value</button>
    <button type="button" disabled={disabled || !configured} onClick={() => void onRemove()}>Remove value</button>
  </form>;
}
