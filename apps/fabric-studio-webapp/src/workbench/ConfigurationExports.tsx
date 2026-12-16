import { useEffect, useRef, useState } from "react";
import { StudioApiError, studioErrorMessage, type StudioConfigurationExportComponent, type StudioConfigurationExportRecord,
  type StudioDeploymentOperation, type StudioEnvironmentProblem, type StudioFabricClient } from "@unfurl/fabric-validation-client";

/**
 * Studio's authored configuration export (LLD-studio-viewpoints-and-perspectives, *Authored configuration export*;
 * unfurl-fabric HLD-authored-configuration-export). Studio adds no rule of its own: Fabric decides, and these views show
 * Fabric's codes and messages. They never show a file's content: records, observations and downloads carry digests and
 * the verified ZIP only.
 */

/** The target option an environment binds an export with: a runtime-input reference, materialized at emit. */
export const CONFIGURATION_OPTION = "runtimeInput.configurationPath";
const REFERENCE = /^sha256:[a-f0-9]{64}$/;
const ACTIVE = ["QUEUED", "RUNNING", "UNKNOWN"];

type ExportClient = Pick<StudioFabricClient, "deploymentHistory" | "startConfigurationExport">;
type ListClient = Pick<StudioFabricClient, "listConfigurationExports" | "downloadConfigurationExport">;

/** Guard: a record list as Fabric answers it; anything else is refused rather than half-rendered. */
export function readExportRecords(value: unknown): readonly StudioConfigurationExportRecord[] {
  if (!Array.isArray(value) || value.some(item => !item || !REFERENCE.test(item.reference) || typeof item.contractHash !== "string"
    || typeof item.source?.environment !== "string" || typeof item.source?.deploymentId !== "string"
    || !Array.isArray(item.components) || !Array.isArray(item.notExportable) || typeof item.createdAt !== "string")) {
    throw new Error("Configuration export list response is invalid");
  }
  return value as readonly StudioConfigurationExportRecord[];
}

/**
 * Parser: the component outcomes an export operation records (`configuration.components`, JSON text). Absent or
 * unreadable text gives no outcomes; the operation's code still says what happened.
 */
export function exportOutcomes(operation: StudioDeploymentOperation): readonly StudioConfigurationExportComponent[] {
  const text = operation.observations?.["configuration.components"];
  if (!text) return [];
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((item): item is StudioConfigurationExportComponent =>
      !!item && typeof item.claimUri === "string" && typeof item.state === "string") : [];
  } catch {
    return [];
  }
}

/** One component outcome in words: included with its files and short digest, not exportable, or Fabric's failure. */
function describeOutcome(outcome: StudioConfigurationExportComponent): string {
  const claim = `${outcome.claimUri}@${outcome.claimVersion}`;
  switch (outcome.state) {
    case "INCLUDED": return `${claim}: Included, ${outcome.files} file${outcome.files === 1 ? "" : "s"}, bundle ${outcome.bundleDigest?.slice(0, 12) ?? "unknown"}`;
    case "NOT_DECLARED": return `${claim}: Not exportable (this component does not declare authored configuration)`;
    default: return `${claim}: Failed ${outcome.code ?? ""}${outcome.detail ? `: ${outcome.detail}` : ""}`;
  }
}

/**
 * Command card: **Export authored configuration** from the environment's current successful deployment, next to
 * functional tests. The start keeps its `operationId` until Fabric confirms it, so a retry after an uncertain answer is
 * the same operation; a refusal (4xx) releases it. Each export shows its code, its reference when stored, and every
 * component's outcome; a failed export stored nothing.
 */
export function ConfigurationExportCard({ client, tenantId, environment }: {
  readonly client: ExportClient; readonly tenantId: string; readonly environment: string;
}) {
  const [history, setHistory] = useState<readonly StudioDeploymentOperation[]>([]);
  const [error, setError] = useState<string>();
  const [queryError, setQueryError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const pending = useRef<{ id: string; source: string }>();

  useEffect(() => {
    let stopped = false; let timer: ReturnType<typeof setTimeout> | undefined;
    /** Query Adapter: polls only the mounted tenant and environment; never overlaps or cancels accepted work. */
    async function refresh() {
      try {
        if (!client.deploymentHistory) return;
        const operations = await client.deploymentHistory({ tenantId, environment });
        if (!Array.isArray(operations) || operations.some(item => !item || typeof item.id !== "string" || typeof item.status !== "string"))
          throw new Error("Deployment history response is invalid");
        if (!stopped) {
          setHistory(operations); setQueryError(undefined);
          if (pending.current && operations.some(item => item.id === pending.current!.id)) pending.current = undefined;
        }
      } catch (failure) { if (!stopped) setQueryError(studioErrorMessage(failure)); }
      finally { if (!stopped) timer = setTimeout(() => { void refresh(); }, 3000); }
    }
    void refresh();
    return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); };
  }, [client, tenantId, environment, reload]);

  // Fabric exports only from the environment's current successful APPLY: the newest one in the history.
  const current = history.find(item => (item.action ?? "APPLY") === "APPLY" && item.status === "SUCCEEDED");
  const exports = history.filter(item => item.action === "CONFIGURATION_EXPORT");
  const running = history.some(item => ACTIVE.includes(item.status));

  /** Command Adapter: starts the export with a fresh operation ID, or the unconfirmed one again. */
  async function start() {
    if (!client.startConfigurationExport || !current) return;
    setBusy(true); setError(undefined);
    try {
      if (pending.current && pending.current.source !== current.id)
        throw new Error("An earlier export is unconfirmed. Refresh the history before exporting another deployment");
      const request = pending.current ?? (pending.current = { id: crypto.randomUUID(), source: current.id });
      const accepted = await client.startConfigurationExport({ tenantId, environment, deploymentId: request.source, operationId: request.id });
      if (accepted.id !== request.id) throw new Error("Export acceptance could not be confirmed; refresh the history");
      pending.current = undefined; setReload(value => value + 1);
    } catch (failure) {
      if (failure instanceof StudioApiError && failure.status >= 400 && failure.status < 500 && failure.status !== 408) pending.current = undefined;
      setError(studioErrorMessage(failure));
    } finally { setBusy(false); }
  }

  return <section className="inspector-card" aria-label="Authored configuration export">
    <h2>Authored configuration</h2>
    <p>Export the agents, compositions and other configuration users authored in this deployment, to seed another environment that deploys the same contract.</p>
    {error && <p role="alert" className="studio-error">{error}</p>}
    {queryError && <p role="alert" className="studio-error">{queryError}</p>}
    {current ? <p>Current deployment {current.id.slice(0, 8)} &middot; contract {current.contractHash.slice(0, 12)}</p>
      : <p>Deploy successfully to this environment before exporting its configuration.</p>}
    <button type="button" disabled={!client.startConfigurationExport || !current || busy || running} onClick={() => { void start(); }}>Export authored configuration</button>
    <button type="button" className="secondary" onClick={() => setReload(value => value + 1)}>Refresh exports</button>
    <ul aria-label="Configuration export operations">{exports.map(item => {
      const code = item.observations?.["configuration.code"];
      const reference = item.observations?.["configuration.reference"];
      return <li key={item.id}>
        <strong>Export {item.status}</strong> &middot; {item.id.slice(0, 8)}{code && <> &middot; {code}</>}
        <p>{item.message}</p>
        {reference ? <small>Stored as {reference}</small> : item.status === "FAILED" && <small>Nothing was stored.</small>}
        <ul>{exportOutcomes(item).map(outcome => <li key={`${outcome.claimUri}@${outcome.claimVersion}`}>{describeOutcome(outcome)}</li>)}</ul>
      </li>;
    })}</ul>
  </section>;
}

/**
 * List view: the tenant's stored exports, newest first, each with its short reference, source, contract hash and
 * components, and a download of its verified ZIP. Records are read-only. The ZIP is fetched as bytes through the client,
 * so it carries the same identity headers as every route, and is handed to the browser as a local download.
 */
export function ConfigurationExportsList({ client, tenantId, onRecords }: {
  readonly client: ListClient; readonly tenantId: string;
  readonly onRecords?: (records: readonly StudioConfigurationExportRecord[]) => void;
}) {
  const [records, setRecords] = useState<readonly StudioConfigurationExportRecord[]>([]);
  const [error, setError] = useState<string>();
  const [downloading, setDownloading] = useState<string>();
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (!client.listConfigurationExports) return;
    client.listConfigurationExports({ tenantId }).then(value => {
      const list = readExportRecords(value);
      if (!cancelled) { setRecords(list); setError(undefined); onRecords?.(list); }
    }).catch(failure => { if (!cancelled) setError(studioErrorMessage(failure)); });
    return () => { cancelled = true; };
  }, [client, tenantId, reload, onRecords]);

  /** Downloads one export, keeping the list's busy state and error. */
  async function download(reference: string) {
    setDownloading(reference); setError(undefined);
    try { await downloadExport(client, tenantId, reference); }
    catch (failure) { setError(studioErrorMessage(failure)); }
    finally { setDownloading(undefined); }
  }

  return <section aria-label="Authored configuration exports">
    <h3>Authored configuration exports</h3>
    {error && <p role="alert" className="studio-error">{error}</p>}
    {!client.listConfigurationExports && <p>Connect to live Fabric to list configuration exports.</p>}
    {client.listConfigurationExports && records.length === 0 && !error && <p>No configuration export yet. Export one from a successful deployment.</p>}
    <ul>{records.map(record => <li key={record.reference}>
      <strong>{record.reference.slice(0, 19)}</strong>
      {` \u00b7 from ${record.source.environment}, deployment ${record.source.deploymentId.slice(0, 8)} \u00b7 contract ${record.contractHash.slice(0, 12)} \u00b7 ${record.createdAt}`}
      <ul>
        {record.components.map(outcome => <li key={`${outcome.claimUri}@${outcome.claimVersion}`}>{describeOutcome(outcome)}</li>)}
        {record.notExportable.map(item => <li key={`${item.claimUri}@${item.claimVersion}`}>{`${item.claimUri}@${item.claimVersion}: Not exportable`}</li>)}
      </ul>
      <button type="button" className="secondary" disabled={!client.downloadConfigurationExport || downloading !== undefined}
        onClick={() => { void download(record.reference); }}>{`Download ${record.reference.slice(7, 19)}`}</button>
    </li>)}</ul>
    <button type="button" className="secondary" onClick={() => setReload(value => value + 1)}>Refresh export list</button>
  </section>;
}

/**
 * Download Adapter: an export's verified bytes, fetched through the client with the route's identity headers, become a
 * local `application/zip` file named by the reference.
 */
async function downloadExport(client: ListClient, tenantId: string, reference: string): Promise<void> {
  if (!client.downloadConfigurationExport) throw new Error("Connect to live Fabric to download configuration exports.");
  const bytes = await client.downloadConfigurationExport({ tenantId, reference });
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  try {
    const link = document.createElement("a");
    link.href = url; link.download = `configuration-${reference.slice("sha256:".length, "sha256:".length + 12)}.zip`;
    link.click();
  } finally { URL.revokeObjectURL(url); }
}

/**
 * Download action beside the contract artifacts: the configuration export the chosen environment binds, when it binds
 * one by reference (unfurl-fabric HLD section 8, *Downloading*). An operator folder bound directly is the operator's own
 * and is not offered.
 */
export function BoundConfigurationDownload({ client, tenantId, options }: {
  readonly client: ListClient; readonly tenantId: string; readonly options: Readonly<Record<string, string>> | undefined;
}) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const reference = options?.[CONFIGURATION_OPTION];
  if (!reference || !REFERENCE.test(reference)) return null;
  return <div aria-label="Bound configuration export">
    <button type="button" className="secondary" disabled={busy || !client.downloadConfigurationExport} onClick={() => {
      setBusy(true); setError(undefined);
      void downloadExport(client, tenantId, reference).catch(failure => setError(studioErrorMessage(failure))).finally(() => setBusy(false));
    }}>{`Download bound configuration export ${reference.slice(7, 19)}`}</button>
    {error && <p role="alert" className="studio-error">{error}</p>}
  </div>;
}

/**
 * Form field: the environment's **Authored configuration**. It picks a stored export or takes a pasted `sha256:`
 * reference (an export brought from another Studio), saved as {@link CONFIGURATION_OPTION}; clearing it removes the
 * option. Fabric checks it at save, and its problems are shown here.
 */
export function ConfigurationExportField({ value, exports, problems, onChange }: {
  readonly value: string; readonly exports: readonly StudioConfigurationExportRecord[];
  readonly problems: readonly StudioEnvironmentProblem[]; readonly onChange: (value: string) => void;
}) {
  return <label>Authored configuration
    <input value={value} list="studio-configuration-exports" placeholder="sha256: reference of a configuration export"
      aria-invalid={problems.length > 0} onChange={event => onChange(event.target.value.trim())} />
    <datalist id="studio-configuration-exports">{exports.map(record => <option key={record.reference} value={record.reference}>
      {`${record.source.environment} ${record.source.deploymentId.slice(0, 8)}, contract ${record.contractHash.slice(0, 12)}`}
    </option>)}</datalist>
    {value && <button type="button" className="secondary" onClick={() => onChange("")}>Clear authored configuration</button>}
    {problems.length > 0 && <ul className="studio-error">{problems.map(problem => <li key={`${problem.path}:${problem.message}`}>{problem.message}</li>)}</ul>}
  </label>;
}

/** Value Object: one component's seed as a deployment observed it (unfurl-fabric HLD section 9.3). */
export type SeedState = { readonly service: string; readonly state: string; readonly bundleDigest?: string | undefined;
  readonly recordedDigest?: string | undefined; readonly reason?: string | undefined };

/**
 * Parser: the `configurationSeed.*` observations as one entry per service, and whether the request itself was unusable
 * (`configurationSeed` = `REQUEST_INVALID`).
 */
export function seedStates(observations: Readonly<Record<string, string>> | undefined): { readonly states: readonly SeedState[]; readonly requestInvalid: boolean } {
  const states: SeedState[] = [];
  for (const [key, state] of Object.entries(observations ?? {})) {
    const match = /^configurationSeed\.([^.]+)$/.exec(key);
    if (!match) continue;
    const service = match[1]!;
    states.push({ service, state, bundleDigest: observations![`${key}.bundleDigest`], recordedDigest: observations![`${key}.recordedDigest`],
      reason: observations![`${key}.reason`] });
  }
  return { states: states.sort((a, b) => a.service.localeCompare(b.service)), requestInvalid: observations?.configurationSeed === "REQUEST_INVALID" };
}

/** Why a seed was not observed, in words; an unknown code is the D-CX answer code itself. */
function unobservedReason(reason: string | undefined): string {
  switch (reason) {
    case "NO_WORKER": return "no execution worker ran this deployment";
    case "NO_PRINCIPAL": return "no export principal is bound for this service";
    case "INVALID": return "the component answered outside the seed status shape";
    default: return `the read answered ${reason ?? "nothing"}`;
  }
}

/** One seed state in words. */
function describeSeed(seed: SeedState): string {
  const digest = (value: string | undefined) => value ? value.slice(0, 12) : "none";
  switch (seed.state) {
    case "APPLIED": return `Applied (bundle ${digest(seed.bundleDigest)})`;
    case "ALREADY_APPLIED": return `Already applied (bundle ${digest(seed.bundleDigest)})`;
    case "NONE": return "None: nothing was delivered for this tenant";
    case "NOT_APPLIED_STORE_NOT_EMPTY": return `Not applied: the component already has configuration (delivered ${digest(seed.bundleDigest)}, recorded ${digest(seed.recordedDigest)})`;
    case "UNOBSERVED": return `Not observed: ${unobservedReason(seed.reason)}`;
    default: return seed.state;
  }
}

/**
 * View: a deployment's authored-configuration seed per component. *Not applied* is a warning, not an error; *Not
 * observed* is a note, because observing never changes the apply's result.
 */
export function SeedStateList({ observations }: { readonly observations: Readonly<Record<string, string>> | undefined }) {
  const { states, requestInvalid } = seedStates(observations);
  if (states.length === 0 && !requestInvalid) return null;
  return <ul aria-label="Authored configuration seed">
    {requestInvalid && <li>The seed request could not be used, so no seed was observed.</li>}
    {states.map(seed => <li key={seed.service} className={seed.state === "NOT_APPLIED_STORE_NOT_EMPTY" ? "studio-warning" : undefined}>
      {`${seed.service}: ${describeSeed(seed)}`}
    </li>)}
  </ul>;
}

/** Whether an observation key belongs to the seed, which {@link SeedStateList} shows instead of the raw list. */
export function isSeedObservation(key: string): boolean {
  return key === "configurationSeed" || key.startsWith("configurationSeed.");
}
