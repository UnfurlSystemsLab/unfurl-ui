import { it } from "node:test";
import assert from "node:assert/strict";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { renderToString } from "react-dom/server";
import { StudioApiError, type StudioConfigurationExportRecord, type StudioDeploymentOperation } from "@unfurl/fabric-validation-client";
import { BoundConfigurationDownload, CONFIGURATION_OPTION, ConfigurationExportCard, ConfigurationExportsList, SeedStateList,
  exportOutcomes, readExportRecords, seedStates } from "./ConfigurationExports.js";
import { EnvironmentFormFields } from "./environmentEditor.js";
import { emptyEnvironmentForm } from "./environments.js";

const reference = `sha256:${"c".repeat(64)}`;
const applied: StudioDeploymentOperation = { id: "deployment-1", environment: "dev", contractHash: "d".repeat(64), environmentHash: "e".repeat(64),
  status: "SUCCEEDED", action: "APPLY", updatedAt: "now", message: "Applied" };
const record: StudioConfigurationExportRecord = { reference, manifestSha256: "f".repeat(64), contractHash: "d".repeat(64),
  source: { environment: "dev", deploymentId: "deployment-1" },
  components: [{ claimUri: "urn:unfurl:foundry", claimVersion: "1.0.0", state: "INCLUDED", files: 2, bundleDigest: "a".repeat(64) }],
  notExportable: [{ claimUri: "urn:unfurl:flow", claimVersion: "1.0.0", reason: "NOT_DECLARED" }], createdAt: "2026-12-17T00:00:00Z" };
const buttonNamed = (view: ReactTestRenderer, text: string) =>
  view.root.findAllByType("button").find(item => item.children.join("").startsWith(text))!;

/** The export starts on the current successful deployment, and an uncertain answer keeps its operation identity. */
it("exports from the current deployment and retries an unconfirmed start as the same operation", async () => {
  const requests: { deploymentId: string; operationId: string }[] = []; let view!: ReactTestRenderer;
  await act(async () => { view = create(<ConfigurationExportCard client={{
    deploymentHistory: async () => [applied, { ...applied, id: "older" }],
    startConfigurationExport: async request => { requests.push(request); throw new Error("connection interrupted"); }
  }} tenantId="tenant" environment="dev" />); });
  await act(async () => { buttonNamed(view, "Export authored configuration").props.onClick(); });
  await act(async () => { buttonNamed(view, "Export authored configuration").props.onClick(); });
  assert.equal(requests.length, 2);
  assert.equal(requests[0]!.deploymentId, "deployment-1");
  assert.deepEqual(requests[0], requests[1]);
  await act(async () => view.unmount());
});

/** A refusal releases the identity, and the next start is a new operation; without a deployment nothing can start. */
it("releases a refused start and offers nothing without a successful deployment", async () => {
  const ids: string[] = []; let view!: ReactTestRenderer;
  await act(async () => { view = create(<ConfigurationExportCard client={{
    deploymentHistory: async () => [applied],
    startConfigurationExport: async request => { ids.push(request.operationId);
      throw new StudioApiError("refused", 400, { error: "CONFIGURATION_EXPORT_SOURCE_INVALID: redeploy" }); }
  }} tenantId="tenant" environment="dev" />); });
  await act(async () => { buttonNamed(view, "Export authored configuration").props.onClick(); });
  await act(async () => { buttonNamed(view, "Export authored configuration").props.onClick(); });
  assert.notEqual(ids[0], ids[1]);
  await act(async () => view.unmount());

  await act(async () => { view = create(<ConfigurationExportCard client={{
    deploymentHistory: async () => [{ ...applied, status: "FAILED" }], startConfigurationExport: async () => applied
  }} tenantId="tenant" environment="dev" />); });
  assert.equal(buttonNamed(view, "Export authored configuration").props.disabled, true);
  assert.match(JSON.stringify(view.toJSON()), /Deploy successfully to this environment/);
  await act(async () => view.unmount());
});

/** An export's result shows Fabric's code, the reference, and every component's outcome; a failure says nothing was stored. */
it("shows each export's code, reference and component outcomes", async () => {
  const outcomes = JSON.stringify([
    { claimUri: "urn:unfurl:foundry", claimVersion: "1.0.0", state: "INCLUDED", files: 2, bundleDigest: "a".repeat(64) },
    { claimUri: "urn:unfurl:flow", claimVersion: "1.0.0", state: "NOT_DECLARED", files: 0 }]);
  const exported: StudioDeploymentOperation = { ...applied, id: "export-1", action: "CONFIGURATION_EXPORT", sourceDeploymentId: applied.id,
    observations: { "configuration.code": "CONFIGURATION_EXPORTED", "configuration.reference": reference, "configuration.components": outcomes } };
  const failed: StudioDeploymentOperation = { ...exported, id: "export-2", status: "FAILED", observations: {
    "configuration.code": "CONFIGURATION_INVALID", "configuration.components": JSON.stringify([{ claimUri: "urn:unfurl:foundry",
      claimVersion: "1.0.0", state: "FAILED", files: 0, code: "CONFIGURATION_INVALID", detail: "file path refused" }]) } };
  assert.equal(exportOutcomes(exported).length, 2);
  assert.deepEqual(exportOutcomes({ ...exported, observations: { "configuration.components": "not json" } }), []);
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<ConfigurationExportCard client={{ deploymentHistory: async () => [failed, exported, applied] }}
    tenantId="tenant" environment="dev" />); });
  const text = JSON.stringify(view.toJSON());
  assert.match(text, /CONFIGURATION_EXPORTED/);
  assert.match(text, new RegExp(reference));
  assert.match(text, /Included, 2 files, bundle aaaaaaaaaaaa/);
  assert.match(text, /Not exportable/);
  assert.match(text, /Failed CONFIGURATION_INVALID: file path refused/);
  assert.match(text, /Nothing was stored/);
  await act(async () => view.unmount());
});

/** The list shows each record; a download fetches verified bytes through the client and hands them to the browser. */
it("lists stored exports and downloads one through the client", async () => {
  const downloads: unknown[] = []; const clicked: string[] = [];
  const previousDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { createElement: () => {
    const link = { href: "", download: "", click: () => clicked.push(link.download) }; return link; } };
  try {
    let listed: readonly StudioConfigurationExportRecord[] = []; let view!: ReactTestRenderer;
    await act(async () => { view = create(<ConfigurationExportsList client={{
      listConfigurationExports: async () => [record],
      downloadConfigurationExport: async request => { downloads.push(request); return new Uint8Array([0x50, 0x4b, 3, 4]); }
    }} tenantId="tenant" onRecords={records => { listed = records; }} />); });
    const text = JSON.stringify(view.toJSON());
    assert.match(text, /from dev, deployment deployme \u00b7 contract dddddddddddd/);
    assert.match(text, /urn:unfurl:flow@1.0.0: Not exportable/);
    assert.equal(listed.length, 1);
    await act(async () => { buttonNamed(view, "Download cccccccccccc").props.onClick(); });
    assert.deepEqual(downloads, [{ tenantId: "tenant", reference }]);
    assert.deepEqual(clicked, ["configuration-cccccccccccc.zip"]);
    await act(async () => view.unmount());
  } finally {
    (globalThis as { document?: unknown }).document = previousDocument;
  }
  assert.throws(() => readExportRecords([{ reference: "not a reference" }]), /invalid/);
});

/** The environment binds an export in its own field, never as a duplicate Options row; Fabric's problem is shown there. */
it("binds an export as the runtime-input configuration option and places its problems", () => {
  const html = renderToString(<EnvironmentFormFields form={{ ...emptyEnvironmentForm(), kind: "local-compose",
    options: [{ key: CONFIGURATION_OPTION, value: reference }] }} creating={false} saving={false} exports={[record]}
    problems={[{ path: `target.options.${CONFIGURATION_OPTION}`, message: "CONFIGURATION_INVALID: the configuration export has no manifest.json" }]}
    onChange={() => {}} onSave={() => {}} onCancel={() => {}} />);
  assert.match(html, /Authored configuration/);
  assert.equal(html.match(new RegExp(`value="${reference}"`, "g"))?.length, 2, "the field and its one offered export");
  assert.equal(html.match(/CONFIGURATION_INVALID/g)?.length, 1, "shown once, at the field");
  assert.match(html, /Clear authored configuration/);
});

/** The bound export is offered beside the contract artifacts only when bound by reference. */
it("offers the bound export beside the contract artifacts", () => {
  const client = { downloadConfigurationExport: async () => new Uint8Array() };
  assert.match(renderToString(<BoundConfigurationDownload client={client} tenantId="tenant" options={{ [CONFIGURATION_OPTION]: reference }} />),
    /Download bound configuration export cccccccccccc/);
  assert.equal(renderToString(<BoundConfigurationDownload client={client} tenantId="tenant" options={{ configurationPath: "/operator/folder" }} />), "");
  assert.equal(renderToString(<BoundConfigurationDownload client={client} tenantId="tenant" options={undefined} />), "");
});

/** Each seed observation is shown in words; not observed is a note, and an unusable request is said once. */
it("shows the seed state per component from the deployment's observations", () => {
  const observations = {
    "configurationSeed.foundry": "NOT_APPLIED_STORE_NOT_EMPTY", "configurationSeed.foundry.bundleDigest": "a".repeat(64),
    "configurationSeed.foundry.recordedDigest": "b".repeat(64),
    "configurationSeed.agents": "APPLIED", "configurationSeed.agents.bundleDigest": "a".repeat(64),
    "configurationSeed.other": "UNOBSERVED", "configurationSeed.other.reason": "NO_WORKER",
    "configurationSeed.remote": "UNOBSERVED", "configurationSeed.remote.reason": "UNREACHABLE",
    "configurationSeed.empty": "NONE", "test.baseline": "f".repeat(64) };
  assert.deepEqual(seedStates(observations).states.map(seed => seed.service), ["agents", "empty", "foundry", "other", "remote"]);
  const html = renderToString(<SeedStateList observations={observations} />);
  assert.match(html, /agents: Applied \(bundle aaaaaaaaaaaa\)/);
  assert.match(html, /empty: None: nothing was delivered for this tenant/);
  assert.match(html, /class="studio-warning">foundry: Not applied: the component already has configuration \(delivered aaaaaaaaaaaa, recorded bbbbbbbbbbbb\)/);
  assert.match(html, /other: Not observed: no execution worker ran this deployment/);
  assert.match(html, /remote: Not observed: the read answered UNREACHABLE/);
  assert.doesNotMatch(html, /test.baseline/);
  assert.match(renderToString(<SeedStateList observations={{ configurationSeed: "REQUEST_INVALID" }} />), /seed request could not be used/);
  assert.equal(renderToString(<SeedStateList observations={{ "test.baseline": "x" }} />), "");
});
