import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { act } from "react-test-renderer";
import { MemoryRouter } from "react-router-dom";
import type { FoundryAgentRun, FoundryAgentView, FoundryCompositionRunSummary, FoundryCompositionView, FoundryCheckpointHistory, FoundryProfile } from "@unfurl/foundry-client";
import { FoundryApp, FoundryBoundary } from "./FoundryApp.js";
import { agentPath, compositionPath, phasePath, runPath } from "./paths.js";
import {
  TENANT,
  USER,
  byClass,
  memoryStorage,
  recorded,
  recordedBody,
  recordedRunId,
  renderAt,
  renderTree,
  replayClient,
  replayFoundry,
  settle,
  textOf
} from "./testSupport.js";

const BANNER = "This Foundry is unauthenticated: it trusts the network, and requests name the tenant and user in headers.";
const CHECKPOINT_NOTE = "Per-event detail is not kept in this assembly: this run is drawn from its checkpoints.";

describe("Configurator home", () => {
  it("lists the tenant's agents with identity in the contract: bearer tokens, no banner, compositions opened by reference", async () => {
    const replay = replayFoundry("secured");
    const view = await renderAt("/", replayClient("secured", replay));
    const text = textOf(view);
    assert.match(text, /air-agent@1\.0\.0 \(default\)/);
    assert.match(text, /fabric-authoring@1\.0\.0/);
    assert.ok(!text.includes(BANNER));
    assert.match(text, /Foundry lists compositions once it serves GET \/management\/compositions \(its Phase 10 slice 4\)/);
    assert.ok(replay.sent.length > 0 && replay.sent.every(call => call.init?.headers?.Authorization === "Bearer token-test"));
    assert.ok(replay.sent.every(call => call.init?.headers?.["X-Unfurl-Tenant"] === undefined));
    await act(async () => { view.unmount(); });
  });

  it("shows the banner without identity, and names the caller in headers on every request", async () => {
    const replay = replayFoundry("open");
    const view = await renderAt("/configurator", replayClient("open", replay));
    assert.ok(textOf(view).includes(BANNER));
    assert.match(textOf(view), /air-agent@1\.0\.0/);
    assert.ok(replay.sent.every(call => call.init?.headers?.["X-Unfurl-Tenant"] === TENANT && call.init?.headers?.["X-Unfurl-User"] === USER));
    assert.ok(replay.sent.every(call => call.init?.headers?.Authorization === undefined));
    await act(async () => { view.unmount(); });
  });

  it("says a Foundry whose profile does not serve compositions does not serve them", async () => {
    const profile = recordedBody<FoundryProfile>("secured.profile");
    const notServing = { ...profile, routes: profile.routes.filter(route => !route.startsWith("GET /management/compositions")) };
    const replay = replayFoundry("secured", { "GET /management/profile": { status: 200, body: notServing } });
    const view = await renderAt("/configurator", replayClient("secured", replay));
    assert.match(textOf(view), /This Foundry does not serve compositions: composition\.run is not in its profile\./);
    assert.equal(view.root.findAll(node => node.type === "input" && node.parent?.type === "label" && String(node.parent.children[0]).startsWith("Composition")).length, 0);
    await act(async () => { view.unmount(); });
  });

  it("names the permission a refused route needs, from Foundry's real 403", async () => {
    const replay = replayFoundry("secured", { "GET /management/agents": { status: 403, body: recorded("secured.forbidden").body } });
    const view = await renderAt("/configurator", replayClient("secured", replay));
    assert.match(textOf(view), /Agents could not be listed: Not permitted: this needs the foundry\.agent\.discover permission/);
    await act(async () => { view.unmount(); });
  });

  it("refuses a composition reference that is not exact, without calling Foundry", async () => {
    const replay = replayFoundry("secured");
    const view = await renderAt("/configurator", replayClient("secured", replay));
    const before = replay.sent.length;
    const input = view.root.findAll(node => node.type === "input")[0]!;
    await act(async () => { input.props.onChange({ target: { value: "air-review" } }); });
    await act(async () => { view.root.findAllByType("form")[0]!.props.onSubmit({ preventDefault() { } }); });
    assert.match(textOf(view), /not an exact id@version reference: air-review/);
    assert.equal(replay.sent.length, before);
    await act(async () => { view.unmount(); });
  });
});

describe("Configurator agent and composition views", () => {
  it("draws a single-phase agent's loop with unavailable reasons as visible text, and its stage table", async () => {
    const view = await renderAt(agentPath("air-agent@1.0.0"), replayClient("secured", replayFoundry("secured")));
    const text = textOf(view);
    assert.equal(view.root.findAllByType("svg").length, 1);
    assert.match(text, /Unavailable: Tenant budgets: no cost store in/);
    assert.match(text, /unavailable: RAG: no retriever in this composition/);
    assert.equal(byClass(view, "g", "foundry-node-unavailable").length, 3);
    assert.ok(byClass(view, "g", "foundry-node-unconfigured").length > 0);
    assert.equal(byClass(view, "g", "foundry-node-stage").length, 10);
    await act(async () => { view.unmount(); });
  });

  it("says a loop shape version this UI does not know, and still shows every stage", async () => {
    const recordedAgent = recordedBody<FoundryAgentView>("secured.agentView");
    const agent = { ...recordedAgent, loops: { ...recordedAgent.loops, reply: { ...recordedAgent.loops.reply!, loopShapeVersion: 2 } } };
    const replay = replayFoundry("secured", { "GET /management/agents/air-agent%401.0.0/view": { status: 200, body: agent } });
    const view = await renderAt(agentPath("air-agent@1.0.0"), replayClient("secured", replay));
    assert.match(textOf(view), /This Foundry uses a loop shape this UI does not know \(version 2\)\./);
    assert.equal(view.root.findAllByType("svg").length, 0);
    assert.equal(view.root.findAllByType("caption").find(caption => caption.children.includes("Stages")) !== undefined, true);
    assert.equal(view.root.findAll(node => node.type === "tr" && node.parent?.type === "tbody").length, 10);
    await act(async () => { view.unmount(); });
  });

  it("draws a multi-phase agent's phase graph, and the chosen phase's loop with its back-edge limits", async () => {
    const client = replayClient("secured", replayFoundry("secured"));
    const graph = await renderAt(agentPath("fabric-authoring@1.0.0"), client);
    assert.equal(byClass(graph, "g", "foundry-node-phase").length, 3);
    assert.match(textOf(graph), /Select a phase to see its loop\./);
    await act(async () => { graph.unmount(); });

    const phase = await renderAt(phasePath("fabric-authoring@1.0.0", "route-request"), client);
    assert.equal(phase.root.findAllByType("svg").length, 2);
    assert.match(textOf(phase), /Loop of phase route-request/);
    assert.match(textOf(phase), /tool-round: maxToolIterations 2/);
    assert.ok(byClass(phase, "g", "foundry-node-selected").length === 1);
    await act(async () => { phase.unmount(); });
  });

  it("says Foundry's 404 for an agent that does not exist", async () => {
    const replay = replayFoundry("secured", { "GET /management/agents/nobody%401.0.0/view": { status: 404, body: recorded("secured.unknownAgent").body } });
    const view = await renderAt(agentPath("nobody@1.0.0"), replayClient("secured", replay));
    assert.match(textOf(view), /The view of nobody@1\.0\.0 could not be read/);
    await act(async () => { view.unmount(); });
  });

  it("draws a GRAPH composition with its output gate, and lists its tasks", async () => {
    const view = await renderAt(compositionPath("air-review@1.0.0"), replayClient("open", replayFoundry("open")));
    assert.equal(byClass(view, "g", "foundry-node-task").length, 2);
    assert.equal(byClass(view, "g", "foundry-node-gate").length, 1);
    assert.match(textOf(view), /Pattern: GRAPH/);
    assert.match(textOf(view), /draft to check \(FLOW\)/);
    await act(async () => { view.unmount(); });
  });
});

describe("Console composition runs with tasks named like the drawing's elements", () => {
  /** Regression: a task Foundry accepts as `response` once made the canvas INVALID_GRAPH; it is drawn as a task. */
  it("draws the task and gives it, not the drawing's response node, the run's status", async () => {
    const runId = recordedRunId("open.compositionHistory");
    const renamed = (id: string) => (id === "draft" ? "output-gate" : id === "check" ? "response" : id);
    const view = recordedBody<FoundryCompositionView>("open.compositionView");
    const history = recordedBody<FoundryCheckpointHistory<FoundryCompositionRunSummary>>("open.compositionHistory");
    const replay = replayFoundry("open", {
      "GET /management/compositions/air-review%401.0.0/view": { status: 200, body: { ...view,
        tasks: view.tasks.map(task => ({ ...task, id: renamed(task.id) })),
        edges: view.edges.map(edge => ({ ...edge, from: renamed(edge.from), to: renamed(edge.to) })) } },
      [`GET /management/compositions/runs/${runId}/events?limit=200`]: { status: 200, body: { ...history,
        run: { ...history.run, tasks: history.run.tasks.map(task => ({ ...task, taskId: renamed(task.taskId) })) } } }
    });
    const rendered = await renderAt(runPath("composition", runId), replayClient("open", replay));
    assert.ok(!textOf(rendered).includes("cannot be drawn"));
    assert.equal(byClass(rendered, "g", "foundry-node-task").length, 2);
    assert.equal(byClass(rendered, "g", "foundry-node-gate").length, 1);
    assert.equal(byClass(rendered, "g", "foundry-node-response").length, 1);
    assert.equal(byClass(rendered, "g", "foundry-status-completed").length, 2);
    assert.ok(byClass(rendered, "g", "foundry-status-completed").every(node => node.props.className.includes("foundry-node-task")));
    await act(async () => { rendered.unmount(); });
  });
});

describe("Console runs drawn from checkpoints", () => {
  it("draws a completed agent run with the checkpoint note, its counters, timeline and output, and stops reading", async () => {
    const runId = recordedRunId("secured.agentRun");
    const replay = replayFoundry("secured");
    const view = await renderAt(runPath("agent", runId), replayClient("secured", replay));
    const text = textOf(view);
    const history = recordedBody<FoundryCheckpointHistory<unknown>>("secured.agentHistory");
    assert.equal(history.source, "CHECKPOINT");
    assert.ok(text.includes(CHECKPOINT_NOTE));
    assert.match(text, /Status: COMPLETED/);
    assert.ok(!text.includes("refreshing while the run is in progress"));
    assert.ok(text.includes(`Timeline (${history.timeline.length} entries)`));
    assert.match(text, /Phase completed\. The active stage is not known from checkpoints\./);
    assert.match(text, /air-gapped/);
    assert.equal(view.root.findAllByType("details").length, 1);
    await act(async () => { view.unmount(); });
  });

  it("draws a composition run from its history with each task's status and the checkpoint note", async () => {
    const runId = recordedRunId("open.compositionHistory");
    const view = await renderAt(runPath("composition", runId), replayClient("open", replayFoundry("open")));
    const text = textOf(view);
    assert.ok(text.includes(CHECKPOINT_NOTE));
    assert.ok(text.includes(BANNER));
    assert.equal(byClass(view, "g", "foundry-status-completed").length, 2);
    assert.match(text, /CHILD_AGENT calls/);
    await act(async () => { view.unmount(); });
  });
});

describe("Console refresh of a run in progress", () => {
  afterEach(() => { mock.timers.reset(); });

  /** The recorded completed run turned back into one still running: the same run, as an earlier read would have seen it. */
  const running = () => {
    const run = recordedBody<FoundryAgentRun>("secured.agentRun");
    const history = recordedBody<FoundryCheckpointHistory<FoundryAgentRun>>("secured.agentHistory");
    const phases = run.phases.map(phase => ({ ...phase, status: "RUNNING" as const, completedAt: null }));
    return {
      run: { ...run, status: "RUNNING" as const, phases, output: null },
      history: { ...history, run: { ...history.run, status: "RUNNING" as const, phases } }
    };
  };

  it("re-reads with backoff while the run is not terminal and stops at its terminal status", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const runId = recordedRunId("secured.agentRun");
    const reads: number[] = [];
    const replay = replayFoundry("secured", {
      [`GET /management/agents/runs/${runId}`]: index => { reads.push(index); return { status: 200, body: index === 0 ? running().run : recorded("secured.agentRun").body }; },
      [`GET /management/agents/runs/${runId}/events?limit=200`]: index => ({ status: 200, body: index === 0 ? running().history : recorded("secured.agentHistory").body })
    });
    const view = await renderAt(runPath("agent", runId), replayClient("secured", replay));
    assert.match(textOf(view), /Status: RUNNING \(refreshing while the run is in progress\)/);
    await act(async () => { mock.timers.tick(999); });
    await settle();
    assert.equal(reads.length, 1);
    await act(async () => { mock.timers.tick(1); });
    await settle();
    assert.equal(reads.length, 2);
    assert.match(textOf(view), /Status: COMPLETED/);
    await act(async () => { mock.timers.tick(60_000); });
    await settle();
    assert.equal(reads.length, 2);
    await act(async () => { view.unmount(); });
  });

  it("keeps the last good read when a refresh fails, says why, and retries on request", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const runId = recordedRunId("secured.agentRun");
    const replay = replayFoundry("secured", {
      [`GET /management/agents/runs/${runId}`]: index => index === 1
        ? { status: 403, body: recorded("secured.forbidden").body }
        : { status: 200, body: index === 0 ? running().run : recorded("secured.agentRun").body },
      [`GET /management/agents/runs/${runId}/events?limit=200`]: index => ({ status: 200, body: index === 0 ? running().history : recorded("secured.agentHistory").body })
    });
    const view = await renderAt(runPath("agent", runId), replayClient("secured", replay));
    await act(async () => { mock.timers.tick(1_000); });
    await settle();
    assert.match(textOf(view), /Status: RUNNING/);
    assert.match(textOf(view), /Refreshing stopped: Not permitted: this needs the foundry\.agent\.read permission/);
    const retry = view.root.findAll(node => node.type === "button" && node.children.includes("Retry"))[0]!;
    await act(async () => { retry.props.onClick(); });
    await settle();
    assert.match(textOf(view), /Status: COMPLETED/);
    assert.ok(!textOf(view).includes("Refreshing stopped"));
    await act(async () => { view.unmount(); });
  });
});

describe("containment and routing", () => {
  it("keeps a render failure inside the webapp", async () => {
    const original = console.error;
    console.error = () => { };
    try {
      const Broken = () => { throw new Error("broken screen"); };
      const view = await renderTree(<div><FoundryBoundary><Broken /></FoundryBoundary><p>host content</p></div>);
      assert.match(textOf(view), /Foundry failed to render\. Navigate away and retry\. host content/);
      await act(async () => { view.unmount(); });
    } finally {
      console.error = original;
    }
  });

  it("answers an unknown path with a link to the Configurator", async () => {
    const view = await renderTree(
      <MemoryRouter initialEntries={["/no-such-page"]}>
        <FoundryApp session={{ client: replayClient("secured", replayFoundry("secured")), tenantId: TENANT, userId: USER, drafts: memoryStorage() }} />
      </MemoryRouter>
    );
    assert.match(textOf(view), /This page does not exist\./);
    await act(async () => { view.unmount(); });
  });
});
