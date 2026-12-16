import { useEffect, useState } from "react";
import { runtimeFolderArchive } from "./runtimeFolderArchive.js";
import { CONFIGURATION_OPTION, ConfigurationExportField, ConfigurationExportsList } from "./ConfigurationExports.js";
import { studioErrorMessage, type StudioConfigurationExportRecord, type StudioEnvironmentProblem,
  type StudioDeploymentTargetDescriptor } from "@unfurl/fabric-validation-client";
import {
  emptyEnvironmentForm,
  formFromEnvironment,
  problemsAt,
  requestFromForm,
  type EnvironmentForm,
  type EnvironmentOutcome,
  type KeyValue
} from "./environments.js";
import { emitPlanStatus, secretDelivery } from "./overlays.js";
import { currentEmitPlan, staleMessage, type WorkbenchData } from "./workbenchData.js";
import type { WorkbenchComposition } from "./useWorkbenchComposition.js";

/**
 * Substrate & Topology's Deployment Environment card (LLD-studio-viewpoints-and-perspectives §5.5): the tenant's
 * environments as Fabric lists them, the one chosen for the emit plan (none until the operator chooses), and the action
 * that opens the editor.
 */
export function EnvironmentSection({ composition }: { readonly composition: WorkbenchComposition }) {
  const [editing, setEditing] = useState(false);
  const data = composition.data;
  const environments = data.environments ?? [];
  return (
    <>
      <section className="inspector-card" aria-label="Deployment environment">
        <h2>Deployment Environment</h2>
        {data.environmentsError
          ? <p className="studio-error">The environments could not be listed: {data.environmentsError}</p>
          : environments.length === 0
            ? <p className="live-data-notice">This tenant has no deployment environment yet. Add one to preview an emit.</p>
            : (
              <label>Environment
                <select value={data.environment ?? ""} onChange={event => composition.commands.chooseEnvironment(event.target.value || undefined)}>
                  <option value="">None chosen</option>
                  {environments.map(environment => (
                    <option key={environment.name} value={environment.name}>
                      {environment.name} ({environment.target.kind ?? "no kind"}, revision {environment.revision})
                    </option>
                  ))}
                </select>
              </label>
            )}
        <button type="button" className="secondary" aria-expanded={editing} onClick={() => setEditing(open => !open)}>
          {editing ? "Close environments" : "Manage environments"}
        </button>
      </section>
      {editing && <EnvironmentEditor composition={composition} />}
    </>
  );
}

/**
 * Substrate & Topology's Emit Plan card (§5.5): the current emit plan for the chosen environment, Fabric's absent reason,
 * or why there is none. Hashes are this preview run's and are labelled so; a secret request shows its reference, bound
 * component and how it is delivered, never a value.
 */
export function EmitPlanSection({ data }: { readonly data: WorkbenchData }) {
  const status = emitPlanStatus(data);
  const current = currentEmitPlan(data);
  return (
    <section className="inspector-card" aria-label="Emit plan">
      <h2>Emit Plan</h2>
      {"plan" in status ? <EmitPlanFacts plan={status.plan} /> : (
        <>
          <p className={current && !current.available ? "absent-reason" : "live-data-notice"}>{status.why}</p>
          {data.emitPlan && !current && data.emitPlan.response.available
            && <p className="absent-reason">{staleMessage("the emit plan", data.emitPlan, data, "It is being asked for again.")}</p>}
        </>
      )}
    </section>
  );
}

function EmitPlanFacts({ plan }: { readonly plan: NonNullable<ReturnType<typeof currentEmitPlan>> }) {
  return (
    <>
      <dl>
        <dt>Environment</dt><dd>{`${plan.environment} (revision ${plan.environmentRevision ?? "unknown"})`}</dd>
        <dt>Target kind</dt><dd title="from emit-plan targetKind">{plan.targetKind ?? "not named"}</dd>
        <dt>Contract</dt><dd title="from emit-plan provenance">
          {plan.provenance ? `revision ${plan.provenance.sourceRevision}, ${plan.provenance.contractHash.slice(0, 12)}` : "no compile record"}
        </dd>
        <dt>Runtime bindings</dt><dd title="from emit-plan runtimeBindings">{String(plan.runtimeBindings.length)}</dd>
        <dt>Emit manifest</dt><dd title="this preview run only">{`preview hash ${plan.emitManifestSha256?.slice(0, 12) ?? "none"}`}</dd>
      </dl>
      <h3>Artifacts</h3>
      <ul aria-label="Emitted artifacts">
        {plan.artifacts.map(artifact => (
          <li key={artifact.path}><code>{artifact.path}</code> <small>{`${artifact.kind}, preview hash ${artifact.sha256.slice(0, 12)}`}</small></li>
        ))}
      </ul>
      <h3>Secret requests</h3>
      {plan.requiredSecrets.length === 0
        ? <p className="live-data-notice">This environment needs no secret.</p>
        : (
          <ul aria-label="Secret requests">
            {plan.requiredSecrets.map(secret => (
              <li key={`${secret.boundComponentId}:${secret.reference}`}><code>{secret.reference}</code> <small>{secretDelivery(secret)}</small></li>
            ))}
          </ul>
        )}
    </>
  );
}

/**
 * The environment editor (§5.5): lists the tenant's environments, and creates, edits and deletes them through Fabric.
 * Studio checks nothing itself: Fabric's problems are shown next to the field their path names, and a revision conflict
 * is shown as a conflict with a reload action, never retried.
 */
export function EnvironmentEditor({ composition }: { readonly composition: WorkbenchComposition }) {
  const environments = composition.data.environments ?? [];
  const [targets, setTargets] = useState<readonly StudioDeploymentTargetDescriptor[]>([]);
  const [targetError, setTargetError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    setTargets([]); setTargetError(undefined);
    composition.secretClient.deploymentTargets?.({ tenantId: composition.tenantId }).then(result => {
      if (!Array.isArray(result) || result.some(target => typeof target.kind !== "string" || !Array.isArray(target.inputs)
        || target.inputs.some((input: StudioDeploymentTargetDescriptor["inputs"][number]) => typeof input.key !== "string" || typeof input.label !== "string")))
        throw new Error("Installed target schema response is invalid");
      if (!cancelled) setTargets(result);
    }).catch(failure => { if (!cancelled) setTargetError(studioErrorMessage(failure)); });
    return () => { cancelled = true; };
  }, [composition.secretClient, composition.tenantId]);
  const [editing, setEditing] = useState<{ readonly form: EnvironmentForm; readonly revision: number } | undefined>();
  const [outcome, setOutcome] = useState<EnvironmentOutcome | undefined>();
  const [saving, setSaving] = useState(false);
  const [uploadError, setUploadError] = useState<string>();
  const [uploading, setUploading] = useState(false);
  // The tenant's configuration exports, which the environment form offers for its Authored configuration field.
  const [exports, setExports] = useState<readonly StudioConfigurationExportRecord[]>([]);

  /** Adapter: pins an uploaded configuration ZIP in the unsaved environment; saving commits the reference. */
  async function uploadRuntimeInput(key: string, archive: File) {
    const original = editing;
    if (!original) return;
    setUploading(true); setUploadError(undefined);
    try {
      if (!key.trim() || !composition.secretClient.uploadDeploymentRuntimeInput) throw new Error("Choose an input option and connect to live Fabric.");
      if (archive.size > 16 * 1024 * 1024) throw new Error("Runtime ZIP must be at most 16 MiB.");
      const result = await composition.secretClient.uploadDeploymentRuntimeInput({ tenantId: composition.tenantId, archive });
      if (!/^sha256:[a-f0-9]{64}$/.test(result.reference)) throw new Error("Runtime input response is invalid");
      setEditing(current => current && current.revision === original.revision && current.form.name === original.form.name ? { ...current, form: { ...current.form, options: [
        ...current.form.options.filter(option => option.key !== `runtimeInput.${key}` && option.key !== key),
        { key: `runtimeInput.${key}`, value: result.reference }
      ] } } : current);
    } catch (failure) { setUploadError(studioErrorMessage(failure)); }
    finally { setUploading(false); }
  }
  const problems: readonly StudioEnvironmentProblem[] = outcome?.status === "INVALID" ? outcome.problems : [];

  async function run(action: () => Promise<EnvironmentOutcome>) {
    setSaving(true);
    try {
      const result = await action();
      setOutcome(result);
      if (result.status === "SAVED") setEditing(undefined);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="inspector-card" aria-label="Environment editor">
      <h2>Deployment Environments</h2>
      {targetError && <p className="studio-error">Target schemas unavailable: {targetError}</p>}
      <ul aria-label="Environments">
        {environments.map(environment => (
          <li key={environment.name}>
            <strong>{environment.name}</strong> <small>{`${environment.target.kind ?? "no kind"}, revision ${environment.revision}`}</small>
            <button type="button" className="secondary" onClick={() => { setOutcome(undefined); setEditing({ form: formFromEnvironment(environment), revision: environment.revision }); }}>Edit</button>
            <button type="button" className="secondary" disabled={saving}
              onClick={() => void run(() => composition.commands.deleteEnvironment(environment.name, environment.revision))}>Delete</button>
          </li>
        ))}
      </ul>
      <button type="button" className="secondary" onClick={() => { setOutcome(undefined); setEditing({ form: emptyEnvironmentForm(), revision: 0 }); }}>New environment</button>
      {outcome && <OutcomeNotice outcome={outcome} onReload={() => { composition.commands.reloadEnvironments(); setEditing(undefined); setOutcome(undefined); }} />}
      {editing && <RuntimeInputUpload busy={uploading || saving} error={uploadError} onUpload={uploadRuntimeInput} />}
      <ConfigurationExportsList client={composition.secretClient} tenantId={composition.tenantId} onRecords={setExports} />
      {editing && (
        <EnvironmentFormFields form={editing.form} creating={editing.revision === 0} problems={problems} targets={targets} exports={exports}
          onChange={form => setEditing({ ...editing, form })} saving={saving || uploading}
          onSave={() => void run(() => composition.commands.saveEnvironment(requestFromForm(editing.form, editing.revision)))}
          onCancel={() => { setEditing(undefined); setOutcome(undefined); }} />
      )}
    </section>
  );
}

/** Input Adapter: automatically packages browser-selected folders or accepts existing ZIPs through the same runtime-input port. */
function RuntimeInputUpload({ busy, error, onUpload }: { readonly busy: boolean; readonly error?: string | undefined;
    readonly onUpload: (key: string, archive: File) => Promise<void> }) {
  const [key, setKey] = useState("");
  const [packing, setPacking] = useState(false);
  const [packingError, setPackingError] = useState<string>();
  /** Adapter: packages the selected root contents and hands the ZIP to the same scoped upload command. */
  async function uploadFolder(files: readonly File[]) {
    setPackingError(undefined);
    if (!key.trim()) { setPackingError("Enter an input option before selecting a folder."); return; }
    setPacking(true);
    try { await onUpload(key.trim(), await runtimeFolderArchive(files)); }
    catch (failure) { setPackingError(studioErrorMessage(failure)); }
    finally { setPacking(false); }
  }
  return <fieldset disabled={busy || packing}>
    <legend>Runtime configuration input</legend>
    <p>Select a non-secret runtime configuration folder. Studio creates and uploads the ZIP with the folder contents at its root. Keep secrets in Configure deployment secrets.</p>
    <label>Input option<input value={key} onChange={event => setKey(event.target.value)}
      placeholder="Operator input option, such as serviceConfigPath.my-service" /></label>
    <label>Runtime configuration folder<input type="file" multiple {...{ webkitdirectory: "", directory: "" }} onChange={event => {
      const files = Array.from(event.target.files ?? []); event.target.value = "";
      if (files.length) void uploadFolder(files);
    }} /></label>
    <p>If folder selection is unavailable in this browser, upload an existing ZIP below.</p>
    {packing && <p role="status">Packaging and uploading configuration folder&hellip;</p>}
    {packingError && <p className="studio-error" role="alert">{packingError}</p>}
    <label>Runtime configuration ZIP<input type="file" accept=".zip,application/zip" onChange={event => {
      const file = event.target.files?.[0];
      if (file) { setPackingError(undefined); void onUpload(key.trim(), file); }
      event.target.value = "";
    }} /></label>
    {busy && <p>Uploading runtime configuration&hellip;</p>}
    {error && <p className="studio-error" role="alert">{error}</p>}
  </fieldset>;
}

/** What the last save or delete came to: saved, a conflict with a reload action, Fabric's problems, or a failure. */
function OutcomeNotice({ outcome, onReload }: { readonly outcome: EnvironmentOutcome; readonly onReload: () => void }) {
  switch (outcome.status) {
    case "SAVED":
      return <p className="live-data-notice">{outcome.environment ? `Saved ${outcome.environment.name} at revision ${outcome.environment.revision}.` : "Deleted."}</p>;
    case "CONFLICT":
      return (
        <div className="absent-reason" role="alert">
          <p>{`Someone saved this environment since you opened it: it is at revision ${outcome.currentRevision}. ${outcome.message}`}</p>
          <button type="button" className="secondary" onClick={onReload}>Reload environments</button>
        </div>
      );
    case "INVALID":
      return <p className="studio-error" role="alert">{`Fabric refused the save: ${outcome.problems.length} problem${outcome.problems.length === 1 ? "" : "s"}, shown by each field.`}</p>;
    case "FAILED":
      return <p className="studio-error" role="alert">{outcome.message}</p>;
  }
}

/**
 * The environment's structured form. Every value is a reference or a plain setting, never a secret value; each field
 * shows the problems Fabric named for its path, and a problem no field names is listed under the form. Exported so the
 * placement of Fabric's problems can be rendered on its own.
 */
export function EnvironmentFormFields({ form, creating, problems, onChange, onSave, onCancel, saving, targets = [], exports = [] }: {
  readonly form: EnvironmentForm; readonly creating: boolean; readonly problems: readonly StudioEnvironmentProblem[];
  readonly onChange: (form: EnvironmentForm) => void; readonly onSave: () => void; readonly onCancel: () => void; readonly saving: boolean;
  readonly targets?: readonly StudioDeploymentTargetDescriptor[];
  /** The tenant's configuration exports, offered by the Authored configuration field. */
  readonly exports?: readonly StudioConfigurationExportRecord[];
}) {
  const set = <K extends keyof EnvironmentForm>(key: K) => (value: EnvironmentForm[K]) => onChange({ ...form, [key]: value });
  const unplaced = problems.filter(problem => !PLACED_PATHS.some(path => problem.path === path || problem.path.startsWith(`${path}.`)));
  const fields = targets.find(target => target.kind === form.kind)?.inputs ?? [];
  // The authored configuration has its own field, so it is never also an Options row.
  const declaredKeys = new Set([...fields.map(field => field.key), CONFIGURATION_OPTION]);
  const configurationPath = `target.options.${CONFIGURATION_OPTION}`;
  return (
    <form aria-label="Environment" onSubmit={event => { event.preventDefault(); onSave(); }}>
      <fieldset disabled={saving}>
        <legend>Target</legend>
        <Field label="Name" value={form.name} onChange={set("name")} disabled={!creating} problems={problemsAt(problems, "name")} />
        <label>Kind<input value={form.kind} list="studio-installed-target-kinds" onChange={event => set("kind")(event.target.value)} />
          <datalist id="studio-installed-target-kinds">{targets.map(target => <option key={target.kind} value={target.kind} />)}</datalist>
          <ProblemList problems={problemsAt(problems, "target.kind")} />
        </label>
        {fields.map(field => field.key === "runtimeSettings" ? <Lines key={field.key} label={field.label}
          value={form.options.find(option => option.key === field.key)?.value ?? ""}
          hint='{"my-service":{"image":"my-image:tag","publishedPorts":{"8080":18080}}}'
          problems={problemsAt(problems, `target.options.${field.key}`)} onChange={value => set("options")([
            ...form.options.filter(option => option.key !== field.key), ...(value ? [{ key: field.key, value }] : [])])} /> : <Field key={field.key} label={`${field.label}${field.required ? " (required)" : ""}`}
          value={form.options.find(option => option.key === field.key)?.value ?? ""}
          hint={field.secretReference ? "secret:// reference only" : ""}
          problems={problemsAt(problems, `target.options.${field.key}`)} onChange={value => set("options")([
            ...form.options.filter(option => option.key !== field.key), ...(value ? [{ key: field.key, value }] : [])])} />)}
        <Field label="Environment" value={form.environment} onChange={set("environment")} problems={[]} />
        <Field label="Region" value={form.region} onChange={set("region")} problems={[]} />
        <Field label="Endpoint" value={form.endpoint} onChange={set("endpoint")} problems={[]} />
        <ConfigurationExportField value={form.options.find(option => option.key === CONFIGURATION_OPTION)?.value ?? ""} exports={exports}
          problems={problemsAt(problems, configurationPath)} onChange={value => set("options")([
            ...form.options.filter(option => option.key !== CONFIGURATION_OPTION), ...(value ? [{ key: CONFIGURATION_OPTION, value }] : [])])} />
        <Rows label="Options" rows={form.options.filter(option => !declaredKeys.has(option.key))}
          onChange={rows => set("options")([...form.options.filter(option => declaredKeys.has(option.key)), ...rows])}
          problems={problemsAt(problems, "target.options").filter(problem => problemsAt([problem], configurationPath).length === 0)} />
        <Lines label="Credential references" value={form.credentialRefs} onChange={set("credentialRefs")} hint="names or labels, one per line; never a value"
          problems={problems.filter(problem => problem.path === "target")} />
      </fieldset>
      <fieldset disabled={saving}>
        <legend>Runtime bindings</legend>
        <Rows label="Service base URLs" rows={form.serviceBaseUrls} keyLabel="Provider claim URI" valueLabel="URL" onChange={set("serviceBaseUrls")}
          problems={problemsAt(problems, "bindings.serviceBaseUrls")} />
        <Field label="Runtime timeout (ms)" type="number" value={form.timeoutMs} onChange={set("timeoutMs")} problems={problemsAt(problems, "bindings.timeoutMs")} />
        <Field label="Telemetry namespace" value={form.telemetryNamespace} onChange={set("telemetryNamespace")} problems={[]} />
      </fieldset>
      <fieldset disabled={saving}>
        <legend>Identity</legend>
        <label className="studio-checkbox">
          <input type="checkbox" checked={form.identityOn} onChange={event => onChange({ ...form, identityOn: event.target.checked })} />
          Identity settings (required exactly when identity-context is in the contract)
        </label>
        {form.identityOn && (
          <>
            <Field label="Issuer" value={form.issuer} onChange={set("issuer")} problems={problemsAt(problems, "bindings.identity.issuer")} />
            <Rows label="Audiences" rows={form.audiences} keyLabel="Service claim URI" valueLabel="Audience" onChange={set("audiences")} problems={problemsAt(problems, "bindings.identity.audiences")} />
            <Field label="Tenant claim" value={form.tenantClaim} onChange={set("tenantClaim")} problems={[]} />
            <Field label="Roles claim" value={form.rolesClaim} onChange={set("rolesClaim")} problems={[]} />
            <Field label="Permissions claim" value={form.permissionsClaim} onChange={set("permissionsClaim")} problems={[]} />
            <Field label="Token endpoint reference" value={form.tokenEndpointRef} onChange={set("tokenEndpointRef")} hint="config:// or secret://" problems={problemsAt(problems, "bindings.identity.tokenEndpointRef")} />
            <Field label="Verification keys reference" value={form.verificationKeysRef} onChange={set("verificationKeysRef")} hint="config:// or secret://" problems={problemsAt(problems, "bindings.identity.verificationKeysRef")} />
            <Field label="Client credentials reference" value={form.clientCredentialsRef} onChange={set("clientCredentialsRef")} hint="secret://" problems={problemsAt(problems, "bindings.identity.clientCredentialsRef")} />
            <Rows label="Service credentials" rows={form.serviceCredentials} keyLabel="Service claim URI" valueLabel="secret:// reference" onChange={set("serviceCredentials")}
              problems={problemsAt(problems, "bindings.identity.serviceCredentials")} />
          </>
        )}
      </fieldset>
      <fieldset disabled={saving}>
        <legend>Secret store</legend>
        <label className="studio-checkbox">
          <input type="checkbox" checked={form.secretStoreOn} onChange={event => onChange({ ...form, secretStoreOn: event.target.checked })} />
          Deliver component secrets (HLD-E3: the store keeps the values, components receive them as files)
        </label>
        {form.secretStoreOn && (
          <>
            <Field label="Store kind" value={form.secretStoreKind} onChange={set("secretStoreKind")} hint="unfurl-managed"
              problems={problemsAt(problems, "secretStore.kind")} />
            <Field label="Access mode" value={form.secretStoreMode} onChange={set("secretStoreMode")} hint="files"
              problems={problemsAt(problems, "secretStore.mode")} />
            <Lines label="Component secrets" value={form.componentSecrets} onChange={set("componentSecrets")}
              hint="<component id, as the emit plan's secret requests name it>=secret://<tenant>/<path>, one per line; never a value"
              problems={problems.filter(problem => problem.path === "secretStore" || problem.path === "secretStore.settings"
                || problem.path === "secretStore.bootstrapCredentialRef" || problem.path.startsWith("secretStore.componentSecrets"))} />
          </>
        )}
      </fieldset>
      <fieldset disabled={saving}>
        <legend>Hosted components and documentation</legend>
        <Lines label="Hosted component configuration" value={form.componentConfig} onChange={set("componentConfig")} hint="<claimUri>#<key>=<value>, one per line" problems={problemsAt(problems, "bindings.componentConfig")} />
        <Field label="Default documentation visibility" value={form.visibilityDefault} onChange={set("visibilityDefault")} hint="public, internal or private" problems={problemsAt(problems, "bindings.documentation")} />
        <Lines label="Documentation visibility file" value={form.visibility} onChange={set("visibility")} hint="the file's YAML text" problems={[]} />
        <Field label="Observation interval (ms)" type="number" value={form.observationIntervalMs} onChange={set("observationIntervalMs")} problems={[]} />
        <Field label="Observation maximum backoff (ms)" type="number" value={form.observationMaxBackoffMs} onChange={set("observationMaxBackoffMs")} problems={[]} />
        <Lines label="Disabled bindings" value={form.disabledBindings} onChange={set("disabledBindings")} hint="<provider-claim-uri>#<capability>, one per line" problems={problemsAt(problems, "bindings.disabledBindings")} />
      </fieldset>
      {unplaced.length > 0 && <ProblemList problems={unplaced} />}
      <div className="button-row">
        <button type="submit" disabled={saving}>{creating ? "Create environment" : "Save environment"}</button>
        <button type="button" className="secondary" disabled={saving} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/** The field paths the form places next to a field; any other problem is listed under the form. */
const PLACED_PATHS = ["name", "target.kind", "target", "bindings.serviceBaseUrls", "bindings.timeoutMs", "bindings.identity",
  "bindings.componentConfig", "bindings.documentation", "bindings.disabledBindings", "secretStore"];

function Field({ label, value, onChange, problems, hint, type, disabled }: {
  readonly label: string; readonly value: string; readonly onChange: (value: string) => void;
  readonly problems: readonly StudioEnvironmentProblem[]; readonly hint?: string; readonly type?: "number"; readonly disabled?: boolean;
}) {
  return (
    <label>{label}
      <input type={type ?? "text"} value={value} disabled={disabled} placeholder={hint} aria-invalid={problems.length > 0}
        onChange={event => onChange(event.target.value)} />
      <ProblemList problems={problems} />
    </label>
  );
}

function Lines({ label, value, onChange, problems, hint }: {
  readonly label: string; readonly value: string; readonly onChange: (value: string) => void;
  readonly problems: readonly StudioEnvironmentProblem[]; readonly hint?: string;
}) {
  return (
    <label>{label}
      <textarea value={value} placeholder={hint} aria-invalid={problems.length > 0} onChange={event => onChange(event.target.value)} />
      <ProblemList problems={problems} />
    </label>
  );
}

function Rows({ label, rows, onChange, problems, keyLabel, valueLabel }: {
  readonly label: string; readonly rows: readonly KeyValue[]; readonly onChange: (rows: readonly KeyValue[]) => void;
  readonly problems: readonly StudioEnvironmentProblem[]; readonly keyLabel?: string; readonly valueLabel?: string;
}) {
  const replace = (index: number, row: KeyValue) => onChange(rows.map((current, at) => at === index ? row : current));
  return (
    <div role="group" aria-label={label}>
      <span>{label}</span>
      {rows.map((row, index) => (
        <div className="button-row" key={index}>
          <input aria-label={`${label} ${keyLabel ?? "key"} ${index + 1}`} value={row.key} placeholder={keyLabel ?? "key"} onChange={event => replace(index, { ...row, key: event.target.value })} />
          <input aria-label={`${label} ${valueLabel ?? "value"} ${index + 1}`} value={row.value} placeholder={valueLabel ?? "value"} onChange={event => replace(index, { ...row, value: event.target.value })} />
          <button type="button" className="secondary" onClick={() => onChange(rows.filter((_, at) => at !== index))}>Remove</button>
        </div>
      ))}
      <button type="button" className="secondary" onClick={() => onChange([...rows, { key: "", value: "" }])}>Add</button>
      <ProblemList problems={problems} />
    </div>
  );
}

function ProblemList({ problems }: { readonly problems: readonly StudioEnvironmentProblem[] }) {
  if (problems.length === 0) return null;
  return <ul className="studio-error">{problems.map(problem => <li key={`${problem.path}:${problem.message}`}>{`${problem.path}: ${problem.message}`}</li>)}</ul>;
}
