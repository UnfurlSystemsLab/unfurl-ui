import { it } from "node:test";
import assert from "node:assert/strict";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { DeploymentExecutionCard } from "./DeploymentExecutionCard.js";
import type { EmitPlanResponse } from "@unfurl/fabric-validation-client";
import { renderToString } from "react-dom/server";
import { EnvironmentFormFields } from "./environmentEditor.js";
import { emptyEnvironmentForm } from "./environments.js";

const plan = { available: true, environment: "dev", sessionId: "session", environmentSha256: "env-hash",
  provenance: { contractHash: "contract-hash" } } as EmitPlanResponse;

/** New platform target settings are generated from discovery data without application catalog entries or product UI code. */
it("renders installed target fields selected by kind without duplicate option rows", () => {
  const html = renderToString(<EnvironmentFormFields form={{ ...emptyEnvironmentForm(), kind: "acme-runtime",
    options: [{ key: "pool", value: "tenant-dev" }] }} creating={true} problems={[]} saving={false}
    targets={[{ kind: "acme-runtime", version: "1", actions: ["APPLY"], inputs: [
      { key: "pool", label: "Worker pool", required: true, secretReference: false }
    ] }]} onChange={() => {}} onSave={() => {}} onCancel={() => {}} />);
  assert.match(html, /Worker pool \(required\)/);
  assert.match(html, /value="acme-runtime"/);
  assert.equal(html.match(/value="tenant-dev"/g)?.length, 1);
});

/** Deploy transport pins the exact preview, and ambiguous HTTP retries retain their idempotency key. */
it("pins deployment snapshots and preserves operation identity after transport failure", async () => {
  const requests: unknown[] = [];
  const client = {
    deploymentCapabilities: async () => ({ descriptor: { kind: "local-compose", actions: ["APPLY"] }, availability: { available: true, message: "Ready" } }),
    deploymentHistory: async () => [],
    deploySession: async (request: unknown): Promise<never> => { requests.push(request); throw new Error("connection interrupted"); }
  };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<DeploymentExecutionCard client={client} tenantId="tenant" assemblyId="assembly" plan={plan} />); });
  const button = () => view.root.findAllByType("button").find(item => item.children.includes("Deploy to environment"))!;
  assert.equal(button().props.disabled, false);
  await act(async () => { button().props.onClick(); });
  await act(async () => { button().props.onClick(); });
  assert.deepEqual(requests[0], requests[1]);
  assert.equal((requests[0] as {contractHash: string}).contractHash, "contract-hash");
  assert.equal((requests[0] as {environmentHash: string}).environmentHash, "env-hash");
  await act(async () => view.unmount());
});

/** Installed emit-only or unreachable targets must never offer an active deployment button. */
it("disables apply when target execution is unavailable", async () => {
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<DeploymentExecutionCard client={{
    deploymentCapabilities: async () => ({ availability: { available: false, message: "No execution host" } }),
    deploymentHistory: async () => []
  }} tenantId="tenant" assemblyId="assembly" plan={plan} />); });
  assert.equal(view.root.findAllByType("button").find(item => item.children.includes("Deploy to environment"))!.props.disabled, true);
  assert.match(JSON.stringify(view.toJSON()), /No execution host/);
  await act(async () => view.unmount());
});

/** Runtime settings remain structured JSON and are not duplicated in the generic option rows. */
it("renders multiline runtime realization settings from the selected target schema", () => {
  const html = renderToString(<EnvironmentFormFields form={{ ...emptyEnvironmentForm(), kind: "local-compose",
    options: [{ key: "runtimeSettings", value: '{"alpha":{"image":"example/alpha:1"}}' }] }} creating={true} problems={[]} saving={false}
    targets={[{ kind: "local-compose", version: "1", actions: ["APPLY"], inputs: [
      { key: "runtimeSettings", label: "Service runtime settings (JSON)", required: false, secretReference: false }
    ] }]} onChange={() => {}} onSave={() => {}} onCancel={() => {}} />);
  assert.match(html, /textarea/); assert.match(html, /Service runtime settings/);
  assert.equal(html.match(/example\/alpha:1/g)?.length, 1);
});

/** A successful apply displays its explicit service observation without interpreting an unprobed process as healthy. */
it("shows separate persisted startup evidence", async () => {
  const client = {
    deploymentCapabilities: async () => ({ descriptor: { kind: "local-compose", actions: ["APPLY"] }, availability: { available: true, message: "Ready" } }),
    deploymentHistory: async () => [{ id: "operation", environment: "dev", contractHash: "hash", environmentHash: "env", status: "SUCCEEDED", message: "Applied", updatedAt: "now",
      observations: { "service:alpha": "healthy", "service:beta": "running-unchecked" } }]
  };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<DeploymentExecutionCard client={client} tenantId="tenant" assemblyId="assembly" plan={plan} />); });
  const text = JSON.stringify(view.toJSON()); assert.match(text, /healthy/); assert.match(text, /running-unchecked/);
  await act(async () => view.unmount());
});

/** Lifecycle remains accessible without a current compile; mutations require an explicit confirmation and source pin. */
it("submits source-pinned Kubernetes lifecycle actions independently of compile", async () => {
  const requests: unknown[] = [];
  const client = {
    deploymentCapabilities: async () => ({ descriptor: { kind: "k8s", actions: ["INSPECT", "STOP", "RESUME", "REMOVE", "VALIDATE"] }, availability: { available: true, message: "Cluster ready" } }),
    deploymentHistory: async () => [{ id: "deployment", action: "APPLY", environment: "cluster", contractHash: "contract", environmentHash: "env", status: "SUCCEEDED", message: "Applied", updatedAt: "now" }],
    deploymentAction: async (request: unknown) => { requests.push(request); return { id: (request as {operationId:string}).operationId } as never; }
  };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<DeploymentExecutionCard client={client} tenantId="tenant" assemblyId="assembly" environment="cluster" environmentHash="env" />); });
  const button = (name: string) => view.root.findAllByType("button").find(item => item.children.join("") === name)!;
  await act(async () => button("Inspect live resources").props.onClick());
  assert.equal((requests[0] as {sourceDeploymentId:string}).sourceDeploymentId, "deployment");
  assert.equal((requests[0] as {action:string}).action, "INSPECT");
  await act(async () => button("Stop deployment").props.onClick());
  assert.equal(requests.length, 1);
  await act(async () => button("Confirm stop").props.onClick());
  assert.equal((requests[1] as {action:string}).action, "STOP");
  assert.equal((requests[1] as {environmentHash:string}).environmentHash, "env");
  await act(async () => view.unmount());
});

/** Uncertain effects block deploy until an operator supplies both acknowledgment and a recovery reason. */
it("requires explicit acknowledgment before releasing an uncertain operation", async () => {
  const requests: unknown[] = [];
  const operation = { id: "uncertain-id", environment: "dev", contractHash: "contract", environmentHash: "env-hash", action: "APPLY", status: "UNKNOWN", message: "uncertain", updatedAt: "now" };
  const client = {
    deploymentCapabilities: async () => ({ descriptor: { kind: "local-compose", actions: ["APPLY"] }, availability: { available: true, message: "Ready" } }),
    deploymentHistory: async () => [operation],
    reconcileDeployment: async (request: unknown) => { requests.push(request); return { ...operation, status: "FAILED" }; }
  };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<DeploymentExecutionCard client={client} tenantId="tenant" assemblyId="assembly" plan={plan} />); });
  const recovery = () => view.root.findAllByType("button").find(item => item.children.join("").startsWith("Acknowledge uncertainty"))!;
  assert.equal(recovery().props.disabled, true);
  await act(async () => { view.root.findAllByType("input").find(item => item.props.maxLength === 1000)!.props.onChange({ target: { value: "Inspected target; accept uncertainty" } }); });
  assert.equal(recovery().props.disabled, true);
  await act(async () => { view.root.findAllByType("input").find(item => item.props.type === "checkbox")!.props.onChange({ target: { checked: true } }); });
  assert.equal(recovery().props.disabled, false);
  await act(async () => { await recovery().props.onClick(); });
  assert.deepEqual(requests, [{ tenantId: "tenant", environment: "dev", operationId: "uncertain-id", acknowledgeEffects: true, reason: "Inspected target; accept uncertainty" }]);
  await act(async () => view.unmount());
});
