import { it } from "node:test";
import assert from "node:assert/strict";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { unzipSync, strFromU8 } from "fflate";
import { EnvironmentEditor } from "./environmentEditor.js";
import type { WorkbenchComposition } from "./useWorkbenchComposition.js";

/** Component integration: directory selection packages exact bytes and pins the returned immutable reference in the environment form. */
it("packages a selected folder and saves its uploaded runtime reference", async () => {
  let archive: Blob | undefined;
  let saved: unknown;
  const composition = {
    tenantId: "tenant", data: { environments: [] },
    secretClient: {
      deploymentTargets: async () => [],
      uploadDeploymentRuntimeInput: async (request: { tenantId: string; archive: Blob }) => {
        assert.equal(request.tenantId, "tenant"); archive = request.archive;
        return { reference: "sha256:" + "a".repeat(64) };
      }
    }, commands: { saveEnvironment: async (request: unknown) => { saved = request; return { status: "SAVED" }; } }
  } as unknown as WorkbenchComposition;
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<EnvironmentEditor composition={composition} />); });
  await act(async () => { view.root.findAllByType("button").find(button => button.children.includes("New environment"))!.props.onClick(); });
  const folder = () => view.root.findAllByType("input").find(input => input.props.webkitdirectory !== undefined)!;
  assert.ok(folder());
  await act(async () => { view.root.findAllByType("input").find(input => input.props.placeholder?.startsWith("Operator input"))!.props.onChange({ target: { value: "foundryDeploymentRootPath" } }); });
  const file = new File(["profile: configured"], "runtime.yaml");
  Object.defineProperty(file, "webkitRelativePath", { value: "deployment/profiles/runtime.yaml" });
  await act(async () => {
    folder().props.onChange({ target: { files: [file], value: "selected" } });
    // ZIP callback is asynchronous; wait for the upload before examining the editor's saved reference.
    for (let attempt = 0; attempt < 100 && !archive; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
  });
  assert.ok(archive);
  assert.equal(strFromU8(unzipSync(new Uint8Array(await archive.arrayBuffer()))["profiles/runtime.yaml"]!), "profile: configured");
  const form = view.root.findByType("form");
  await act(async () => { form.props.onSubmit({ preventDefault() {} }); });
  assert.equal((saved as { target: { options: Record<string, string> } }).target.options["runtimeInput.foundryDeploymentRootPath"], "sha256:" + "a".repeat(64));
  await act(async () => view.unmount());
});
