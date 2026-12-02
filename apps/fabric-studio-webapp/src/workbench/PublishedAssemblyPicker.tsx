import { useEffect, useRef, useState } from "react";
import type { PublishedAssembly, ReleaseOrigin } from "@unfurl/fabric-validation-client";
import type { WorkbenchClient } from "./useWorkbenchComposition.js";

/** Adapter: opens a verified published source as a new draft; navigation occurs only after Fabric commits the fork. */
export function PublishedAssemblyPicker({ client, tenantId, assemblyId, onOpen }: {
  readonly client: WorkbenchClient; readonly tenantId: string; readonly assemblyId: string;
  readonly onOpen: (tenant: string, assembly: string) => void;
}) {
  const [releases, setReleases] = useState<readonly PublishedAssembly[]>([]);
  const [releaseId, setReleaseId] = useState("");
  const [destination, setDestination] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [origin, setOrigin] = useState<ReleaseOrigin>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const scopeEpoch = useRef(0);
  const [retry, setRetry] = useState(0);
  // Scope each read to the current tenant/assembly and discard late answers after navigation.
  useEffect(() => {
    let cancelled = false;
    scopeEpoch.current++;
    setReleases([]); setOrigin(undefined); setError(undefined); setReleaseId(""); setLoading(true); setBusy(false);
    if (!client.listPublishedAssemblies) { setLoading(false); setError("This Studio client does not support published assemblies."); }
    void client.listPublishedAssemblies?.({ tenantId }).then(items => {
      if (!cancelled) { setReleases(validatedReleases(items)); setLoading(false); }
    }).catch(reason => { if (!cancelled) { setError(String(reason)); setLoading(false); } });
    void client.loadReleaseOrigin?.({ tenantId, assemblyId }).then(value => {
      if (!cancelled) setOrigin(value);
    }).catch(reason => { if (!cancelled) setError(String(reason)); });
    return () => { cancelled = true; scopeEpoch.current++; };
  }, [client, tenantId, assemblyId, retry]);

  /** Command: Fabric verifies and commits atomically; a refusal leaves the current workspace in place. */
  async function fork() {
    if (!client.forkPublishedAssembly || busy) return;
    const epoch = scopeEpoch.current;
    setBusy(true); setError(undefined);
    try {
      await client.forkPublishedAssembly({ tenantId, assemblyId: destination.trim(), releaseId, displayName: displayName.trim() });
      if (scopeEpoch.current === epoch) onOpen(tenantId, destination.trim());
    } catch (reason) { if (scopeEpoch.current === epoch) setError(String(reason)); }
    finally { if (scopeEpoch.current === epoch) setBusy(false); }
  }
  return <section className="catalog-group published-assemblies" aria-label="Published assemblies">
    <h3>Published assemblies</h3>
    {origin?.uri && <p className="live-data-notice">Based on {origin.uri} {origin.version}. Compile and sign this draft again.</p>}
    {origin?.definitionYaml && <details><summary>Released source</summary>
      <pre>{origin.definitionYaml}</pre><pre>{origin.needsYaml}</pre>
    </details>}
    {error && <p role="alert" className="studio-error">{error}</p>}
    <button type="button" className="secondary" disabled={busy || loading} onClick={() => setRetry(value => value + 1)}>Refresh releases</button>
    {loading ? <p className="live-data-notice">Loading verified releases&hellip;</p> : error && releases.length === 0 ? null : releases.length === 0 ? <p className="live-data-notice">No published releases are configured for this tenant.</p> : <>
      <label>Published release<select value={releaseId} disabled={busy} onChange={event => setReleaseId(event.target.value)}>
        <option value="">Choose a release</option>
        {releases.map(item => <option key={item.id} value={item.id}>{item.uri} {item.version} ({item.family}, {item.profile})</option>)}
      </select></label>
      <label>New assembly id<input value={destination} disabled={busy} onChange={event => setDestination(event.target.value)} /></label>
      <label>Draft name<input value={displayName} disabled={busy} onChange={event => setDisplayName(event.target.value)} /></label>
      <button type="button" disabled={busy || !releaseId || !destination.trim()} onClick={() => void fork()}>Create editable draft</button>
    </>}
  </section>;
}

/** Boundary guard: static client types cannot establish the shape of a network or fixture response. */
export function validatedReleases(value: unknown): readonly PublishedAssembly[] {
  const fields = ["id", "uri", "version", "family", "profile"] as const;
  if (!Array.isArray(value) || value.some(item => !item || typeof item !== "object"
      || fields.some(field => typeof item[field] !== "string" || item[field].trim() === ""))) {
    throw new Error("Published assemblies response must be a list of valid release metadata.");
  }
  if (new Set(value.map(item => item.id)).size !== value.length) throw new Error("Published assemblies response contains duplicate release ids.");
  return value;
}
