import { chromium } from "playwright";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve, join, dirname, basename } from "node:path";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { pathToFileURL } from "node:url";

const base = "http://127.0.0.1:5187";
const server = spawn(process.execPath, [resolve("node_modules/vite/bin/vite.js"), "--host", "127.0.0.1", "--port", "5187", "--strictPort"],
  { cwd: resolve("apps/host-shell"), windowsHide: true, stdio: "ignore" });
let browser;
let folderFixtures;
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error("Test server exited, check that port 5187 is free");
    try { if ((await fetch(base)).ok) { ready = true; break; } } catch { /* Startup race only. */ }
    await new Promise(done => setTimeout(done, 100));
  }
  assert.ok(ready, "Test server did not start");
  browser = await chromium.launch({ headless: true, args: ["--disable-gpu", "--disable-software-rasterizer"] });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    for (const [tenant, label] of [["tenant-a", "Private A"], ["tenant-b", "Private B"]]) {
      localStorage.setItem(`unfurl-studio-draft-inventory:${tenant}:assembly-one`, JSON.stringify({
        components: [{ catalogEntryId: "com.unfurl:storage:1.0", label, status: "ADDED" }]
      }));
    }
  });
  // Fabric's list answers are arrays: the tenant's files and its deployment environments (P2d), none here. Each
  // tenant's assembly list names no open draft (LLD-fabric-studio-api, The open draft).
  let malformedReleases = false;
  await page.route("**/studio/**", route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/signing-key")) return route.fulfill({ json: { configured: false, source: "NONE", fingerprint: "", publicKeyPem: "", trusted: false } });
    if (url.pathname.endsWith("/published-assemblies") && malformedReleases) return route.fulfill({ json: { nodes: [], edges: [] } });
    if (/\/files|\/deployment-environments|\/published-assemblies/.test(url.pathname)) return route.fulfill({ json: [] });
    if (url.pathname.endsWith("/fork-release")) return route.fulfill({ json: {} });
    if (url.pathname.endsWith("/assemblies")) return route.fulfill({ json: { tenantId: url.pathname.split("/")[3], assemblies: [] } });
    if (url.pathname.includes("/catalog")) return route.fulfill({ json: { catalogHash: "hash", entries: [] } });
    return route.fulfill({ json: { nodes: [], edges: [], warnings: [] } });
  });
  // Each tenant's browser copy of the inventory is its own (Studio LLD §4.3 rule 6). With no open draft in Fabric,
  // opening a tenant clears only that tenant's copy, and neither stale copy is ever shown: the inventory is Fabric's.
  const cachedLabel = tenant => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "{}").components?.[0]?.label ?? null,
    `unfurl-studio-draft-inventory:${tenant}:assembly-one`);
  await page.goto(`${base}/components/fabric-studio/workspace?tenantId=tenant-a&assemblyId=assembly-one`);
  await page.getByRole("button", { name: "Apply workspace scope" }).waitFor();
  await page.getByText("Start a New Draft to add components.", { exact: false }).waitFor();
  assert.equal(await cachedLabel("tenant-a"), null, "tenant-a's copy is cleared: it has no open draft");
  assert.equal(await cachedLabel("tenant-b"), "Private B", "tenant-b's copy is untouched");
  assert.doesNotMatch(await page.locator("body").innerText(), /Private A|Private B/);
  await page.getByLabel("Tenant", { exact: true }).fill("tenant-b");
  await page.getByRole("button", { name: "Apply workspace scope" }).click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("unfurl-studio-draft-inventory:tenant-b:assembly-one") ?? "{}").components?.length === 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /Private A|Private B/);
  // Studio's navigation is the workbench, catalog and help (HLD-D §6.2).
  const studioLinks = await page.locator("nav a[href^='/components/fabric-studio/']")
    .evaluateAll(links => links.map(link => new URL(link.href).pathname.split("/").pop()));
  assert.deepEqual(studioLinks, ["workspace", "catalog", "help"]);
  // Views the composition has no data for are listed with their reason, never shown empty (Studio LLD §5.1).
  await page.getByText("More views", { exact: true }).click();
  // With no draft open, Data & State says it reads the open draft session (Studio LLD §3.2, P2b typed views).
  await page.locator(".workbench-subbar li", { hasText: "Data & State" })
    .getByText("reads the open draft session; start or open a draft.", { exact: false }).waitFor();
  // Each retired route lands on the workbench with its mapped view state and keeps its own parameters (LLD §5.3).
  for (const [route, expected] of [
    ["graph", { view: "flow", renderer: "2d" }],
    ["deployment-planner", { view: "topology", policy: "all-shapes" }],
    ["signing", { view: "flow", overlays: "security", panel: "compile" }],
    ["audit", { view: "flow", overlays: "compliance", panel: "compile" }],
    ["intents", { view: "flow", panel: "history" }],
    ["diff", { view: "flow", panel: "compile" }]
  ]) {
    await page.goto(`${base}/components/fabric-studio/${route}?tenantId=tenant-a&assemblyId=assembly-one${route === "deployment-planner" ? "&policy=all-shapes" : ""}`);
    await page.waitForURL(url => url.pathname === "/components/fabric-studio/workspace");
    const params = new URL(page.url()).searchParams;
    for (const [key, value] of Object.entries({ tenantId: "tenant-a", ...expected })) assert.equal(params.get(key), value, `${route}: ${key}`);
  }
  await page.goto(`${base}/components/fabric-studio/intents?tenantId=tenant-a&assemblyId=assembly-one`);
  await page.getByText("Start or open a draft to see its validated intent history.", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Compile & Sign", exact: true }).click();
  await page.getByRole("button", { name: "Generate signing key", exact: true }).waitFor();
  assert.ok(await page.getByRole("region", { name: "Signing key", exact: true }).isVisible());
  assert.deepEqual(errors, []);

  // A malformed listing stays inside the picker error card and never unmounts the Studio workspace.
  malformedReleases = true;
  await page.goto(`${base}/components/fabric-studio/workspace?tenantId=tenant-a&assemblyId=assembly-one`);
  await page.getByText("Published assemblies response must be a list", { exact: false }).waitFor();
  assert.ok(await page.getByLabel("Tenant", { exact: true }).isVisible());
  assert.deepEqual(errors, []);
  malformedReleases = false;

  // Regression (Studio LLD §4.3 rule 6, §6): loading an assembly snapshot replaces the open session. A compile of the
  // previous session must not survive, even at the same revision, and the snapshot's layout must be shown and saved.
  const { createMockStudioApiFetch } = await import(pathToFileURL(resolve("packages/fabric-validation-client/dist/index.js")).href);
  const mockFetch = createMockStudioApiFetch();
  const snapshotPage = await browser.newPage();
  const layoutWrites = [];
  let failCompile = false;
  let failProjection = false;
  await snapshotPage.route("**/studio/**", async route => {
    const request = route.request();
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/layout")) layoutWrites.push(JSON.parse(request.postData() ?? "{}"));
    if (failProjection && new URL(request.url()).pathname.endsWith("/dynamic-dcp")) {
      return route.fulfill({ status: 503, json: { error: "projection unavailable" } });
    }
    if (failCompile && request.method() === "POST" && new URL(request.url()).pathname.endsWith("/compile")) {
      return route.fulfill({ status: 503, json: { error: "compile unavailable" } });
    }
    const response = await mockFetch(request.url(), { method: request.method(), body: request.postData() ?? undefined });
    return route.fulfill({ status: response.status, json: response.ok ? await response.json() : { error: response.statusText } });
  });
  const assemblyProjection = snapshotPage.waitForResponse(response => new URL(response.url()).pathname.endsWith("/dynamic-dcp")
    && !new URL(response.url()).searchParams.has("sessionId"));
  await snapshotPage.goto(`${base}/components/fabric-studio/workspace?tenantId=tenant-local&assemblyId=assembly-demo&panel=compile`);
  await assemblyProjection;
  await snapshotPage.waitForFunction(() => !document.body.innerText.includes("Loading Fabric's projection"));
  // Regression (§4.3 rule 6): when the projection for the new session fails to load, the assembly's earlier projection is
  // named as out of date and never drawn as the draft's; Retry loads the current one.
  failProjection = true;
  await snapshotPage.getByRole("button", { name: "New Draft" }).click();
  await snapshotPage.getByText("synced at revision 7", { exact: false }).waitFor();
  await snapshotPage.getByText("could not be loaded", { exact: false }).waitFor();
  assert.match(await snapshotPage.locator(".workbench-stage-empty").innerText(),
    /revision 7 of session studio-session-123 could not be loaded[\s\S]*for assembly assembly-demo, is out of date and is not shown/);
  assert.equal(await snapshotPage.locator(".composition-plane").count(), 0, "the out-of-date projection is not drawn");
  failProjection = false;
  await snapshotPage.getByRole("button", { name: "Retry", exact: true }).click();
  // The current projection loads: the new draft has no components yet, so the stage says so (Studio LLD 5.6) instead of
  // naming a failure or drawing the parent and assembly frames.
  await snapshotPage.waitForFunction(() => document.querySelector(".workbench-stage-empty")?.textContent?.includes("no components yet"));
  assert.doesNotMatch(await snapshotPage.locator(".workbench-stage-empty").innerText(), /could not be loaded/);
  await snapshotPage.getByRole("button", { name: "Compile & Validate" }).click();
  await snapshotPage.getByText("7 of session studio-session-123", { exact: true }).waitFor();
  // A signed retry at the same revision must clear the old unsigned result even when the request fails.
  await snapshotPage.getByLabel("Request signed compile", { exact: true }).check();
  failCompile = true;
  await snapshotPage.getByRole("button", { name: "Compile & Validate" }).click();
  await snapshotPage.getByRole("alert").filter({ hasText: "Compile failed:" }).waitFor();
  assert.equal(await snapshotPage.getByText("7 of session studio-session-123", { exact: true }).count(), 0);
  failCompile = false;
  await snapshotPage.getByRole("button", { name: "Compile & Validate" }).click();
  await snapshotPage.getByText("7 of session studio-session-123", { exact: true }).waitFor();
  // Regression (§4.3 rule 6): after a policy change, a failed compile must not re-pin the earlier result to the new policy.
  await snapshotPage.getByRole("tab", { name: "Substrate & Topology" }).click();
  await snapshotPage.getByRole("button", { name: "Remote microservice", exact: true }).click();
  await snapshotPage.getByText("with a different deployment policy", { exact: false }).first().waitFor();
  failCompile = true;
  await snapshotPage.getByRole("button", { name: "Compile & Validate" }).click();
  await snapshotPage.getByText("FABRIC_REQUEST_FAILED", { exact: true }).waitFor();
  assert.equal(await snapshotPage.getByText("7 of session studio-session-123", { exact: true }).count(), 0,
    "a failed compile does not make the earlier result current");
  assert.ok(await snapshotPage.getByRole("alert").filter({ hasText: "Compile failed:" }).count() > 0);
  assert.equal(await snapshotPage.getByText("COMPILE_READY", { exact: true }).count(), 0, "no compile card from an out-of-date result");
  failCompile = false;
  await snapshotPage.getByRole("button", { name: "Compile & Validate" }).click();
  await snapshotPage.getByText("7 of session studio-session-123", { exact: true }).waitFor();
  assert.equal(await snapshotPage.getByText("FABRIC_REQUEST_FAILED", { exact: true }).count(), 0, "the next success clears the failure");
  await snapshotPage.getByRole("tab", { name: "Flow & Composition" }).click();
  const imported = {
    tenantId: "tenant-local", assemblyId: "assembly-demo",
    assembly: { tenantId: "tenant-local", assemblyId: "assembly-demo", targetApplicationName: "Imported", defaultDeploymentTarget: "",
      needsId: "", deploymentShape: "CONTAINERIZED_SERVICE", currentCandidateId: "", sceneRevision: 7 },
    layout: { tenantId: "tenant-local", assemblyId: "assembly-demo", semanticZoomLevel: "ASSEMBLY_DCP", selectedSurface: "substrate",
      camera: {}, annotations: [], activeViewpoint: "TOPOLOGY", activeOverlays: ["SECURITY"], colourOverlay: "SECURITY", renderer: "TABLE" },
    sessions: [{ tenantId: "tenant-local", assemblyId: "assembly-demo", sessionId: "studio-session-imported", baseCatalogHash: "sha256:catalog",
      sceneRevision: 7, warnings: [], intentLog: [{ type: "ADD_COMPONENT", payload: { catalogEntryId: "com.unfurl:storage:1.0" } }] }]
  };
  await snapshotPage.locator("input[type=file]").setInputFiles({ name: "assembly.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(imported)) });
  await snapshotPage.getByText("Assembly snapshot loaded for assembly-demo.", { exact: false }).waitFor();
  assert.equal(await snapshotPage.getByRole("tab", { name: "Substrate & Topology" }).getAttribute("aria-selected"), "true",
    "the snapshot's view is shown");
  assert.equal(await snapshotPage.getByRole("button", { name: "Table", exact: true }).getAttribute("aria-pressed"), "true");
  assert.equal(await snapshotPage.getByText("of session studio-session-123", { exact: false }).count(), 0,
    "the previous session's compile is cleared, even at the same revision");
  assert.equal(await snapshotPage.getByText("Out of date: the compiled contract", { exact: false }).count(), 0,
    "cleared on replacement, not merely reported out of date");
  await snapshotPage.waitForTimeout(500);
  const lastWrite = layoutWrites.at(-1);
  assert.equal(lastWrite?.activeViewpoint, "TOPOLOGY", "autosave writes the imported layout, not the previous one");
  assert.equal(lastWrite?.renderer, "TABLE");
  const inventory = () => snapshotPage.evaluate(() =>
    JSON.parse(localStorage.getItem("unfurl-studio-draft-inventory:tenant-local:assembly-demo") ?? "{}").components);
  assert.deepEqual((await inventory()).map(component => component.catalogEntryId), ["com.unfurl:storage:1.0"]);
  // Regression (§4.3 rule 6): Fabric removes the assembly's sessions on import, so a snapshot without one leaves no
  // open session: the removed session and its inventory are cleared and no command can target it.
  await snapshotPage.locator("input[type=file]").setInputFiles({ name: "empty.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...imported, sessions: [] })) });
  await snapshotPage.getByText("Start a draft to compile.", { exact: true }).waitFor();
  assert.equal(await snapshotPage.getByRole("button", { name: "Compile & Validate" }).isDisabled(), true);
  assert.equal(await snapshotPage.locator(".workbench-bottom div", { hasText: "Revision" }).locator("span").innerText(), "no draft");
  await snapshotPage.waitForFunction(() =>
    JSON.parse(localStorage.getItem("unfurl-studio-draft-inventory:tenant-local:assembly-demo") ?? "{}").components?.length === 0);

  // Regression (Studio LLD §4.3 rule 6): loading the page reopens the assembly's open draft from Fabric before anything
  // is drawn, so a refresh never loses the draft or shows the assembly-wide projection in its place. The inventory is
  // rebuilt from the session's intent log, and the browser's copy is not used.
  const { studioApiExampleSession } = await import(pathToFileURL(resolve("packages/fabric-validation-client/dist/index.js")).href);
  const reopenFetch = createMockStudioApiFetch({
    openDraftSessionId: studioApiExampleSession.sessionId,
    session: { ...studioApiExampleSession, intentLog: [{ revision: 1, collaboratorId: "alice", type: "ADD_COMPONENT",
      payload: { catalogEntryId: "com.unfurl:reopened-component:1.0" }, acceptedAt: "2026-11-28T00:00:00Z" }] }
  });
  const reopenPage = await browser.newPage();
  const projectionRequests = [];
  await reopenPage.addInitScript(() => {
    // A stale browser copy that must not be shown: the draft's inventory comes from Fabric.
    localStorage.setItem("unfurl-studio-draft-inventory:tenant-local:assembly-demo", JSON.stringify({
      components: [{ catalogEntryId: "com.unfurl:stale-browser-copy:1.0", label: "Stale Browser Copy", status: "ADDED" }]
    }));
  });
  await reopenPage.route("**/studio/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith("/dynamic-dcp")) projectionRequests.push(url.searchParams.get("sessionId") ?? "");
    const response = await reopenFetch(request.url(), { method: request.method(), body: request.postData() ?? undefined });
    return route.fulfill({ status: response.status, json: response.ok ? await response.json() : { error: response.statusText } });
  });
  for (const visit of ["first load", "refresh"]) {
    projectionRequests.length = 0;
    if (visit === "first load") {
      await reopenPage.goto(`${base}/components/fabric-studio/workspace?tenantId=tenant-local&assemblyId=assembly-demo`);
    } else {
      await reopenPage.reload();
    }
    await reopenPage.getByText("Reopened Component", { exact: false }).first().waitFor();
    await reopenPage.waitForFunction(() => !document.body.innerText.includes("Reopening your draft"));
    assert.ok(projectionRequests.length > 0, `${visit}: the draft's projection is requested`);
    assert.ok(projectionRequests.every(sessionId => sessionId === studioApiExampleSession.sessionId),
      `${visit}: every projection request names the reopened draft, never the assembly alone (${JSON.stringify(projectionRequests)})`);
    assert.equal(await reopenPage.getByText("Stale Browser Copy", { exact: false }).count(), 0, `${visit}: the browser copy is not shown`);
  }
  await reopenPage.close();

  // Studio LLD §5.8: several components are added at once, each through Fabric, in the order the palette lists them;
  // nothing already in the draft is added again; a refusal stops the run and names the entry and Fabric's reason.
  const { studioApiExampleCatalog } = await import(pathToFileURL(resolve("packages/fabric-validation-client/dist/index.js")).href);
  const multiCatalog = { ...studioApiExampleCatalog,
    entries: ["alpha", "beta", "gamma", "delta"].map(name => ({ ...studioApiExampleCatalog.entries[0], catalogEntryId: `com.unfurl:${name}:1.0` })) };
  const multiFetch = createMockStudioApiFetch({ openDraftSessionId: studioApiExampleSession.sessionId, catalog: multiCatalog });
  const multiPage = await browser.newPage();
  const addIntents = [];
  await multiPage.route("**/studio/**", async route => {
    const request = route.request();
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/intents")) {
      const body = JSON.parse(request.postData() ?? "{}");
      addIntents.push(body.payload?.catalogEntryId ?? body.catalogEntryId);
      if ((body.payload?.catalogEntryId ?? body.catalogEntryId) === "com.unfurl:delta:1.0") {
        return route.fulfill({ json: { status: "INVALID", reason: "CATALOG_ENTRY_NOT_ADMITTED", details: "delta carries no claim" } });
      }
    }
    const response = await multiFetch(request.url(), { method: request.method(), body: request.postData() ?? undefined });
    return route.fulfill({ status: response.status, json: response.ok ? await response.json() : { error: response.statusText } });
  });
  await multiPage.goto(`${base}/components/fabric-studio/workspace?tenantId=tenant-local&assemblyId=assembly-demo`);
  await multiPage.getByLabel("Select gamma:1.0").waitFor();
  await multiPage.waitForFunction(() => !document.body.innerText.includes("Reopening your draft"));
  await multiPage.getByLabel("Select gamma:1.0").check();
  await multiPage.getByLabel("Select beta:1.0").check();
  await multiPage.getByRole("button", { name: "Add selected (2)" }).click();
  await multiPage.getByText("Added 2 of 2 components.", { exact: true }).waitFor();
  assert.deepEqual(addIntents, ["com.unfurl:beta:1.0", "com.unfurl:gamma:1.0"], "the checked entries, in the palette's order");
  assert.equal(await multiPage.getByLabel("Select beta:1.0").isChecked(), false, "the checks are cleared");
  // Add all adds only what the draft lacks, alpha then delta; Fabric refuses delta, which stops the run and names it.
  await multiPage.getByRole("button", { name: "Add all (2)" }).click();
  await multiPage.getByText("Added 1 of 2 components; stopped because Delta was refused (CATALOG_ENTRY_NOT_ADMITTED: delta carries no claim).", { exact: true }).waitFor();
  assert.deepEqual(addIntents.slice(2), ["com.unfurl:alpha:1.0", "com.unfurl:delta:1.0"]);
  assert.equal(await multiPage.getByRole("button", { name: "Add all (1)" }).isEnabled(), true, "only the refused entry is left to add");
  await multiPage.close();

  // Regression (Studio LLD §5.7 rule 1): a 2D node box lays its fact lines out one below another inside the box. Only the
  // boxes are placed absolutely; a rule that also placed the nested fact lines stacked them all at one position.
  const layoutPage = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const layoutFetch = createMockStudioApiFetch();
  await layoutPage.route("**/studio/**", async route => {
    const request = route.request();
    const response = await layoutFetch(request.url(), { method: request.method(), body: request.postData() ?? undefined });
    return route.fulfill({ status: response.status, json: response.ok ? await response.json() : { error: response.statusText } });
  });
  await layoutPage.goto(`${base}/components/fabric-studio/workspace?tenantId=tenant-local&assemblyId=assembly-demo&view=topology&renderer=2d`);
  await layoutPage.locator(".workbench-2d-nodes > li").first().waitFor();
  // Drill into the assembly so its components, each with Topology's four facts, are drawn.
  await layoutPage.locator(".zoom-tile").first().click();
  await layoutPage.waitForFunction(() => [...document.querySelectorAll(".workbench-2d-nodes > li")]
    .some(box => box.querySelectorAll(".node-facts > li").length >= 4));
  const boxes = await layoutPage.locator(".workbench-2d-nodes > li").evaluateAll(items => items.map(box => {
    const outer = box.getBoundingClientRect();
    const lines = [...box.querySelectorAll(".node-facts > li")].map(line => {
      const rect = line.getBoundingClientRect();
      return { text: line.textContent, top: rect.top, bottom: rect.bottom, position: getComputedStyle(line).position };
    });
    return { id: box.querySelector("[data-element-id]")?.getAttribute("data-element-id"), top: outer.top, bottom: outer.bottom,
      left: outer.left, right: outer.right, lines };
  }));
  const withFacts = boxes.filter(box => box.lines.length >= 2);
  assert.ok(withFacts.length > 0, "the drilled-in Topology view draws boxes with several facts");
  for (const box of withFacts) {
    for (const line of box.lines) assert.equal(line.position, "static", `${box.id}: a fact line flows inside its box`);
    for (let i = 1; i < box.lines.length; i++) {
      assert.ok(box.lines[i].top >= box.lines[i - 1].bottom - 0.5,
        `${box.id}: "${box.lines[i].text}" starts below "${box.lines[i - 1].text}"`);
    }
    assert.ok(box.lines[0].top >= box.top, `${box.id}: the facts start inside the box`);
  }
  for (const [i, a] of boxes.entries()) {
    for (const b of boxes.slice(i + 1)) {
      const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      assert.ok(!overlap, `${a.id} and ${b.id} do not overlap`);
    }
  }
  await layoutPage.close();

  const hosted = await browser.newPage();
  await hosted.addInitScript(origin => {
    const compatibility = { hostShell: ">=1.0.0 <2.0.0", hostShellApi: ">=1.0.0 <2.0.0", microAppProps: ">=1.0.0 <2.0.0",
      eventBus: ">=1.0.0 <2.0.0", themeSystem: ">=1.0.0 <2.0.0", componentContract: "test@1" };
    /** Test fixture Factory: create two explicitly approved deployment manifests. */
    const manifest = (id, title, route, key) => ({ component: { id, name: title, version: "1.0.0" },
      webapp: { type: "single-spa-application", name: key, routePrefix: route, importMap: { key },
        navigation: { section: "Test", title, icon: "box", order: 0 }, permissions: ["studio.view"] }, compatibility });
    window.unfurlHost = {
      authentication: "authenticated", approvedBundleUrls: [`${origin}/approved-test.js`],
      registry: { manifests: [manifest("fabric-studio", "Studio", "/components/fabric-studio", "studio"),
        manifest("test", "Test app", "/components/test", "test")], importMap: { imports: { studio: "bundled:studio", test: `${origin}/approved-test.js` } } },
      baseTheme: { id: "test", name: "Test", tokens: { background: "#123456" } }, themePolicy: { mode: "host-only" },
      context: { tenantId: "tenant-a", user: { id: "user-a", roles: [], permissions: ["studio.view"] },
        auth: { getAccessToken: async () => "test-only-token" }, api: { platformBaseUrl: origin, componentBaseUrls: { "fabric-studio": origin } },
        theme: { activeThemeId: "test", mode: "host", tokens: {} }, eventBus: { publish() {}, subscribe() { return () => {}; } } }
    };
  }, base);
  await hosted.route("**/approved-test.js", route => route.fulfill({ contentType: "text/javascript", body:
    'export async function bootstrap() {} export async function mount(p) {p.domElement.textContent="Independent lifecycle app";} export async function unmount(p) {p.domElement.textContent="";window.testUnmounted=true;}' }));
  const tokens = [];
  await hosted.route("**/studio/**", route => {
    tokens.push(route.request().headers().authorization);
    return route.fulfill({ json: { catalogHash: "hash", entries: [] } });
  });
  await hosted.goto(`${base}/components/test`);
  await hosted.getByText("Independent lifecycle app", { exact: true }).waitFor();
  assert.equal(await hosted.locator(".app-shell").evaluate(element => getComputedStyle(element).backgroundColor), "rgb(18, 52, 86)");
  await hosted.getByRole("link", { name: "Catalog", exact: true }).click();
  await hosted.getByRole("heading", { name: "Catalog Palette" }).waitFor();
  await hosted.waitForFunction(() => window.testUnmounted === true);
  await hosted.waitForFunction(() => document.body.innerText.includes("catalog loaded") || document.querySelector(".studio-page"));
  await new Promise(done => setTimeout(done, 300));
  assert.ok(tokens.length > 0); assert.ok(tokens.every(token => token === "Bearer test-only-token"));
  // Explicit browser fixture: a real secret request renders a write-only password field, not a plaintext read-back.
  const { studioApiExampleCompileRecord } = await import(pathToFileURL(resolve("packages/fabric-validation-client/dist/index.js")).href);
  const secretRecord = { ...studioApiExampleCompileRecord, revision: studioApiExampleSession.sceneRevision };
  const secretSession = { ...studioApiExampleSession, compileRecords: [secretRecord] };
  const localEnvironment = { name: "local", revision: 1, updatedAt: secretRecord.compiledAt, contentSha256: "c".repeat(64),
    target: { kind: "local-compose", environment: "local", options: {}, credentialRefs: [] },
    bindings: { serviceBaseUrls: {}, componentConfig: [], disabledBindings: [] } };
  const secretName = "UNFURL_FOUNDRY_CREDENTIAL_KEY";
  const secretFetch = createMockStudioApiFetch({ session: secretSession, openDraftSessionId: secretSession.sessionId,
    environments: [localEnvironment], emitPlanResponses: { local: {
      tenantId: secretSession.tenantId, assemblyId: secretSession.assemblyId, sessionId: secretSession.sessionId,
      revision: secretSession.sceneRevision, environment: "local", environmentRevision: 1, environmentSha256: localEnvironment.contentSha256,
      provenance: { sourceRevision: secretRecord.revision, contractHash: secretRecord.contractHash, compiledAt: secretRecord.compiledAt },
      available: true, targetKind: "local-compose", artifacts: [], runtimeBindings: [], diagnosticArtifacts: [],
      requiredSecrets: [{ reference: secretName, form: "ENV", boundComponentId: "foundry" }]
    } } });
  const secretPage = await browser.newPage();
  const secretPageErrors = [];
  secretPage.on("pageerror", error => secretPageErrors.push(error.message));
  let secretStatus = { revision: "", configuredNames: [] };
  let secretWriteValidated = false;
  let deploymentOperation;
  const runtimeUploads = [];
  await secretPage.route("**/studio/**", async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname.endsWith("/deployment-runtime-inputs") && request.method() === "POST") {
      assert.equal(request.headers()["x-unfurl-tenant"], secretSession.tenantId);
      const archive = Buffer.from(JSON.parse(request.postData() ?? "{}").archiveBase64, "base64");
      const reference = "sha256:" + createHash("sha256").update(archive).digest("hex");
      runtimeUploads.push({ archive, reference });
      return route.fulfill({ json: { reference } });
    }
    if (pathname.endsWith("/functional-test-capabilities")) return route.fulfill({ json: {
      available: false, message: "No functional test bindings in this browser fixture", version: "http-functional/1", services: []
    } });
    if (pathname.endsWith("/deployment-environments/local/capabilities")) return route.fulfill({ json: {
      descriptor: { kind: "local-compose", actions: ["APPLY"] }, availability: { available: true, message: "Test execution host available" }
    } });
    if (pathname.endsWith("/deployment-environments/local/deployments")) return route.fulfill({ json: deploymentOperation ? [deploymentOperation] : [] });
    if (pathname.endsWith(`/sessions/${secretSession.sessionId}/deployments`) && request.method() === "POST") {
      const body = JSON.parse(request.postData() ?? "{}");
      assert.equal(body.contractHash, secretRecord.contractHash);
      assert.equal(body.environmentHash, localEnvironment.contentSha256);
      assert.equal(body.environment, "local");
      deploymentOperation = { id: body.operationId, environment: "local", contractHash: body.contractHash, environmentHash: body.environmentHash,
        status: "SUCCEEDED", message: "Apply completed; application health has not been verified", updatedAt: new Date().toISOString() };
      return route.fulfill({ status: 202, json: deploymentOperation });
    }
    if (/\/deployment-environments\/local\/secrets(?:\/[^/]+)?$/.test(new URL(request.url()).pathname)) {
      if (request.method() === "PUT") {
        const body = JSON.parse(request.postData() ?? "{}");
        secretWriteValidated = pathname.endsWith(`/secrets/${secretName}`)
          && body.value === "synthetic-browser-secret" && body.expectedRevision === "";
        secretStatus = { revision: "saved", configuredNames: [secretName] };
      } else if (request.method() === "DELETE") secretStatus = { revision: "removed", configuredNames: [] };
      return route.fulfill({ json: secretStatus });
    }
    const response = await secretFetch(request.url(), { method: request.method(), body: request.postData() ?? undefined });
    return route.fulfill({ status: response.status, json: await response.json() });
  });
  await secretPage.goto(`${base}/components/fabric-studio/workspace?tenantId=tenant-local&assemblyId=assembly-demo&view=topology`);
  await secretPage.getByRole("tab", { name: "Substrate & Topology", exact: true }).click();
  await secretPage.getByRole("region", { name: "Deployment environment", exact: true }).getByRole("combobox").selectOption("local");
  const secretInput = secretPage.getByLabel(`Value for ${secretName}`, { exact: true });
  await secretInput.waitFor();
  assert.equal(await secretInput.getAttribute("type"), "password");
  await secretInput.fill("synthetic-browser-secret");
  await secretPage.getByRole("button", { name: "Save value", exact: true }).click();
  await secretPage.getByText("Configured — value hidden", { exact: true }).waitFor();
  assert.equal(secretWriteValidated, true);
  assert.equal(await secretInput.inputValue(), "");
  assert.doesNotMatch(await secretPage.locator("body").innerText(), /synthetic-browser-secret/);
  assert.equal(await secretPage.evaluate(() => Object.values(localStorage).some(value => value.includes("synthetic-browser-secret"))), false);
  await secretPage.getByRole("button", { name: "Deploy to environment", exact: true }).click();
  await secretPage.getByText("APPLY SUCCEEDED", { exact: true }).waitFor();
  assert.ok(deploymentOperation);
  await secretPage.getByRole("button", { name: "Remove value", exact: true }).click();
  await secretPage.getByText("Not configured", { exact: true }).waitFor();
  // A real browser directory selection must produce the expected ZIP, including the browser Worker compression path.
  folderFixtures = await mkdtemp(join(tmpdir(), "unfurl-folder-picker-"));
  const folder = join(folderFixtures, "deployment");
  await mkdir(join(folder, "profiles"), { recursive: true });
  await mkdir(join(folder, "agents"));
  await mkdir(join(folder, "empty")); // Browsers do not include empty directories in FileList.
  const profile = Buffer.from("profile: folder-browser-proof\n".repeat(20000)); // >320 KiB forces asynchronous browser compression.
  await writeFile(join(folder, "profiles", "runtime.yaml"), profile);
  for (const name of ["Z.json", "_order.json", "a.json"]) await writeFile(join(folder, "agents", name), JSON.stringify({ name }));
  const browserWorkers = [];
  secretPage.on("worker", worker => browserWorkers.push(worker.url()));
  await secretPage.getByRole("button", { name: "Manage environments", exact: true }).click();
  await secretPage.getByRole("button", { name: "Edit", exact: true }).click();
  await secretPage.getByLabel("Input option", { exact: true }).fill("foundryDeploymentRootPath");
  await secretPage.getByLabel("Runtime configuration folder", { exact: true }).setInputFiles(folder);
  await secretPage.waitForFunction(() => document.querySelector('input[value^="sha256:"]') !== null);
  assert.equal(runtimeUploads.length, 1);
  assert.ok(browserWorkers.length > 0, "Folder packaging must exercise an actual browser worker");
  const entries = unzipSync(runtimeUploads[0].archive);
  assert.deepEqual(Object.keys(entries), ["agents/Z.json", "agents/_order.json", "agents/a.json", "profiles/runtime.yaml"]);
  assert.deepEqual(Buffer.from(entries["profiles/runtime.yaml"]), profile);
  for (const name of ["Z.json", "_order.json", "a.json"]) assert.equal(Buffer.from(entries["agents/" + name]).toString(), JSON.stringify({ name }));
  assert.equal(await secretPage.locator(`input[value="${runtimeUploads[0].reference}"]`).count(), 1);
  // A successful existing-ZIP upload also retires a previous folder-packaging error.
  const badFolder = join(folderFixtures, "invalid"); await mkdir(badFolder);
  await writeFile(join(badFolder, "invalid name.yaml"), "invalid path");
  await secretPage.getByLabel("Runtime configuration folder", { exact: true }).setInputFiles(badFolder);
  await secretPage.getByRole("alert").filter({ hasText: "Configuration paths must be unique" }).waitFor();
  assert.equal(runtimeUploads.length, 1, "Invalid folder must never upload");
  const zipUploadResponse = secretPage.waitForResponse(response => response.url().endsWith("/deployment-runtime-inputs") && response.request().method() === "POST");
  await secretPage.getByLabel("Runtime configuration ZIP", { exact: true }).setInputFiles({ name: "configuration.zip", mimeType: "application/zip", buffer: runtimeUploads[0].archive });
  await zipUploadResponse;
  await secretPage.getByText("Uploading runtime configuration", { exact: false }).waitFor({ state: "hidden" });
  assert.equal(runtimeUploads.length, 2);
  assert.equal(runtimeUploads[1].reference, runtimeUploads[0].reference);
  assert.equal(await secretPage.getByRole("alert").filter({ hasText: "Configuration paths must be unique" }).count(), 0);
  assert.deepEqual(secretPageErrors, []);
  console.log("Browser gate passed: scoped inventory, views and compile freshness, snapshots, draft reopening, palette actions, layout, host authentication, write-only secrets, revision-pinned UI deployment submission/status, and browser-worker folder packaging/upload with ZIP contents and error recovery.");
} finally {
  await browser?.close(); server.kill();
  if (folderFixtures) {
    // Delete only this harness's verified temporary fixture directory, never a caller-supplied folder.
    assert.equal(dirname(folderFixtures), resolve(tmpdir()));
    assert.ok(basename(folderFixtures).startsWith("unfurl-folder-picker-"));
    await rm(folderFixtures, { recursive: true, force: true });
  }
}
