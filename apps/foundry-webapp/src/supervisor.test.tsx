/**
 * Wave 5 tests (LLD-foundry-configurator-and-console 12.7): the `SUPERVISOR` editor and the Console's drill-down from a
 * composition task to its agent run and from a supervisor's run to its worker's, replaying answers recorded from two real
 * Foundry servers built from Phase 10 slice 5 (`foundry-slice5-recorded.json`), with identity in the contract and without.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import type { FoundryAgentRun, FoundryAgentSummary, FoundryCompositionRequest, FoundryCompositionRunSummary, FoundryHistory } from "@unfurl/foundry-client";
import { WORKERS_ARE_AGENT_TOOLS, compositionTargets } from "./CompositionEditor.js";
import { defaultTaskAgent, taskAgentChoices } from "./compositionDraft.js";
import { COMPOSITION_DRAFTS, draftSlotKey, newCompositionSlot } from "./draftStore.js";
import { agentPath, runPath } from "./paths.js";
import { WORKER_WAIT_ENDS } from "./screens/AgentRunScreen.js";
import {
  TENANT,
  afterValidation,
  answer,
  button,
  byClass,
  field,
  memoryStorage,
  openAt,
  recorded,
  recordedBody,
  renderedPointers,
  settle,
  textIn,
  textOf
} from "./testSupport.js";

const VALIDATE = "POST /management/compositions/validate";
const CREATE = "POST /management/compositions";
const NEW_SUPERVISOR = "/configurator/compositions/new?pattern=SUPERVISOR";
const PATHS = ["secured", "open"] as const;

/** A region of the rendered screen by its accessible name. */
function region(view: ReactTestRenderer, name: string): ReactTestInstance {
  return view.root.find(node => typeof node.type === "string" && node.props["aria-label"] === name);
}

/** The link targets inside a rendered node. */
function linksIn(node: ReactTestInstance): string[] {
  return node.findAll(child => typeof child.props.to === "string" && typeof child.type !== "string").map(child => String(child.props.to));
}

/** Draft storage holding the recorded supervisor create request as the kept new-SUPERVISOR draft. */
function keptSupervisor(path: "secured" | "open") {
  const storage = memoryStorage();
  const request = structuredClone(recorded(`slice5:${path}.create.supervisor`).request.body) as FoundryCompositionRequest;
  storage.setItem(draftSlotKey(COMPOSITION_DRAFTS, TENANT, newCompositionSlot("SUPERVISOR")),
    JSON.stringify({ sourceRef: null, request, updatedAt: "2026-12-10T10:00:00.000Z" }));
  return storage;
}

describe("SUPERVISOR in the Configurator (LLD 12.1, 12.3 and 12.4)", () => {
  for (const path of PATHS) {
    it(`offers a new SUPERVISOR on a Foundry from slice 5 (${path})`, async () => {
      const { view } = await openAt(`slice5:${path}`, "/configurator", { "GET /management/compositions": { status: 200, body: [] } });
      assert.match(textIn(region(view, "Compositions")), /New GRAPH composition New SINGLE composition New ROUTER composition New SUPERVISOR composition/);
      await act(async () => { view.unmount(); });
    });
  }

  it("starts a new supervisor on the first agent with workers, listing each agent's workers in the agent field", async () => {
    const { view, replay } = await openAt("slice5:secured", NEW_SUPERVISOR, { [VALIDATE]: answer("slice5:secured.validate.supervisor") });
    await afterValidation();
    const agents = taskAgentChoices(recordedBody<FoundryAgentSummary[]>("slice5:secured.agents"));
    const agentField = field(view, "/definition/tasks/0/target/agentRef").findByType("select");
    assert.equal(agentField.props.value, defaultTaskAgent("SUPERVISOR", agents));
    assert.match(textIn(agentField), /desk-lead@1\.0\.0 \(workers: air-agent@1\.0\.0\)/);
    assert.match(textIn(agentField), /desk-waiting-lead@1\.0\.0 \(workers: desk-checker@1\.0\.0\)/);
    const sent = replay.sent.find(request => request.url.endsWith("/management/compositions/validate"));
    assert.deepEqual(JSON.parse(String(sent?.init?.body)).definition.tasks.map((task: { id: string }) => task.id), ["supervise"]);
    // One task, no edges: the task list adds nothing, and the fields are exactly the editor's targets.
    assert.match(textIn(region(view, "Tasks")), /A SUPERVISOR composition has exactly its one task; its workers are its agent's agent tools\./);
    assert.equal(view.root.findAll(node => node.type === "button" && /Add (task|branch)/.test(textIn(node))).length, 0);
    const request = JSON.parse(String(sent?.init?.body)) as FoundryCompositionRequest;
    assert.deepEqual([...new Set(renderedPointers(view))].sort(), [...new Set(compositionTargets(request, 0))].sort());
    // The chosen supervisor's agent tools fill both of its task's scopes (LLD 12.3).
    const workers = agents.find(choice => choice.ref === defaultTaskAgent("SUPERVISOR", agents))!.workers.map(worker => `agent:${worker}`);
    const task = (request.definition.tasks as { toolScope: string[]; permissionScope: string[] }[])[0]!;
    assert.deepEqual([task.toolScope, task.permissionScope], [workers, workers]);
    await act(async () => { view.unmount(); });
  });

  it("refills both scopes when another supervisor is chosen, keeping the author's other entries", async () => {
    const { view } = await openAt("slice5:secured", NEW_SUPERVISOR, { [VALIDATE]: answer("slice5:secured.validate.supervisor") });
    await afterValidation();
    const scope = (name: string) => field(view, `/definition/tasks/0/${name}`).findByType("input");
    await act(async () => { scope("toolScope").props.onChange({ target: { value: `${scope("toolScope").props.value}, lookup` } }); });
    await act(async () => { field(view, "/definition/tasks/0/target/agentRef").findByType("select").props.onChange({ target: { value: "desk-waiting-lead@1.0.0" } }); });
    assert.equal(scope("toolScope").props.value, "lookup, agent:desk-checker@1.0.0");
    assert.equal(scope("permissionScope").props.value, "agent:desk-checker@1.0.0");
    await act(async () => { view.unmount(); });
  });

  for (const path of PATHS) {
    it(`places Foundry's SUPERVISOR_WITHOUT_WORKERS on the task's agent, and lists no workers (${path})`, async () => {
      const { view } = await openAt(`slice5:${path}`, NEW_SUPERVISOR, { [VALIDATE]: answer(`slice5:${path}.validate.withoutWorkers`) });
      await afterValidation();
      assert.match(textIn(field(view, "/definition/tasks/0/target/agentRef")), /\(SUPERVISOR_WITHOUT_WORKERS\)/);
      const panel = textIn(region(view, "Supervisor"));
      assert.ok(panel.includes(WORKERS_ARE_AGENT_TOOLS));
      assert.match(panel, /No workers are listed/);
      assert.ok(button(view, "Save").props.disabled, "a draft with issues cannot be saved");
      await act(async () => { view.unmount(); });
    });

    it(`places Foundry's SUPERVISOR_WORKER_OUT_OF_SCOPE on each scope that leaves out the worker (${path})`, async () => {
      const { view } = await openAt(`slice5:${path}`, NEW_SUPERVISOR, { [VALIDATE]: answer(`slice5:${path}.validate.outOfScope`) });
      await afterValidation();
      for (const scope of ["toolScope", "permissionScope"]) {
        assert.match(textIn(field(view, `/definition/tasks/0/${scope}`)), /\(SUPERVISOR_WORKER_OUT_OF_SCOPE\)/);
      }
      assert.ok(button(view, "Save").props.disabled, "a draft with issues cannot be saved");
      await act(async () => { view.unmount(); });
    });

    it(`lists and draws the workers of an accepted supervisor, linking each agent (${path})`, async () => {
      const { view } = await openAt(`slice5:${path}`, NEW_SUPERVISOR, { [VALIDATE]: answer(`slice5:${path}.validate.supervisor`) },
        keptSupervisor(path));
      await afterValidation();
      const panel = region(view, "Supervisor");
      assert.ok(linksIn(panel).includes(agentPath("air-agent@1.0.0")), "the worker links its agent");
      assert.ok(linksIn(panel).includes(agentPath("desk-lead@1.0.0")), "the supervisor agent is linked, where workers are changed");
      assert.equal(byClass(view, "g", "foundry-node-worker").length, 1, "the canvas draws the worker");
      assert.equal(byClass(view, "g", "foundry-edge-delegation").length, 1);
      await act(async () => { view.unmount(); });
    });

    it(`saves and runs a supervisor, and opens its run with the task's agent run linked (${path})`, async () => {
      const { view, replay } = await openAt(`slice5:${path}`, NEW_SUPERVISOR,
        { [VALIDATE]: answer(`slice5:${path}.validate.supervisor`), [CREATE]: answer(`slice5:${path}.create.supervisor`) }, keptSupervisor(path));
      await afterValidation();
      const input = view.root.find(node => node.type === "textarea" && textIn(node.parent!).includes("Run input"));
      await act(async () => { input.props.onChange({ target: { value: "{\"userMessage\": \"hello\"}" } }); });
      await act(async () => { button(view, "Save and run").props.onClick(); });
      await settle(10);
      const start = replay.sent.find(request => request.url.endsWith("/compositions/start"));
      assert.deepEqual(JSON.parse(String(start?.init?.body)), recorded(`slice5:${path}.start.supervised`).request.body);
      const history = recordedBody<FoundryHistory<FoundryCompositionRunSummary>>(`slice5:${path}.history.supervised`);
      assert.match(textOf(view), new RegExp(`Composition run ${history.run.runId}`));
      assert.ok(linksIn(region(view, "Canvas")).includes(runPath("agent", history.run.tasks[0]!.childRunId!)));
      await act(async () => { view.unmount(); });
    });
  }
});

describe("supervisor runs in the Console (LLD 12.6)", () => {
  for (const path of PATHS) {
    it(`links a composition task to the agent run it started, and lists the supervisor's workers (${path})`, async () => {
      const history = recordedBody<FoundryHistory<FoundryCompositionRunSummary>>(`slice5:${path}.history.supervised`);
      assert.equal(history.source, "CHECKPOINT");
      const task = history.run.tasks[0]!;
      assert.equal(typeof task.childRunId, "string", "Foundry names the task's agent run");
      assert.ok(task.activationId?.startsWith(`${history.run.runId}/a`), "and its activation");
      const { view } = await openAt(`slice5:${path}`, runPath("composition", history.run.runId));
      const canvas = region(view, "Canvas");
      const row = canvas.find(node => node.type === "tr" && textIn(node).trim().startsWith("supervise"));
      assert.deepEqual(linksIn(row), [agentPath("desk-lead@1.0.0"), runPath("agent", task.childRunId!)]);
      assert.match(textIn(region(view, "Workers")), /Worker air-agent@1\.0\.0 ?, an agent tool of supervise; its runs are listed on the supervisor task's agent run/);
      await act(async () => { view.unmount(); });
    });

    it(`opens each worker's run from its supervisor's run (${path})`, async () => {
      const supervisor = recordedBody<FoundryHistory<unknown>>(`slice5:${path}.agentHistory.supervisor`);
      const call = supervisor.timeline.find(entry => entry.type === "CALL" && entry.delegation !== undefined);
      assert.ok(call && call.type === "CALL" && call.delegation, "Foundry names the worker run on the agent tool's call");
      assert.equal(call.delegation.workerRef, "air-agent@1.0.0");
      const runId = recorded(`slice5:${path}.agentRun.supervisor`).request.path.split("/")[4]!;
      const { view } = await openAt(`slice5:${path}`, runPath("agent", runId));
      const workers = region(view, "Workers");
      assert.deepEqual(linksIn(workers), [agentPath("air-agent@1.0.0"), runPath("agent", call.delegation.childRunId)]);
      assert.ok(linksIn(view.root.find(node => node.type === "table" && textIn(node).trim().startsWith("Timeline"))).includes(runPath("agent", call.delegation.childRunId)),
        "the timeline's agent-tool call links the worker run");
      assert.equal(view.root.findAll(node => node.props["aria-label"] === "Worker wait").length, 0, "a finished supervisor waits on nothing");
      await act(async () => { view.unmount(); });

      // The worker's run opens on its own: a completed run of the worker agent.
      const worker = await openAt(`slice5:${path}`, runPath("agent", call.delegation.childRunId));
      assert.match(textOf(worker.view), /Status: COMPLETED/);
      assert.ok(linksIn(region(worker.view, "Run")).includes(agentPath("air-agent@1.0.0")));
      await act(async () => { worker.view.unmount(); });
    });

    it(`shows a supervisor waiting on its worker, links the worker run, and offers no decision (${path})`, async () => {
      const run = recordedBody<FoundryAgentRun>(`slice5:${path}.agentRun.waitingSupervisor`);
      const wait = run.phases.find(phase => phase.toolWait?.waitKind === "WORKER")?.toolWait;
      assert.ok(wait?.childRunId, "Foundry answers a WORKER wait with the worker run");
      assert.equal(wait.approvalId, null);
      const { view } = await openAt(`slice5:${path}`, runPath("agent", run.runId));
      const panel = region(view, "Worker wait");
      assert.match(textIn(panel), /Phase act waits on its worker desk-checker@1\.0\.0 ?, run /);
      assert.ok(linksIn(panel).includes(runPath("agent", wait.childRunId)));
      assert.ok(textIn(panel).includes(WORKER_WAIT_ENDS));
      assert.match(textOf(view), new RegExp(`waits for worker run ${wait.childRunId}`));
      assert.equal(view.root.findAll(node => node.type === "button" && /continue|approve/i.test(textIn(node))).length, 0);
      await act(async () => { view.unmount(); });

      // The worker itself waits for the approval of its tool.
      const worker = await openAt(`slice5:${path}`, runPath("agent", wait.childRunId));
      assert.match(textOf(worker.view), /waits for approval .+ of lookup/);
      await act(async () => { worker.view.unmount(); });
    });
  }
});
