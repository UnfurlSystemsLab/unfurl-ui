// Browser gate for the Foundry Configurator and Console (LLD-foundry-configurator-and-console 9.5, "Real Foundry"): the webapp
// against two real Foundry servers, one with identity in its contract and one without, mounted hosted (through the host shell)
// and standalone. Nothing is answered by a fixture: every /foundry request reaches a Foundry through the Vite servers' proxies.
// The standalone page is the production build (vite build, then vite preview), at / and under /ops/foundry/.
//
// The Foundries are the caller's; this script starts one agent run and one composition run on each, through Foundry's own
// routes, so the Console has runs to draw. The secured and open Foundries must bind an agent definition store and a
// composition definition store (Foundry from Phase 10 slice 4): on each mount the gate creates agents named
// gate-<mount>-<time> through the editor (and one version directly, for the save conflict) and runs one, and creates a
// ROUTER composition of the same name through the composition editor and runs it (wave 4, LLD 11.7). From wave 5 (LLD 12.7)
// the Foundries are built from Phase 10 slice 5: on each mount the gate creates a supervisor agent <name>-lead whose agent
// tool is UNFURL_FOUNDRY_AGENT, builds a SUPERVISOR composition on it in the editor, runs it, and follows the run down to its
// worker's run; their model provider must call an agent tool it is offered (the wave 5 recordings' delegating provider stub
// does). Configuration (all required, nothing is defaulted):
//   UNFURL_FOUNDRY_SECURED_URL   a Foundry whose contract has identity (secured profile)
//   UNFURL_FOUNDRY_SECURED_TOKEN a bearer token it accepts for the tenant, with the discover, read, start and create
//                                permissions for agents and for compositions (foundry.composition.discover, .create,
//                                .start and .read among them), and agent:<UNFURL_FOUNDRY_AGENT>, the permission of the
//                                supervisor's agent tool
//   UNFURL_FOUNDRY_OPEN_URL      a Foundry whose contract has no identity (runtime profile)
//   UNFURL_FOUNDRY_READONLY_URL  a Foundry without identity whose composition binds neither definition store, so agents
//                                and compositions are both read-only there
//   UNFURL_FOUNDRY_TENANT        the tenant the token names, and the tenant sent to the open Foundry
//   UNFURL_FOUNDRY_AGENT         an agent both serve (exact id@version); its output carries assistantMessage, which the
//                                gate's router branches on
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
const READONLY = setting("UNFURL_FOUNDRY_READONLY_URL").replace(/\/+$/, "");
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

  // A composition opened from the Configurator's list (Foundry lists compositions from slice 4), drawn on its canvas.
  await page.goto(root);
  await page.getByRole("region", { name: "Compositions" }).getByRole("link", { name: COMPOSITION, exact: true }).click();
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

/** The editor's field (or group) for one JSON Pointer: every field carries the pointer it edits (LLD 10.4). */
function field(page, pointer) {
  return page.locator(`[data-pointer="${pointer}"]`);
}

const CONTEXT_POLICY = "/definition/metadata/contextPolicy";
const READ_ONLY_REASON = "This Foundry's composition has no agent definition store, so agents are read-only here.";
const COMPOSITION_READ_ONLY_REASON = "This Foundry's composition has no composition definition store, so compositions are read-only here.";

/** Calls one Foundry route directly, on the identity path given, and answers the parsed body; a refusal stops the gate. */
async function foundryCall(base, identity, method, path, body) {
  const headers = { "Content-Type": "application/json", ...(identity ? { Authorization: `Bearer ${TOKEN}` } : { "X-Unfurl-Tenant": TENANT, "X-Unfurl-User": USER }) };
  const response = await fetch(base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const answer = await response.json();
  assert.ok(response.ok, `${method} ${base}${path} answered ${response.status} ${JSON.stringify(answer)}`);
  return answer;
}

/**
 * Agent editing (LLD 10, wave 3) against a real Foundry with an agent definition store: a new agent whose issues Foundry
 * places on the fields they name, made valid field by field until the picture is drawn, saved; then edited as a new
 * version, kept across a reload, refused on a real save conflict (another author saved that version first) with the
 * draft kept, and finally saved under another version and run, the run drawn in the Console. `mount` names the agent so
 * each mount and each run of the gate makes its own.
 */
async function checkEditing(page, root, base, identity, mount) {
  const id = `gate-${mount}-${Date.now().toString(36)}`;
  await page.goto(root);
  await page.getByRole("link", { name: "New agent", exact: true }).click();
  await page.getByRole("heading", { name: "New agent" }).waitFor();

  // The new agent as the editor starts it: Foundry's issues, each on its field.
  await field(page, "/definition/id").getByText(/\(ID_REQUIRED\)/).waitFor();
  await field(page, "/prompts/main").getByText(/\(PROMPT_BLANK\)/).waitFor();
  await field(page, CONTEXT_POLICY).getByText(/\(CONTEXT_POLICY_INVALID\)/).waitFor();
  await page.getByRole("region", { name: "Issues" }).getByText("/definition/id").first().waitFor();
  assert.ok(await page.getByRole("button", { name: "Save", exact: true }).isDisabled(), "a draft with issues cannot be saved");

  await field(page, "/definition/id").locator("input").fill(id);
  await field(page, "/prompts/main").locator("textarea").fill("You answer briefly.");
  await field(page, CONTEXT_POLICY).locator("input").fill("8192");
  await field(page, CONTEXT_POLICY).locator("select").nth(0).selectOption("true");
  await field(page, CONTEXT_POLICY).locator("select").nth(1).selectOption("false");
  await page.getByText("Foundry accepts this draft.").waitFor();
  await page.getByRole("region", { name: "Picture" }).locator("svg.foundry-flow").first().waitFor();
  assert.equal(await page.locator(".foundry-field-issue").count(), 0, "no field is marked once Foundry accepts the draft");
  // A save in flight freezes the draft (LLD 10.6): the create request is held until the fields are seen disabled.
  let releaseSave;
  const saveHeld = new Promise(resolve => { releaseSave = resolve; });
  const createRoute = url => url.pathname.endsWith("/management/agents");
  await page.route(createRoute, async route => {
    if (route.request().method() !== "POST") return route.fallback();
    await saveHeld;
    return route.fallback();
  });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Saving…").waitFor();
  assert.ok(await field(page, "/definition/id").locator("input").isDisabled(), "the fields are disabled while the save is in flight");
  assert.ok(await field(page, "/prompts/main").locator("textarea").isDisabled());
  assert.ok(await page.getByLabel("Run input (JSON)").isDisabled());
  releaseSave();
  await page.getByRole("heading", { name: `Agent ${id}@1.0.0` }).waitFor();
  await page.unroute(createRoute);

  // A new version of the saved agent; the draft is kept in the tab across a reload.
  await page.getByRole("link", { name: "Edit as a new version", exact: true }).click();
  await field(page, "/definition/version").getByText(/\(VERSION_REQUIRED\)|\(VERSION_NOT_EXACT\)/).waitFor();
  await field(page, "/definition/version").locator("input").fill("1.1.0");
  await page.getByText("Foundry accepts this draft.").waitFor();
  await page.reload();
  await page.getByText(/Restored the draft kept in this browser tab/).waitFor();
  assert.equal(await field(page, "/definition/version").locator("input").inputValue(), "1.1.0");
  await page.getByText("Foundry accepts this draft.").waitFor();

  // A real save conflict: another author saves a different 1.1.0 between validation and save. (Saving the same content
  // again is idempotent in Foundry, so the other author's prompt differs.) Nothing is overwritten; the draft stays.
  const source = await foundryCall(base, identity, "GET", `/management/agents/${encodeURIComponent(`${id}@1.0.0`)}/definition`);
  await foundryCall(base, identity, "POST", "/management/agents", { definition: { ...source.definition, version: "1.1.0" },
    prompts: Object.fromEntries(Object.keys(source.prompts).map(key => [key, "Another author's prompt."])), tools: source.tools });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText(/Foundry refused the save \(.+\); the draft is kept\. Enter a new version and save again/).waitFor();
  await field(page, "/definition/version").locator(".foundry-issue").first().waitFor();
  await page.reload();
  await page.getByText(/Restored the draft kept in this browser tab/).waitFor();

  // Saved under another version and run: the run opens in the Console and completes.
  await field(page, "/definition/version").locator("input").fill("1.2.0");
  await page.getByText("Foundry accepts this draft.").waitFor();
  await page.getByLabel("Run input (JSON)").fill(JSON.stringify({ userMessage: "wave 3 browser gate" }));
  await page.getByRole("button", { name: "Save and run", exact: true }).click();
  await page.getByText(CHECKPOINT_NOTE).waitFor();
  await page.locator(".foundry-run-status", { hasText: "Status: COMPLETED" }).waitFor({ timeout: 60_000 });
  const agents = await foundryCall(base, identity, "GET", "/management/agents");
  const listed = agents.filter(agent => agent.id === id).map(agent => `${agent.version}:${agent.source}`).sort();
  assert.deepEqual(listed, ["1.0.0:created", "1.1.0:created", "1.2.0:created"], `Foundry lists the three versions of ${id}`);
  const other = await foundryCall(base, identity, "GET", `/management/agents/${encodeURIComponent(`${id}@1.1.0`)}/definition`);
  assert.deepEqual(Object.values(other.prompts), ["Another author's prompt."], "the conflict overwrote nothing");
}

/**
 * Composition editing (LLD 11, wave 4) against a real Foundry with a composition definition store: a new ROUTER whose
 * issues Foundry places on the routing fields, built field by field (a classifier and two branches running the gate's
 * agent, a condition on each branch, maxBranches and onNoRoute chosen) until Foundry accepts it and the canvas is drawn;
 * then saved, started and opened in the Console, which shows the router's outcome once the run completes: the branch whose
 * condition holds chosen, the other not chosen. `mount` names the composition so each mount and each run makes its own.
 */
async function checkCompositionEditing(page, root, base, identity, mount) {
  const id = `gate-${mount}-${Date.now().toString(36)}`;
  await page.goto(root);
  await page.getByRole("link", { name: "New ROUTER composition", exact: true }).click();
  await page.getByRole("heading", { name: "New ROUTER" }).waitFor();

  // The new router as the editor starts it: neither onNoRoute nor maxBranches is chosen, and Foundry says so on each.
  await field(page, "/definition/routing/onNoRoute").getByText(/\(ROUTING_INVALID\)/).waitFor();
  await field(page, "/definition/routing/maxBranches").getByText(/\(ROUTING_INVALID\)/).waitFor();
  assert.equal(await field(page, "/definition/routing/onNoRoute").locator("select").inputValue(), "", "onNoRoute starts unchosen");
  assert.ok(await page.getByRole("button", { name: "Save", exact: true }).isDisabled(), "a draft with issues cannot be saved");

  // The classifier and two branches, each running the gate's agent.
  await field(page, "/definition/id").locator("input").fill(id);
  const tasks = page.getByRole("region", { name: "Tasks" });
  await tasks.getByRole("button", { name: "branch-1", exact: true }).click();
  await page.getByLabel("Task id", { exact: true }).fill("accept");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await page.getByLabel("New task id").fill("escalate");
  await page.getByRole("button", { name: "Add branch", exact: true }).click();
  for (const [index, task] of ["classify", "accept", "escalate"].entries()) {
    await tasks.getByRole("button", { name: task, exact: true }).click();
    await field(page, `/definition/tasks/${index}/target/agentRef`).locator("select").selectOption(AGENT);
  }
  // The branches' conditions, on what the classifier answered; exactly one holds.
  await field(page, "/definition/edges/0/when").locator("input").fill("tasks.classify.output.assistantMessage != null");
  await field(page, "/definition/edges/1/when").locator("input").fill("tasks.classify.output.assistantMessage == null");
  await field(page, "/definition/routing/maxBranches").locator("input").fill("1");
  await field(page, "/definition/routing/onNoRoute").locator("select").selectOption("FAIL");
  await page.getByText("Foundry accepts this draft.").waitFor();
  await page.getByRole("region", { name: "Canvas" }).locator("svg.foundry-flow").first().waitFor();
  assert.equal(await page.locator(".foundry-field-issue").count(), 0, "no field is marked once Foundry accepts the draft");

  // Saved and run: the run opens in the Console, and the routing panel says what the router decided.
  await page.getByLabel("Run input (JSON)").fill(JSON.stringify({ userMessage: "wave 4 browser gate" }));
  await page.getByRole("button", { name: "Save and run", exact: true }).click();
  await page.getByText(CHECKPOINT_NOTE).waitFor();
  await page.locator(".foundry-run-status", { hasText: "Status: COMPLETED" }).waitFor({ timeout: 60_000 });
  const routing = page.getByRole("region", { name: "Routing" });
  await routing.getByText("Chosen: accept.").waitFor();
  await routing.locator("tr", { hasText: "escalate" }).getByText("not chosen").waitFor();
  const listed = await foundryCall(base, identity, "GET", "/management/compositions");
  assert.deepEqual(listed.filter(composition => composition.ref === `${id}@1.0.0`).map(composition => `${composition.source}:${composition.pattern}`),
    ["created:ROUTER"], `Foundry lists ${id}@1.0.0`);
}

/**
 * Supervisors (LLD 12, wave 5) against a real Foundry from slice 5: a supervisor agent created through Foundry's create route,
 * whose only tool is the agent tool of the gate's agent; a new SUPERVISOR composition in the editor running it, accepted by
 * Foundry with its worker listed and drawn; saved and run; then, in the Console, the task's agent run opened from the
 * composition run, and the worker's run opened from that supervisor run's Workers panel, a completed run of the gate's agent.
 * The supervisor's model is the gate agent's own, read from its definition. `mount` names what the check creates.
 */
async function checkSupervisor(page, root, base, identity, mount) {
  const id = `gate-${mount}-${Date.now().toString(36)}`;
  const lead = `${id}-lead`;
  const worker = await foundryCall(base, identity, "GET", `/management/agents/${encodeURIComponent(AGENT)}/definition`);
  const agentTool = `agent:${AGENT}`;
  await foundryCall(base, identity, "POST", "/management/agents", {
    definition: {
      id: lead, version: "1.0.0",
      metadata: { promptTemplateRefs: [lead], contextPolicy: { tokenAllocation: 8192, retainToolResults: true, retainProvenance: false } },
      phases: [{ id: "act", promptTemplateRef: lead, allowedToolRefs: [agentTool], dependencies: [], maxToolIterations: 1,
        input: { userMessage: "$.agent.input.userMessage" } }],
      edges: [], inputSchema: { type: "object", properties: { userMessage: { type: "string" } } },
      defaultModelRef: worker.definition.defaultModelRef, toolRefs: [agentTool], skillRefs: [], delegationPolicy: { maxDepth: 1 }
    },
    prompts: { [lead]: "You delegate the request to your worker, then answer with its result." },
    tools: []
  });

  await page.goto(root);
  await page.getByRole("link", { name: "New SUPERVISOR composition", exact: true }).click();
  await page.getByRole("heading", { name: "New SUPERVISOR" }).waitFor();
  await field(page, "/definition/id").locator("input").fill(id);
  await field(page, "/definition/tasks/0/target/agentRef").locator("select").selectOption(`${lead}@1.0.0`);
  // Choosing the supervisor filled both of its task's scopes with its agent tool (LLD 12.3), which Foundry requires.
  for (const scope of ["toolScope", "permissionScope"]) {
    const value = await field(page, `/definition/tasks/0/${scope}`).locator("input").inputValue();
    if (value !== agentTool) throw new Error(`the supervisor's ${scope} is "${value}", not its agent tool ${agentTool}`);
  }
  await page.getByText("Foundry accepts this draft.").waitFor();
  const supervisor = page.getByRole("region", { name: "Supervisor" });
  await supervisor.getByRole("link", { name: AGENT, exact: true }).waitFor();
  await page.getByRole("region", { name: "Canvas" }).locator("svg.foundry-flow").getByLabel(AGENT, { exact: true }).waitFor();

  // Saved and run: the composition run links its task's agent run, which lists the worker run it started.
  await page.getByLabel("Run input (JSON)").fill(JSON.stringify({ userMessage: "wave 5 browser gate" }));
  await page.getByRole("button", { name: "Save and run", exact: true }).click();
  await page.getByText(CHECKPOINT_NOTE).waitFor();
  await page.locator(".foundry-run-status", { hasText: "Status: COMPLETED" }).waitFor({ timeout: 60_000 });
  const task = page.getByRole("region", { name: "Canvas" }).locator("tr", { hasText: "supervise" });
  const leadRun = (await task.locator("a").nth(1).innerText()).trim();
  await task.locator("a").nth(1).click();
  await page.getByRole("heading", { name: `Agent run ${leadRun}` }).waitFor();
  const workers = page.getByRole("region", { name: "Workers" });
  await workers.getByRole("link", { name: AGENT, exact: true }).waitFor({ timeout: 60_000 });
  const workerLink = workers.locator("tr", { hasText: AGENT }).locator("a").nth(1);
  const workerRun = (await workerLink.innerText()).trim();
  await workerLink.click();
  await page.getByRole("heading", { name: `Agent run ${workerRun}` }).waitFor();
  await page.locator(".foundry-run-status", { hasText: "Status: COMPLETED" }).waitFor({ timeout: 60_000 });
  await page.getByRole("region", { name: "Run" }).getByRole("link", { name: AGENT, exact: true }).waitFor();
}

/**
 * A Foundry whose composition binds neither definition store: every agent and composition editing entry point shows its
 * read-only reason instead.
 */
async function checkReadOnly(page, root) {
  await page.goto(root);
  await page.getByRole("heading", { name: "Configurator" }).waitFor();
  await page.getByText(READ_ONLY_REASON).waitFor();
  assert.equal(await page.getByRole("link", { name: "New agent", exact: true }).count(), 0);
  await page.goto(`${root}configurator/agents/${encodeURIComponent(AGENT)}`);
  await page.getByRole("heading", { name: `Agent ${AGENT}` }).waitFor();
  await page.getByText(READ_ONLY_REASON).waitFor();
  assert.equal(await page.getByRole("link", { name: "Save as new", exact: true }).count(), 0);
  await page.goto(`${root}configurator/agents/new`);
  await page.getByText(READ_ONLY_REASON).waitFor();
  assert.equal(await field(page, "/definition/id").count(), 0, "no editor is offered");
  // Compositions: listed and drawn, but not edited.
  await page.goto(root);
  await page.getByText(COMPOSITION_READ_ONLY_REASON).waitFor();
  await page.getByRole("region", { name: "Compositions" }).getByRole("link", { name: COMPOSITION, exact: true }).waitFor();
  assert.equal(await page.getByRole("link", { name: "New ROUTER composition", exact: true }).count(), 0);
  await page.goto(`${root}configurator/compositions/new?pattern=ROUTER`);
  await page.getByText(COMPOSITION_READ_ONLY_REASON).waitFor();
  assert.equal(await field(page, "/definition/id").count(), 0, "no composition editor is offered");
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
  const standaloneReadOnly = await viteServer("apps/foundry-webapp", "preview", 5195, READONLY, "/", ["--outDir", "build/gate-root"]);
  browser = await chromium.launch({ headless: true, args: ["--disable-gpu", "--disable-software-rasterizer"] });

  for (const [identity, host, foundryRuns, base] of [[true, hostSecured, runs.secured, SECURED], [false, hostOpen, runs.open, OPEN]]) {
    const { page, requests, errors } = await watchedPage(browser);
    // The deployment's window.unfurlHost; functions cannot cross into the page, so they are built there.
    await page.addInitScript(runtime => {
      const token = runtime.token;
      window.unfurlHost = { ...runtime, context: { ...runtime.context,
        auth: { getAccessToken: async () => { if (token === null) throw new Error("no authenticated host identity"); return token; } },
        eventBus: { publish() { }, subscribe() { return () => { }; } } } };
    }, hostRuntime(identity));
    const hostedRoot = `${host}${foundryWebappManifest.webapp.routePrefix.replace(/^\/+/, "")}/`;
    await checkScreens(page, hostedRoot, foundryRuns, identity);
    await checkEditing(page, hostedRoot, base, identity, identity ? "hosted-secured" : "hosted-open");
    await checkCompositionEditing(page, hostedRoot, base, identity, identity ? "hosted-secured" : "hosted-open");
    await checkSupervisor(page, hostedRoot, base, identity, identity ? "hosted-secured" : "hosted-open");
    assert.equal(await page.getByRole("link", { name: "Foundry", exact: true }).count(), 1, "the host navigation offers Foundry");
    // Unmount: the host routes away, and the webapp's tree leaves the page.
    await page.evaluate(() => { history.pushState(null, "", "/components/elsewhere"); dispatchEvent(new PopStateEvent("popstate")); });
    await page.getByText("No enabled compatible component for this route").waitFor();
    assert.equal(await page.locator(".foundry-app").count(), 0, "the webapp unmounted");
    assertIdentityPath(requests, identity);
    assert.deepEqual(errors, []);
    await page.close();
  }

  for (const [identity, standalone, foundryRuns, base] of [[true, standaloneSecured, runs.secured, SECURED], [false, standaloneOpen, runs.open, OPEN]]) {
    const { page, requests, errors } = await watchedPage(browser);
    // The deployment's foundry-config.js at the page's base path, and only there: StandaloneAppConfig for this identity
    // path. A page asking anywhere else gets the server's answer, not a configuration, and refuses to start.
    await page.route(`${standalone}foundry-config.js`, route => route.fulfill({ contentType: "text/javascript", body:
      `window.unfurlFoundry = { mode: "standalone", componentBaseUrl: "/foundry", themeId: "default", tenantId: ${JSON.stringify(TENANT)}, ` +
      `userId: ${JSON.stringify(USER)}, ` + (identity ? `authMode: "oidc", getAccessToken: async () => ${JSON.stringify(TOKEN)} };` : `authMode: "none" };`) }));
    await checkScreens(page, standalone, foundryRuns, identity);
    await checkEditing(page, standalone, base, identity, identity ? "standalone-secured" : "standalone-open");
    await checkCompositionEditing(page, standalone, base, identity, identity ? "standalone-secured" : "standalone-open");
    await checkSupervisor(page, standalone, base, identity, identity ? "standalone-secured" : "standalone-open");
    assertIdentityPath(requests, identity);
    assert.deepEqual(errors, []);
    await page.close();
  }

  // A Foundry whose composition binds neither definition store: agents and compositions are read-only, and every editing
  // entry says why.
  const { page: readOnly, requests: readOnlyRequests, errors: readOnlyErrors } = await watchedPage(browser);
  await readOnly.route(`${standaloneReadOnly}foundry-config.js`, route => route.fulfill({ contentType: "text/javascript", body:
    `window.unfurlFoundry = { mode: "standalone", componentBaseUrl: "/foundry", themeId: "default", tenantId: ${JSON.stringify(TENANT)}, userId: ${JSON.stringify(USER)}, authMode: "none" };` }));
  await checkReadOnly(readOnly, standaloneReadOnly);
  assertIdentityPath(readOnlyRequests, false);
  assert.deepEqual(readOnlyErrors, []);
  await readOnly.close();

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
    "agent editing on every mount (issues on their fields, valid picture, save with the draft frozen while it is in flight, " +
    "kept draft across reload, a real save conflict " +
    "keeping the draft, save and run); composition editing on every mount (a new router's issues on its routing fields, built " +
    "until Foundry accepts it and the canvas is drawn, saved and run, the Console's routing panel naming the chosen branch); " +
    "supervisors on every mount (a SUPERVISOR composition on a created supervisor, its worker listed and drawn, saved and run, " +
    "the task's agent run and then the worker's run opened from the Console); " +
    "the read-only reasons without the stores; unmount; and the standalone refusal of oidc " +
    "without a token source.");
} finally {
  await browser?.close();
  for (const server of servers) server.kill();
}
