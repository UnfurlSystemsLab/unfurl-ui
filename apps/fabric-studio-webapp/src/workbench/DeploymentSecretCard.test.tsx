import { it } from "node:test";
import assert from "node:assert/strict";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { DeploymentSecretCard } from "./DeploymentSecretCard.js";

const requests = [{ name: "UNFURL_FOUNDRY_CREDENTIAL_KEY", boundComponentId: "foundry", targetStoreHint: "local-compose-env" }];

/** Write-only interaction: save clears plaintext, read-back is metadata only, and explicit removal uses the latest revision. */
it("provisions and removes a requested secret without retaining its input", async () => {
  const calls: unknown[] = [];
  const client = {
    getDeploymentSecrets: async () => ({ revision: "", configuredNames: [] }),
    saveDeploymentSecret: async (request: unknown) => { calls.push(request); return { revision: "saved", configuredNames: [requests[0]!.name] }; },
    removeDeploymentSecret: async (request: unknown) => { calls.push(request); return { revision: "removed", configuredNames: [] }; }
  };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<DeploymentSecretCard client={client} tenantId="a" environment="local" targetKind="local-compose" requests={requests} />); });
  assert.equal(view.root.findByType("input").props.type, "password");
  await act(async () => { view.root.findByType("input").props.onChange({ target: { value: "test-secret-value" } }); });
  await act(async () => { view.root.findByType("form").props.onSubmit({ preventDefault() {} }); });
  assert.equal(view.root.findByType("input").props.value, "");
  assert.doesNotMatch(JSON.stringify(view.toJSON()), /test-secret-value/);
  assert.match(JSON.stringify(view.toJSON()), /Configured/);
  assert.deepEqual(calls[0], { tenantId: "a", environment: "local", name: requests[0]!.name, expectedRevision: "", value: "test-secret-value" });
  await act(async () => { view.root.findAllByType("button").find(button => button.children.includes("Remove value"))!.props.onClick(); });
  assert.deepEqual(calls[1], { tenantId: "a", environment: "local", name: requests[0]!.name, expectedRevision: "saved" });
  assert.match(JSON.stringify(view.toJSON()), /Not configured/);
  await act(async () => { view.unmount(); });
});

/** Error/scope regression: stale writes clear input and require refresh; another environment starts with a blank form. */
it("clears secret input on failure and when the environment changes", async () => {
  const client = { getDeploymentSecrets: async () => ({ revision: "", configuredNames: [] }),
    saveDeploymentSecret: async () => { throw new Error("SECRET_REVISION_CONFLICT: refresh"); } };
  let view!: ReactTestRenderer;
  const props = { client, tenantId: "a", targetKind: "local-compose", requests };
  await act(async () => { view = create(<DeploymentSecretCard {...props} environment="one" />); });
  await act(async () => { view.root.findByType("input").props.onChange({ target: { value: "test-private" } }); });
  await act(async () => { view.root.findByType("form").props.onSubmit({ preventDefault() {} }); });
  assert.doesNotMatch(JSON.stringify(view.toJSON()), /test-private/);
  assert.match(JSON.stringify(view.toJSON()), /SECRET_REVISION_CONFLICT/);
  assert.equal(view.root.findByType("input").props.disabled, true);
  await act(async () => { view.update(<DeploymentSecretCard {...props} environment="two" />); });
  assert.equal(view.root.findByType("input").props.value, "");
  assert.equal(view.root.findByType("input").props.disabled, false);
  await act(async () => { view.unmount(); });
});

/** External target stores cannot be mistaken for a local simulated secret vault. */
it("keeps external target secret stores operator-owned", async () => {
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<DeploymentSecretCard client={{}} tenantId="a" environment="cloud" targetKind="k8s" requests={requests} />); });
  assert.equal(view.root.findAllByType("input").length, 0);
  assert.match(JSON.stringify(view.toJSON()), /managed by its operator/);
  await act(async () => { view.unmount(); });
});

/** HTTP-shape regression: an older server/stand-in's object or list response must not crash the workbench. */
it("shows malformed metadata as an error without unmounting the card", async () => {
  const client = { getDeploymentSecrets: async () => [] as unknown as { revision: string; configuredNames: string[] } };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<DeploymentSecretCard client={client} tenantId="a" environment="local" targetKind="local-compose" requests={requests} />); });
  assert.match(JSON.stringify(view.toJSON()), /invalid deployment secret metadata/);
  assert.equal(view.root.findByType("input").props.disabled, true);
  await act(async () => { view.unmount(); });
});
