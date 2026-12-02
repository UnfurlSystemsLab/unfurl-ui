import { useEffect, useRef, useState } from "react";
import type { StudioFabricClient, StudioSigningKeyStatus } from "@unfurl/fabric-validation-client";
import { studioErrorMessage } from "@unfurl/fabric-validation-client";

type SigningClient = Pick<StudioFabricClient, "getSigningKey" | "generateSigningKey" | "trustSigningKey">;

/** Adapter: provisions a Fabric-held tenant key and separately approves its public fingerprint; never handles secrets. */
export function SigningKeyCard({ client, tenantId }: { readonly client: SigningClient; readonly tenantId: string }) {
  const [status, setStatus] = useState<StudioSigningKeyStatus>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const epoch = useRef(0);
  useEffect(() => {
    const asked = ++epoch.current;
    setStatus(undefined); setError(undefined); setBusy(true);
    if (!client.getSigningKey) {
      setError("Signing setup is unavailable from this Fabric client."); setBusy(false);
      return;
    }
    void client.getSigningKey({ tenantId }).then(value => {
      if (asked === epoch.current) setStatus(value);
    }).catch(failure => {
      if (asked === epoch.current) setError(studioErrorMessage(failure));
    }).finally(() => { if (asked === epoch.current) setBusy(false); });
    return () => { ++epoch.current; };
  }, [client, tenantId, reload]);

  /** Command adapter: ignores late results after unmount/scope changes and displays Fabric's explicit refusal. */
  async function change(action: "generate" | "trust") {
    const asked = epoch.current;
    setBusy(true); setError(undefined);
    try {
      let value: StudioSigningKeyStatus;
      if (action === "generate") {
        if (!client.generateSigningKey) throw new Error("Signing key generation is unavailable.");
        value = await client.generateSigningKey({ tenantId });
      } else {
        if (!client.trustSigningKey || !status) throw new Error("Signing key trust approval is unavailable.");
        value = await client.trustSigningKey({ tenantId, fingerprint: status.fingerprint });
      }
      if (asked === epoch.current) setStatus(value);
    } catch (failure) {
      if (asked === epoch.current) setError(studioErrorMessage(failure));
    } finally { if (asked === epoch.current) setBusy(false); }
  }

  return <section className="inspector-card" aria-label="Signing key">
    <h3>Signing key</h3>
    {busy && <p role="status">Loading signing setup…</p>}
    {error && <p role="alert" className="studio-error">{error}</p>}
    {status && <>
      <p>{status.configured ? `Configured (${status.source === "OPERATOR" ? "operator managed" : "tenant key"})` : "No signing key configured."}</p>
      {status.configured ? <>
        <p>Public fingerprint: <code style={{ overflowWrap: "anywhere" }}>{status.fingerprint}</code></p>
        <a download={`fabric-${tenantId}-public.pem`} href={`data:application/x-pem-file;charset=utf-8,${encodeURIComponent(status.publicKeyPem)}`}>Download public key</a>
        {status.source === "TENANT" && !status.trustManagedByOperator && <>
          <p>{status.trusted ? "Public key approved for verification and emit." : "This public key has not been approved for verification and emit."}</p>
          {!status.trusted && <button type="button" disabled={busy} onClick={() => void change("trust")}>Trust this public key</button>}
        </>}
        {status.source === "TENANT" && status.trustManagedByOperator && <p>Verification trust is operator managed. Download this public key and ask the operator to approve it in the configured trust directory.</p>}
        {status.source === "OPERATOR" && <p>The operator manages this identity and its verification trust.</p>}
      </> : <>
        <p>Generate a key on Fabric. Its private key stays on the server and persists across restarts.</p>
        <button type="button" disabled={busy} onClick={() => void change("generate")}>Generate signing key</button>
      </>}
      {status.configured && <p>Tick Request signed compile, then click Compile &amp; Validate to sign the current draft.</p>}
    </>}
    <button type="button" className="secondary" disabled={busy} onClick={() => setReload(value => value + 1)}>Refresh signing setup</button>
  </section>;
}
