import { useEffect, useRef, useState } from "react";
import { StudioApiError, studioErrorMessage, type FunctionalTestSuite, type FunctionalTestCase, type FunctionalTestCapabilities,
  type StudioDeploymentOperation, type StudioFabricClient } from "@unfurl/fabric-validation-client";

type Client = Pick<StudioFabricClient, "functionalTestCapabilities" | "runFunctionalTests" | "cancelFunctionalTests" | "deploymentHistory">;

/** Reader: imported suites are bounded declarative data; authoritative validation still occurs before worker execution. */
export function readFunctionalSuite(text: string): FunctionalTestSuite {
  if (new TextEncoder().encode(text).length > 60000) throw new Error("Suite JSON must be at most 60 KiB");
  let value: FunctionalTestSuite;
  try { value = JSON.parse(text) as FunctionalTestSuite; } catch { throw new Error("Suite must be valid JSON"); }
  if (value?.version !== 1 || typeof value.name !== "string" || !Array.isArray(value.cases) || value.cases.length > 10
    || value.cases.some(test => !test || typeof test.name !== "string" || typeof test.service !== "string"
      || typeof test.path !== "string" || !test.path.startsWith("/") || test.path.startsWith("//")
      || !Array.isArray(test.assertions) || test.assertions.length === 0)) throw new Error("Use a version-1 suite with at most 10 HTTP cases and response assertions");
  return value;
}

/** Facade: authors API assertions and runs them against a pinned deployed source; deployment health never becomes a test pass. */
export function FunctionalTestCard({ client, tenantId, environment, environmentHash }: {
  readonly client: Client; readonly tenantId: string; readonly environment: string; readonly environmentHash?: string | undefined;
}) {
  const [capabilities, setCapabilities] = useState<FunctionalTestCapabilities>();
  const [history, setHistory] = useState<readonly StudioDeploymentOperation[]>([]);
  const [source, setSource] = useState("");
  const [suiteText, setSuiteText] = useState(JSON.stringify({ version: 1, name: "API checks", cases: [] }, null, 2));
  const [caseName, setCaseName] = useState("API response");
  const [service, setService] = useState("");
  const [method, setMethod] = useState("GET");
  const [path, setPath] = useState("/");
  const [status, setStatus] = useState("200");
  const [body, setBody] = useState("");
  const [pointer, setPointer] = useState("");
  const [expectedJson, setExpectedJson] = useState("");
  const [header, setHeader] = useState("");
  const [expectedHeader, setExpectedHeader] = useState("");
  const [unauthenticated, setUnauthenticated] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string>();
  const [queryError, setQueryError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const identity = useRef<{ id: string; definition: string; source: string; environmentHash: string }>();
  const cancelling = useRef(new Set<string>());

  useEffect(() => {
    let stopped = false; let timer: ReturnType<typeof setTimeout> | undefined;
    /** Query Adapter: polls only the mounted tenant/environment and never overlaps or cancels accepted server work. */
    async function refresh() {
      try {
        if (!client.functionalTestCapabilities || !client.deploymentHistory) return;
        const [next, operations] = await Promise.all([client.functionalTestCapabilities({ tenantId, environment }), client.deploymentHistory({ tenantId, environment })]);
        if (typeof next?.available !== "boolean" || typeof next.message !== "string" || !Array.isArray(next.services) || next.services.some(item => typeof item !== "string")
          || !Array.isArray(operations) || operations.some(item => !item || typeof item.id !== "string" || typeof item.status !== "string" || typeof item.contractHash !== "string" || typeof item.environmentHash !== "string")) throw new Error("Functional testing discovery response is invalid");
        if (!stopped) {
          setCapabilities(next); setHistory(operations); setQueryError(undefined);
          if (identity.current && operations.some(item => item.id === identity.current!.id && item.sourceDeploymentId === identity.current!.source && item.environmentHash === identity.current!.environmentHash)) identity.current = undefined;
        }
      } catch (failure) { if (!stopped) { setCapabilities(undefined); setQueryError(studioErrorMessage(failure)); } }
      finally { if (!stopped) timer = setTimeout(() => { void refresh(); }, 3000); }
    }
    void refresh();
    return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); };
  }, [client, tenantId, environment, reload]);

  /** Builder: adds a real user-authored request; blank JSON/header fields mean no corresponding assertion. */
  function addCase() {
    try {
      const suite = readFunctionalSuite(suiteText);
      if (suite.cases.length === 10) throw new Error("A suite supports at most 10 cases");
      if (!service && !capabilities?.services[0]) throw new Error("Choose an authorized service");
      if (!/^[1-5][0-9]{2}$/.test(status)) throw new Error("Expected status must be an HTTP status code");
      if (expectedJson) JSON.parse(expectedJson);
      const assertions: FunctionalTestCase["assertions"][number][] = [{ kind: "STATUS", expected: status }];
      if (expectedJson) assertions.push({ kind: "JSON", selector: pointer, expected: expectedJson });
      if (header) assertions.push({ kind: "HEADER", selector: header, expected: expectedHeader });
      const test: FunctionalTestCase = { name: caseName, service: service || capabilities!.services[0]!, method, path,
        body: body || null, timeoutSeconds: 10, unauthenticated, assertions };
      setSuiteText(JSON.stringify({ ...suite, cases: [...suite.cases, test] }, null, 2)); setError(undefined);
    } catch (failure) { setError(studioErrorMessage(failure)); }
  }

  /** Import Adapter: accepts a bounded declarative JSON file, never an executable or arbitrary test framework archive. */
  async function importSuite(file?: File) {
    if (!file) return;
    try {
      if (file.size > 60000) throw new Error("Suite JSON must be at most 60 KiB");
      setSuiteText(JSON.stringify(readFunctionalSuite(await file.text()), null, 2)); setError(undefined);
    } catch (failure) { setError(studioErrorMessage(failure)); }
  }

  const sources = history.filter(item => item.action === "APPLY" && item.status === "SUCCEEDED");
  const selected = sources.find(item => item.id === (source || sources[0]?.id));
  const runs = history.filter(item => item.action === "FUNCTIONAL_TEST");
  const running = history.some(item => ["QUEUED", "RUNNING", "UNKNOWN"].includes(item.status));
  const baseline = selected?.observations?.["test.baseline"];
  let validSuite = false;
  try { validSuite = readFunctionalSuite(suiteText).cases.length > 0; } catch { /* The editor retains invalid text until explicitly submitted. */ }

  /** Command Adapter: retains ambiguous acceptance identity; editing a pending request cannot accidentally repeat its effects under a new UUID. */
  async function run() {
    if (!client.runFunctionalTests || !selected || !environmentHash || !acknowledged) return;
    setBusy(true); setError(undefined);
    try {
      const suite = readFunctionalSuite(suiteText); const definition = JSON.stringify(suite);
      if (identity.current && (identity.current.definition !== definition || identity.current.source !== selected.id || identity.current.environmentHash !== environmentHash))
        throw new Error("An earlier submission is unconfirmed. Refresh history and resolve it before changing the run");
      const request = identity.current ?? (identity.current = { id: crypto.randomUUID(), definition, source: selected.id, environmentHash });
      const accepted = await client.runFunctionalTests({ tenantId, environment, sourceDeploymentId: selected.id, environmentHash,
        operationId: request.id, acknowledgeEffects: true, suite });
      if (accepted.id !== request.id) throw new Error("Test acceptance could not be confirmed; refresh run history");
      identity.current = undefined; setReload(value => value + 1);
    } catch (failure) {
      if (failure instanceof StudioApiError && failure.status >= 400 && failure.status < 500 && failure.status !== 408) identity.current = undefined;
      setError(studioErrorMessage(failure));
    }
    finally { setBusy(false); }
  }

  /** Cancellation is explicit and cooperative; application effects from completed/current requests are never described as undone. */
  async function cancel(id: string) {
    if (!client.cancelFunctionalTests) return;
    setError(undefined);
    try {
      await client.cancelFunctionalTests({ tenantId, environment, operationId: id });
      cancelling.current.add(id); setReload(value => value + 1);
    } catch (failure) { setError(studioErrorMessage(failure)); }
  }

  return <section className="inspector-card" aria-label="Functional tests">
    <h2>Functional tests</h2>
    <p>{capabilities?.message ?? "Connect to an authorized test worker to run HTTP/API assertions."}</p>
    <p>Results apply to the selected deployment and suite. Health checks and functional passes do not establish performance or concurrency readiness.</p>
    {error && <p role="alert" className="studio-error">{error}</p>}
    {queryError && <p role="alert" className="studio-error">{queryError}</p>}
    <label>Test deployment<select aria-label="Test deployment" value={source || sources[0]?.id || ""} onChange={event => setSource(event.target.value)}>
      {sources.length === 0 && <option value="">No successful deployment</option>}
      {sources.map(item => <option key={item.id} value={item.id}>{item.id.slice(0, 8)} — contract {item.contractHash.slice(0, 12)}</option>)}
    </select></label>
    {selected && <p>Contract {selected.contractHash.slice(0, 12)} · Environment {selected.environmentHash.slice(0, 12)}</p>}
    {selected && !/^[a-f0-9]{64}$/.test(baseline ?? "") && <p>Redeploy with workload observation enabled before testing this deployment.</p>}
    <fieldset disabled={!capabilities?.available || busy}>
      <legend>Add HTTP/API case</legend>
      <label>Case name<input value={caseName} onChange={event => setCaseName(event.target.value)} /></label>
      <label>Test service<select aria-label="Test service" value={service || capabilities?.services[0] || ""} onChange={event => setService(event.target.value)}>
        {capabilities?.services.map(item => <option key={item} value={item}>{item}</option>)}
      </select></label>
      <label>Request method<select aria-label="Request method" value={method} onChange={event => setMethod(event.target.value)}>{["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].map(item => <option key={item}>{item}</option>)}</select></label>
      <label>Request path<input value={path} onChange={event => setPath(event.target.value)} placeholder="/api/resource" /></label>
      <label>Expected HTTP status<input value={status} onChange={event => setStatus(event.target.value)} /></label>
      <label>Request body (non-secret JSON)<textarea aria-label="Request body (non-secret JSON)" value={body} onChange={event => setBody(event.target.value)} /></label>
      <label>Response JSON pointer<input value={pointer} onChange={event => setPointer(event.target.value)} placeholder="/result/id" /></label>
      <label>Expected JSON value<textarea aria-label="Expected JSON value" value={expectedJson} onChange={event => setExpectedJson(event.target.value)} placeholder={'"expected string", 123, true or an object'} /></label>
      <label>Response header name<input value={header} onChange={event => setHeader(event.target.value)} /></label>
      <label>Expected header value<input value={expectedHeader} onChange={event => setExpectedHeader(event.target.value)} /></label>
      <label><input type="checkbox" checked={unauthenticated} onChange={event => setUnauthenticated(event.target.checked)} />Test unauthenticated rejection (expect 401 or 403)</label>
      <button type="button" onClick={addCase}>Add test case</button>
    </fieldset>
    <label>Functional test suite (JSON)<textarea aria-label="Functional test suite (JSON)" rows={12} value={suiteText} onChange={event => setSuiteText(event.target.value)} /></label>
    <label>Import functional suite JSON<input type="file" accept=".json,application/json" onChange={event => { void importSuite(event.target.files?.[0]); event.target.value = ""; }} /></label>
    <p>1–10 sequential cases. Each request runs once, with at most 30 seconds and a 1 MiB response. Use references bound on the worker for credentials; never put secrets in the suite.</p>
    <label><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} />I understand these requests may modify application data.</label>
    <button type="button" disabled={!capabilities?.available || !client.runFunctionalTests || !selected || selected.environmentHash !== environmentHash || !/^[a-f0-9]{64}$/.test(baseline ?? "") || !validSuite || !acknowledged || busy || running} onClick={() => { void run(); }}>Run functional tests</button>
    <button type="button" className="secondary" onClick={() => setReload(value => value + 1)}>Refresh test results</button>
    <ul aria-label="Functional test runs">{runs.map(item => <li key={item.id}>
      <strong>Functional {item.status}</strong> · {item.id.slice(0, 8)}<p>{item.message}</p>
      <small>Deployment {item.sourceDeploymentId?.slice(0, 8)} · Suite {item.workloadSha256?.slice(0, 12)}</small>
      {item.observations && <ul>{Object.entries(item.observations).map(([name, state]) => <li key={name}>{name}: {state}</li>)}</ul>}
      {["QUEUED", "RUNNING", "UNKNOWN"].includes(item.status) && <button type="button" disabled={cancelling.current.has(item.id)} onClick={() => { void cancel(item.id); }}>Cancel functional test run</button>}
      {cancelling.current.has(item.id) && <p>Cancellation requested; the current request may complete and its effects are not undone.</p>}
    </li>)}</ul>
  </section>;
}
