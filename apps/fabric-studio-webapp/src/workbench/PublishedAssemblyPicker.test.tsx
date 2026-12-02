import { it } from "node:test";
import assert from "node:assert/strict";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { createHttpStudioFabricClient, createMockStudioApiFetch } from "@unfurl/fabric-validation-client";
import { PublishedAssemblyPicker } from "./PublishedAssemblyPicker.js";

/** Fixture Factory: local client with deterministic release reads and a controlled fork boundary. */
function client() {
  return { ...createHttpStudioFabricClient({ baseUrl: "http://fixture.test", fetch: createMockStudioApiFetch() }),
    listPublishedAssemblies: async () => [{ id: "foundry", uri: "urn:test:foundry", version: "1.0.0", family: "foundry-only", profile: "default" }],
    loadReleaseOrigin: async () => ({}) };
}

it("navigates only after a committed fork, and keeps a refused fork visible", async () => {
  const opened: string[] = [];
  const calls: unknown[] = [];
  let refuse = true;
  const api = { ...client(), forkPublishedAssembly: async (request: unknown) => {
    calls.push(request);
    if (refuse) throw new Error("ASSEMBLY_EXISTS");
    return {} as Awaited<ReturnType<NonNullable<ReturnType<typeof client>["forkPublishedAssembly"]>>>;
  } };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<PublishedAssemblyPicker client={api} tenantId="a" assemblyId="old" onOpen={(_tenant, assembly) => opened.push(assembly)} />); });
  await act(async () => { view.root.findByType("select").props.onChange({ target: { value: "foundry" } });
    view.root.findAllByType("input")[0]!.props.onChange({ target: { value: "expanded" } }); });
  const submit = () => view.root.findAllByType("button").find(button => button.children.includes("Create editable draft"))!;
  await act(async () => { await submit().props.onClick(); });
  // The click intentionally starts an asynchronous command; flush its completion before reading status.
  await act(async () => {});
  assert.deepEqual(opened, []);
  assert.match(JSON.stringify(view.toJSON()), /ASSEMBLY_EXISTS/);
  refuse = false;
  await act(async () => { await submit().props.onClick(); });
  await act(async () => {});
  assert.deepEqual(opened, ["expanded"]);
  assert.equal(calls.length, 2);
  await act(async () => { view.unmount(); });
});

/** Regression: malformed HTTP payloads become an error card, never a render-time releases.map exception. */
it("keeps the picker mounted when release metadata is not a list", async () => {
  const api = { ...client(), listPublishedAssemblies: async () => ({ nodes: [], edges: [] }) as unknown as Awaited<ReturnType<NonNullable<ReturnType<typeof client>["listPublishedAssemblies"]>>> };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<PublishedAssemblyPicker client={api} tenantId="a" assemblyId="old" onOpen={() => { throw new Error("must not navigate"); }} />); });
  assert.match(JSON.stringify(view.toJSON()), /must be a list/);
  assert.equal(view.root.findAllByType("select").length, 0);
  assert.equal(view.root.findAllByType("section").length, 1);
  await act(async () => { view.unmount(); });
});
