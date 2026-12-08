import { zip, type Zippable } from "fflate";

const MAX_EXPANDED = 64 * 1024 * 1024;
const MAX_ARCHIVE = 16 * 1024 * 1024;

/** Adapter: packages browser-granted configuration files for the existing immutable runtime-input upload port. */
export async function runtimeFolderArchive(files: readonly File[]): Promise<File> {
  if (files.length === 0 || files.length > 5000) throw new Error("Choose a configuration folder containing 1..5000 files.");
  let root: string | undefined;
  let expanded = 0;
  const names = new Set<string>();
  // Validate the complete selection before reading bytes; browser selection does not grant arbitrary host filesystem access.
  const selected = files.map(file => {
    const parts = (file.webkitRelativePath ?? "").split("/");
    const selectedRoot = parts.shift();
    if (!selectedRoot || parts.length === 0 || (root !== undefined && root !== selectedRoot))
      throw new Error("Select one folder; files must include their browser-provided relative paths.");
    root = selectedRoot;
    const path = parts.join("/");
    if (path.length > 512 || parts.length > 32 || parts.some(part => !/^[A-Za-z0-9_.-]+$/.test(part) || part === "." || part === "..") || names.has(path))
      throw new Error("Configuration paths must be unique, safe relative names (letters, digits, underscore, dot or hyphen), at most 32 levels and 512 characters.");
    // Secret-mount convention (unfurl-deployment LLD-deployment-lifecycle): refused, never skipped, before any byte is read.
    // The selected root is checked too, before it is stripped: selecting a secrets folder itself would otherwise package
    // its files at the archive root, hiding the secrets-folder context from Fabric's own check.
    if ([selectedRoot, ...parts.slice(0, -1)].some(part => part.toLowerCase() === "secrets"))
      throw new Error(`Runtime configuration cannot include ${selectedRoot}/${path}: files inside a secrets folder belong in Configure deployment secrets.`);
    names.add(path); expanded += file.size;
    if (expanded > MAX_EXPANDED) throw new Error("Configuration folder exceeds the 64 MiB expanded limit.");
    return { file, path };
  }).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  // Reject a file/directory collision before building ZIP entries; Fabric uses the same confined extraction model.
  for (const { path } of selected) {
    const parts = path.split("/"); parts.pop();
    while (parts.length) {
      if (names.has(parts.join("/"))) throw new Error("A configuration file conflicts with a directory path.");
      parts.pop();
    }
  }
  const entries: Zippable = Object.create(null) as Zippable;
  for (const { file, path } of selected) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength !== file.size) throw new Error("A selected configuration file changed while being read; select the folder again.");
    entries[path] = [bytes, { mtime: new Date(1980, 0, 1) }];
  }
  const archive = await new Promise<Uint8Array>((resolve, reject) => {
    zip(entries, { level: 6 }, (error, bytes) => error ? reject(new Error("Configuration folder could not be packaged.")) : resolve(bytes));
  });
  if (archive.byteLength === 0 || archive.byteLength > MAX_ARCHIVE) throw new Error("Packaged runtime ZIP exceeds the 16 MiB upload limit.");
  return new File([new Uint8Array(archive)], "runtime-configuration.zip", { type: "application/zip" });
}
