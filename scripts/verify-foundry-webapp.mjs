// Browser gate for the Foundry Configurator and Console (LLD-foundry-configurator-and-console 9.5, "Real Foundry"): the webapp
// against two real Foundry servers, one with identity in its contract and one without, mounted hosted (through the host shell)
// and standalone. Nothing is answered by a fixture: every /foundry request reaches a Foundry through the Vite servers' proxies.
// The standalone page is the production build (vite build, then vite preview), at / and under /ops/foundry/.
//
// The Foundries are the caller's; this script only starts one agent run and one composition run on each, through Foundry's
// own routes, so the Console has runs to draw. Configuration (all required, nothing is defaulted):
//   UNFURL_FOUNDRY_SECURED_URL   a Foundry whose contract has identity (secured profile)
//   UNFURL_FOUNDRY_SECURED_TOKEN a bearer token it accepts for the tenant, with the discover, read and start permissions
//   UNFURL_FOUNDRY_OPEN_URL      a Foundry whose contract has no identity (runtime profile)
//   UNFURL_FOUNDRY_TENANT        the tenant the token names, and the tenant sent to the open Foundry
//   UNFURL_FOUNDRY_AGENT         an agent both serve (exact id@version)
//   UNFURL_FOUNDRY_COMPOSITION   a GRAPH composition both serve (exact id@version)
// Run after `npm run typecheck` (the manifest is read from the compiled webapp): npm run test:browser:foundry
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Reads one required setting; a missing one stops the gate before anything starts. */
function setting(name) {
  const value = process.env[name];
  if (!value || !value.trim()) throw new Error(`${name} is required (see the header of scripts/verify-foundry-webapp.mjs)`);
  return value.trim();
}

const SECURED = setting("UNFURL_FOUNDRY_SECURED_URL").replace(/\/+$/, "");
const TOKEN = setting("UNFURL_FOUNDRY_SECURED_TOKEN");
const OPEN = setting("UNFURL_FOUNDRY_OPEN_URL").replace(/\/+$/, "");
const TENANT = setting("UNFURL_FOUNDRY_TENANT");
const AGENT = setting("UNFURL_FOUNDRY_AGENT");
const COMPOSITION = setting("UNFURL_FOUNDRY_COMPOSITION");
const USER = "operator";
const BANNER = "This Foundry is unauthenticated: it trusts the network, and requests name the tenant and user in headers.";
const CHECKPOINT_NOTE = "Per-event detail is not kept in this assembly: this run is drawn from its checkpoints.";

const { foundryWebappManifest } = await import(pathToFileURL(resolve("apps/foundry-webapp/dist/manifest.js")).href);

/** Starts a run through Foundry's own route, as whoever runs the agent would, and answers its run id. */
async function startRun(base, identity, path, body) {
  const headers = { "Content-Type": "application/json", ...(identity ? { Authorization: `Bearer ${TOKEN}` } : { "X-Unfurl-Tenant": TENANT, "X-Unfurl-User": USER }) };
  const response = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });
  const answer = await response.json();
  assert.ok(response.ok && typeof answer.runId === "string", `${base}${path} answered ${response.status} ${JSON.stringify(answer)}`);
  return answer.runId;
}

/** Starts the agent run and the composition run the Console is checked with, on one Foundry. */
async function startRuns(base, identity) {
  const input = { userMessage: "wave 1 browser gate" };
  return {
    agentRun: await startRun(base, identity, "/management/agents/start", { agentRef: AGENT, input }),
    compositionRun: await startRun(base, identity, "/compositions/start",
      { compositionRef: COMPOSITION, input, ...(identity ? {} : { context: { tenantId: TENANT, userId: USER } }) })
  };
}

const VITE = resolve("node_modules/vite/bin/vite.js");

/**
 * Starts a Vite server (`serve` for development, or `preview` of a production build) whose /foundry proxy reaches the
 * given Foundry, and waits until it serves its base path. Answers the server's root URL, ending with that base path.
 */
async function viteServer(app, command, port, foundry, basePath = "/", extraArgs = []) {
  const args = [VITE, ...(command === "preview" ? ["preview"] : []), "--host", "127.0.0.1", "--port", String(port), "--strictPort",
    ...(basePath === "/" ? [] : ["--base", basePath]), ...extraArgs];
  const server = spawn(process.execPath, args, { cwd: resolve(app), windowsHide: true, stdio: "ignore", env: { ...process.env, UNFURL_FOUNDRY_URL: foundry } });
  servers.push(server);
  const root = `http://127.0.0.1:${port}${basePath}`;
  for (let attempt = 0; attempt < 200; attempt++) {
    if (server.exitCode !== null) throw new Error(`The ${command} server for ${app} exited; check that port ${port} is free`);
    try { if ((await fetch(root)).ok) return root; } catch { /* Startup race only. */ }
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error(`The ${command} server for ${app} did not start`);
}

/** Builds the standalone page for production, for a base path, into its own output directory under build/. */
function buildStandalone(basePath, outDir) {
  const built = spawnSync(process.execPath, [VITE, "build", "--base", basePath, "--outDir", outDir],
    { cwd: resolve("apps/foundry-webapp"), windowsHide: true, encoding: "utf8" });
  assert.equal(built.status, 0, `vite build --base ${basePath} failed:\n${built.stdout}\n${built.stderr}`);
}

/** A page that records every Foundry request's identity headers and every page error. */
async function watchedPage(browser) {
  const page = await browser.newPage();
  const requests = [];
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/foundry/")) {
      const headers = request.headers();
      requests.push({ url: request.url(), authorization: headers.authorization, tenant: headers["x-unfurl-tenant"], user: headers["x-unfurl-user"] });
    }
  });
  return { page, requests, errors };
}

/** Checks that every Foundry request carried exactly the identity path's credentials. */
function assertIdentityPath(requests, identity) {
  assert.ok(requests.length > 0, "the webapp called Foundry");
  for (const request of requests) {
    if (identity) {
      assert.equal(request.authorization, `Bearer ${TOKEN}`, request.url);
      assert.equal(request.tenant, undefined, request.url);
    } else {
      assert.equal(request.authorization, undefined, request.url);
      assert.equal(request.tenant, TENANT, request.url);
      assert.equal(request.user, USER, request.url);
    }
  }
}

/**
 * The Configurator and Console screens, checked the same way hosted and standalone, from the webapp's root URL (ending
 * with "/"). It starts with a deep link, opened directly and then refreshed: everything the page loads must come from
 * its base path, never from the route.
 */
async function checkScreens(page, root, runs, identity) {
  await page.goto(`${root}configurator/agents/${encodeURIComponent(AGENT)}`);
  await page.locator("svg.foundry-flow").first().waitFor();
  await page.reload();
  await page.locator("svg.foundry-flow").first().waitFor();
  await page.getByRole("heading", { name: `Agent ${AGENT}` }).waitFor();

  await page.goto(root);
  await page.getByRole("heading", { name: "Configurator" }).waitFor();
  await page.getByRole("link", { name: AGENT, exact: true }).waitFor();
  assert.equal(await page.getByText(BANNER).count(), identity ? 0 : 1, "the banner shows exactly without identity");

  // An agent's loop, drawn from its view, with the stage table beside it.
  await page.getByRole("link", { name: AGENT, exact: true }).click();
  await page.locator("svg.foundry-flow").first().waitFor();
  await page.getByRole("table").filter({ hasText: "Stages" }).first().waitFor();

  // A composition opened by its exact reference from the Configurator, drawn on its canvas.
  await page.goto(root);
  await page.getByLabel("Composition (id@version)").fill(COMPOSITION);
  await page.getByRole("button", { name: "Open composition" }).click();
  await page.getByRole("heading", { name: `Composition ${COMPOSITION}` }).waitFor();
  // The heading is drawn at once; the canvas once Foundry's view arrives.
  await page.locator("g.foundry-node-task").first().waitFor();
  assert.equal(await page.locator("g.foundry-node-gate").count(), 1, "the canvas draws the output gate");

  // The agent run, opened from the Console by its id, drawn from its checkpoints until it is terminal.
  await page.goto(root);
  await page.getByLabel("Run id").fill(runs.agentRun);
  await page.getByRole("button", { name: "Open run" }).click();
  await page.getByText(CHECKPOINT_NOTE).waitFor();
  await page.locator(".foundry-run-status", { hasText: /Status: (COMPLETED|FAILED|CANCELLED)/ }).waitFor({ timeout: 60_000 });
  await page.getByText(/Timeline \(\d+ entries\)/).waitFor();

  // The composition run, drawn from its history with each task's status.
  await page.goto(root);
  await page.getByLabel("Run id").fill(runs.compositionRun);
  await page.getByLabel("Kind").selectOption("composition");
  await page.getByRole("button", { name: "Open run" }).click();
  await page.getByText(CHECKPOINT_NOTE).waitFor();
  await page.locator(".foundry-run-status", { hasText: "Status: COMPLETED" }).waitFor({ timeout: 60_000 });
  await page.locator("g.foundry-node-task.foundry-status-completed").first().waitFor();
}

/** The host runtime a deployment supplies, for one identity path: Foundry's manifest, its bundled loader and its grant. */
function hostRuntime(identity) {
  return {
    authentication: identity ? "authenticated" : "local-development", approvedBundleUrls: [],
    registry: { manifests: [foundryWebappManifest], importMap: { imports: { [foundryWebappManifest.webapp.importMap.key]: "bundled:foundry" } } },
    baseTheme: { id: "gate", name: "Gate", tokens: { background: "#f6f7f9", foreground: "#171717", primary: "#2563eb" } },
    themePolicy: { mode: "host-only" },
    context: { tenantId: TENANT, user: { id: USER, roles: [], permissions: [...foundryWebappManifest.webapp.permissions] },
      api: { platformBaseUrl: "/", componentBaseUrls: { [foundryWebappManifest.component.id]: "/foundry" } },
      theme: { activeThemeId: "gate", mode: "host", tokens: {} } },
    token: identity ? TOKEN : null
  };
}

const servers = [];
let browser;
try {
  const runs = { secured: await startRuns(SECURED, true), open: await startRuns(OPEN, false) };
  const hostSecured = await viteServer("apps/host-shell", "serve", 5191, SECURED);
  const hostOpen = await viteServer("apps/host-shell", "serve", 5192, OPEN);
  // The standalone page as deployed: production builds, at the root and under a prefix, served by vite preview.
  buildStandalone("/", "build/gate-root");
  buildStandalone("/ops/foundry/", "build/gate-prefixed");
  const standaloneSecured = await viteServer("apps/foundry-webapp", "preview", 5193, SECURED, "/", ["--outDir", "build/gate-root"]);
  const standaloneOpen = await viteServer("apps/foundry-webapp", "preview", 5194, OPEN, "/ops/foundry/", ["--outDir", "build/gate-prefixed"]);
  browser = await chromium.launch({ headless: true, args: ["--disable-gpu", "--disable-software-rasterizer"] });

  for (const [identity, host, foundryRuns] of [[true, hostSecured, runs.secured], [false, hostOpen, runs.open]]) {
    const { page, requests, errors } = await watchedPage(browser);
    // The deployment's window.unfurlHost; functions cannot cross into the page, so they are built there.
    await page.addInitScript(runtime => {
      const token = runtime.token;
      window.unfurlHost = { ...runtime, context: { ...runtime.context,
        auth: { getAccessToken: async () => { if (token === null) throw new Error("no authenticated host identity"); return token; } },
        eventBus: { publish() { }, subscribe() { return () => { }; } } } };
    }, hostRuntime(identity));
    await checkScreens(page, `${host}${foundryWebappManifest.webapp.routePrefix.replace(/^\/+/, "")}/`, foundryRuns, identity);
    assert.equal(await page.getByRole("link", { name: "Foundry", exact: true }).count(), 1, "the host navigation offers Foundry");
    // Unmount: the host routes away, and the webapp's tree leaves the page.
    await page.evaluate(() => { history.pushState(null, "", "/components/elsewhere"); dispatchEvent(new PopStateEvent("popstate")); });
    await page.getByText("No enabled compatible component for this route").waitFor();
    assert.equal(await page.locator(".foundry-app").count(), 0, "the webapp unmounted");
    assertIdentityPath(requests, identity);
    assert.deepEqual(errors, []);
    await page.close();
  }

  for (const [identity, standalone, foundryRuns] of [[true, standaloneSecured, runs.secured], [false, standaloneOpen, runs.open]]) {
    const { page, requests, errors } = await watchedPage(browser);
    // The deployment's foundry-config.js at the page's base path, and only there: StandaloneAppConfig for this identity
    // path. A page asking anywhere else gets the server's answer, not a configuration, and refuses to start.
    await page.route(`${standalone}foundry-config.js`, route => route.fulfill({ contentType: "text/javascript", body:
      `window.unfurlFoundry = { mode: "standalone", componentBaseUrl: "/foundry", themeId: "default", tenantId: ${JSON.stringify(TENANT)}, ` +
      `userId: ${JSON.stringify(USER)}, ` + (identity ? `authMode: "oidc", getAccessToken: async () => ${JSON.stringify(TOKEN)} };` : `authMode: "none" };`) }));
    await checkScreens(page, standalone, foundryRuns, identity);
    assertIdentityPath(requests, identity);
    assert.deepEqual(errors, []);
    await page.close();
  }

  // Identity in the contract without a token source: the standalone page refuses to start, and calls nothing.
  const { page: refused, requests: refusedRequests } = await watchedPage(browser);
  await refused.route(`${standaloneSecured}foundry-config.js`, route => route.fulfill({ contentType: "text/javascript", body:
    `window.unfurlFoundry = { mode: "standalone", componentBaseUrl: "/foundry", themeId: "default", tenantId: ${JSON.stringify(TENANT)}, userId: "operator", authMode: "oidc" };` }));
  await refused.goto(standaloneSecured);
  await refused.getByText(/Foundry cannot start: Identity is in the contract \(authMode oidc\), but the deployment supplied no getAccessToken/).waitFor();
  assert.equal(refusedRequests.length, 0);
  await refused.close();

  console.log("Foundry browser gate passed: hosted (host shell) and standalone (production builds at / and /ops/foundry/) mounts, " +
    "with identity (bearer tokens) and without (banner, caller headers), against real Foundry servers: deep links opened and " +
    "refreshed; Configurator agents, loop and canvas; Console agent and composition runs drawn from checkpoints with the note; " +
    "unmount; and the standalone refusal of oidc without a token source.");
} finally {
  await browser?.close();
  for (const server of servers) server.kill();
}
