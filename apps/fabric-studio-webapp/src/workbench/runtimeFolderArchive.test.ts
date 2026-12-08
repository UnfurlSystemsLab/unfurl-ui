import { it } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import { randomFillSync } from "node:crypto";
import { runtimeFolderArchive } from "./runtimeFolderArchive.js";

/** Browser file fixture preserves webkitRelativePath independently of its leaf filename. */
function selected(path: string, text = "configuration"): File {
  const file = new File([text], path.split("/").at(-1)!);
  Object.defineProperty(file, "webkitRelativePath", { value: path });
  return file;
}

/** The selected wrapper directory is stripped and every nested configuration byte is retained in the upload archive. */
it("automatically packages folder contents with the expected root", async () => {
  const zip = await runtimeFolderArchive([selected("deployment/profiles/runtime.yaml", "profile: local"), selected("deployment/agents/agent.json", "{}")]);
  assert.equal(zip.type, "application/zip");
  const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.deepEqual(Object.keys(entries).sort(), ["agents/agent.json", "profiles/runtime.yaml"]);
  assert.equal(strFromU8(entries["profiles/runtime.yaml"]!), "profile: local");
  assert.equal(strFromU8(entries["agents/agent.json"]!), "{}");
});

/** Unsafe, duplicate, colliding and unsupported selections refuse before reading any file bytes. */
it("refuses invalid selections before reading files", async () => {
  const cases = [[], [selected("file.yaml")], [selected("one/a"), selected("two/b")],
    [selected("root/../escape")], [selected("root/a b")], [selected("root/a"), selected("root/a")],
    [selected("root/a"), selected("root/a/child")], [selected("root/" + "a/".repeat(32) + "file")],
    [selected("root/" + "a".repeat(513))], Array.from({ length: 5001 }, (_, index) => selected("root/f" + index))];
  for (const files of cases) {
    for (const file of files) file.arrayBuffer = async () => { throw new Error("Must validate before reading"); };
    await assert.rejects(runtimeFolderArchive(files), error => error instanceof Error && !error.message.includes("Must validate before reading"));
  }
  const oversized = selected("root/large"); Object.defineProperty(oversized, "size", { value: 64 * 1024 * 1024 + 1 });
  await assert.rejects(runtimeFolderArchive([oversized]), /64 MiB/);
});

/** Files inside any secrets folder refuse before any byte is read; names that merely mention secrets remain configuration. */
it("refuses files inside secrets folders before reading", async () => {
  for (const path of ["deployment/secrets/.gitignore", "deployment/quickstart/secrets/tenant-local/providers/google-api-key", "deployment/a/SECRETS/key"]) {
    const files = [selected("deployment/profiles/runtime.yaml"), selected(path)];
    for (const file of files) file.arrayBuffer = async () => { throw new Error("Must validate before reading"); };
    await assert.rejects(runtimeFolderArchive(files), (error: unknown) => error instanceof Error
      && error.message.includes("inside a secrets folder") && error.message.includes(path.slice("deployment/".length)));
  }
  // Selecting a secrets folder itself is refused too: its root is checked before it is stripped from archive paths.
  for (const path of ["secrets/api-key", "Secrets/providers/key"]) {
    const file = selected(path);
    file.arrayBuffer = async () => { throw new Error("Must validate before reading"); };
    await assert.rejects(runtimeFolderArchive([file]), (error: unknown) => error instanceof Error
      && error.message.includes("inside a secrets folder") && error.message.includes(path));
  }
  const zip = await runtimeFolderArchive([selected("deployment/secrets", "plain"), selected("deployment/config/secrets.yaml", "plain")]);
  assert.deepEqual(Object.keys(unzipSync(new Uint8Array(await zip.arrayBuffer()))), ["config/secrets.yaml", "secrets"]);
});

/** Incompressible files must not bypass the backend archive cap; the asynchronous encoder also exercises its worker path. */
it("bounds the resulting archive size", async () => {
  const file = new File([randomFillSync(new Uint8Array(16 * 1024 * 1024 + 1))], "random");
  Object.defineProperty(file, "webkitRelativePath", { value: "root/random" });
  await assert.rejects(runtimeFolderArchive([file]), /16 MiB/);
});

/** Stable archive ordering depends only on path code units and bytes, never locale collation or selection order. */
it("produces identical archive bytes for reordered folder selections", async () => {
  const files = [selected("root/Z.yaml", "Z"), selected("root/a.yaml", "a"), selected("root/_config.yaml", "underscore")];
  const first = new Uint8Array(await (await runtimeFolderArchive(files)).arrayBuffer());
  const second = new Uint8Array(await (await runtimeFolderArchive([...files].reverse())).arrayBuffer());
  assert.deepEqual(first, second);
  assert.deepEqual(Object.keys(unzipSync(first)), ["Z.yaml", "_config.yaml", "a.yaml"]);
});
