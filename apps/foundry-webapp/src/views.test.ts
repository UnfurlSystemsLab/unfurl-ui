import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FoundryAgentView, FoundryCompositionRunSummary, FoundryCompositionView, FoundryCheckpointHistory, FoundryHistoryPage } from "@unfurl/foundry-client";
import { loopLayout, patternLayout } from "@unfurl/graph-layout";
import { HISTORY_PAGE_SIZE, MAX_HISTORY_PAGES, pollDelayMs, readWholeHistory } from "./history.js";
import { agentPath, editCompositionPath, newCompositionPath, phasePath, runPath } from "./paths.js";
import { recordedBody } from "./testSupport.js";
import { DELEGATION_EDGE_LABEL, FALLBACK_EDGE_LABEL, ROUTING_REFUSALS, compositionFlow, fallbackOf, limitText, routerOutcome, loopFlow, phaseGraphFlow, runOverlay, stageLabel, unavailableStages, unconfiguredStages, workerOfTool, wrapText } from "./views.js";

describe("view builders over recorded Foundry views", () => {
  it("turns the recorded loop into loop shape version 1's stages and labelled back edges", () => {
    const view = recordedBody<FoundryAgentView>("secured.agentView");
    const loop = view.loops.reply!;
    const flow = loopFlow(loop);
    assert.deepEqual(flow.stages.map(stage => stage.id), loop.stages.map(stage => stage.id));
    assert.equal(flow.stages.find(stage => stage.id === "reason")?.detail, "model: air-primary");
    assert.deepEqual(flow.backEdges, []);
    // The recorded view is drawable with the known shape: its stages are exactly version 1's.
    assert.equal(loopLayout(loop.loopShapeVersion, flow).kind, "POSITIONED");
    assert.equal(unavailableStages(loop).get("budget"), "Tenant budgets: no cost store in this composition");
    assert.ok(unconfiguredStages(loop).has("input-policy"));
    assert.ok(!unconfiguredStages(loop).has("reason"));
  });

  it("labels the recorded harness loop's back edges with their limits, in the server's order", () => {
    const loop = recordedBody<FoundryAgentView>("secured.agentView.fabricAuthoring").loops["route-request"]!;
    const flow = loopFlow(loop);
    assert.deepEqual(flow.backEdges.map(edge => [edge.id, edge.from, edge.to, edge.kind, edge.label]), [
      ["back:tool-round", "tool-execution", "reason", "BACK", "tool-round: maxToolIterations 2"],
      ["back:turn", "release", "build-context", "BACK", "turn: maxTurns 4, maxDurationMillis 0, scope HARNESS"]
    ]);
    const picture = loopLayout(loop.loopShapeVersion, flow);
    assert.equal(picture.kind, "POSITIONED");
    assert.ok(picture.kind === "POSITIONED" && picture.edges.filter(edge => edge.kind === "BACK").length === 2);
  });

  it("keeps a stage it does not name under its id", () => {
    assert.equal(stageLabel("tool-policy"), "Tool policy");
    assert.equal(stageLabel("a-future-stage"), "a-future-stage");
    assert.equal(limitText({ maxToolIterations: 3, onLimit: "FAIL" }), "maxToolIterations 3, onLimit FAIL");
  });

  it("draws the recorded multi-phase agent's flow and conditional edges", () => {
    const view = recordedBody<FoundryAgentView>("secured.agentView.fabricAuthoring");
    const graph = phaseGraphFlow(view);
    assert.deepEqual(graph.nodes.map(node => node.id), ["route-request", "propose-needs", "propose-composition"]);
    const conditional = graph.edges.find(edge => edge.from === "route-request");
    assert.equal(conditional?.kind, "CONDITIONAL");
    assert.equal(conditional?.label, "$.phases.route-request.output.kind == 'continue'");
    assert.equal(graph.edges.find(edge => edge.from === "propose-needs")?.kind, "FLOW");
  });

  it("draws the recorded composition with the layout's output gate and response", () => {
    const view = recordedBody<FoundryCompositionView>("secured.compositionView");
    const flow = compositionFlow(view);
    assert.deepEqual(flow.nodes.map(node => [node.id, node.detail]), [["draft", "air-agent@1.0.0"], ["check", "air-agent@1.0.0"]]);
    const picture = patternLayout(view.pattern, flow);
    assert.equal(picture.kind, "POSITIONED");
    assert.ok(picture.kind === "POSITIONED" && picture.nodes.some(node => node.kind === "GATE"));
  });

  it("draws a recorded router: the classifier above its branches, each conditional edge labelled with its condition", () => {
    const view = recordedBody<FoundryCompositionView>("slice4:secured.compositionView.created");
    const flow = compositionFlow(view);
    assert.deepEqual(flow.edges.map(edge => edge.label), ["tasks.classify.output.assistantMessage == 'air-gapped'",
      "tasks.classify.output.assistantMessage != 'air-gapped'"]);
    assert.equal(fallbackOf(view), null, "onNoRoute FAIL has no fallback");
    const picture = patternLayout("ROUTER", flow);
    assert.equal(picture.kind, "POSITIONED");
    if (picture.kind !== "POSITIONED") return;
    const row = (id: string) => picture.nodes.find(node => node.id === id)!.y;
    assert.ok(row("classify") < row("accept"));
    assert.equal(row("accept"), row("escalate"));
  });

  it("labels the edge into a recorded router's fallback, and marks the fallback task, from the view's routing", () => {
    const view = recordedBody<FoundryCompositionView>("slice4:secured.compositionView.fallback");
    assert.equal(fallbackOf(view), "escalate");
    const flow = compositionFlow(view);
    assert.deepEqual(flow.edges.map(edge => edge.label), ["tasks.classify.output.assistantMessage == 'never'", FALLBACK_EDGE_LABEL]);
    assert.equal(flow.nodes.find(node => node.id === "escalate")?.detail, "air-agent@1.0.0 (fallback)");
  });

  it("marks run items by status, leaves pending items undrawn, and names what a tool wait waits for", () => {
    const overlay = runOverlay([
      { id: "a", status: "COMPLETED", errorCode: null },
      { id: "b", status: "FAILED", errorCode: "MODEL_TIMEOUT" },
      { id: "c", status: "WAITING", errorCode: null, toolWait: { toolCallId: "call-1", toolName: "deploy", approvalId: "ap-1" } },
      { id: "d", status: "PENDING", errorCode: null },
      { id: "e", status: "WAITING", errorCode: null,
        toolWait: { toolCallId: "call-2", toolName: "agent:writer@1.0.0", approvalId: null, waitKind: "WORKER", childRunId: "run-w" } }
    ]);
    assert.deepEqual(overlay.get("a"), { status: "completed" });
    assert.deepEqual(overlay.get("b"), { status: "failed", note: "MODEL_TIMEOUT" });
    assert.deepEqual(overlay.get("c"), { status: "waiting", note: "waits for approval ap-1 of deploy" });
    assert.equal(overlay.has("d"), false);
    assert.deepEqual(overlay.get("e"), { status: "waiting", note: "waits for worker run run-w" });
    assert.equal(workerOfTool("agent:writer@1.0.0"), "writer@1.0.0");
  });

  it("adds a supervisor's workers as WORKER nodes with fresh ids and labelled delegation edges (LLD 12.5)", () => {
    const view: FoundryCompositionView = { ref: "desk@1.0.0", digest: "d", source: "created", pattern: "SUPERVISOR",
      tasks: [{ id: "worker:writer@1.0.0", agentRef: "lead@1.0.0" }], edges: [], routing: null, handoff: null,
      workers: [{ supervisorTaskId: "worker:writer@1.0.0", agentRef: "writer@1.0.0" }, { supervisorTaskId: "worker:writer@1.0.0", agentRef: "checker@1.0.0" }] };
    const flow = compositionFlow(view);
    assert.deepEqual(flow.nodes.map(node => [node.id, node.kind, node.label]), [
      ["worker:writer@1.0.0", "TASK", "worker:writer@1.0.0"],
      ["worker:writer@1.0.0#2", "WORKER", "writer@1.0.0"],
      ["worker:checker@1.0.0", "WORKER", "checker@1.0.0"]
    ]);
    assert.deepEqual(flow.edges.map(edge => [edge.from, edge.to, edge.kind, edge.label]), [
      ["worker:writer@1.0.0", "worker:writer@1.0.0#2", "DELEGATION", DELEGATION_EDGE_LABEL],
      ["worker:writer@1.0.0", "worker:checker@1.0.0", "DELEGATION", DELEGATION_EDGE_LABEL]
    ]);
    assert.equal(flow.nodes[1]!.detail, "worker of worker:writer@1.0.0");
    assert.equal(patternLayout("SUPERVISOR", flow).kind, "POSITIONED");
    assert.deepEqual(compositionFlow({ ...view, pattern: "SINGLE" }).nodes.map(node => node.kind), ["TASK"], "only a SUPERVISOR draws workers");
  });

  it("wraps text at spaces, cuts long words, and ends a cut text with an ellipsis", () => {
    assert.deepEqual(wrapText("one two three", 7, 3), ["one two", "three"]);
    assert.deepEqual(wrapText("abcdefghij", 5, 2), ["abcd…"]);
    // A cut line keeps within the width, ellipsis included.
    assert.deepEqual(wrapText("aa bb cc dd", 5, 1), ["aa b…"]);
    assert.deepEqual(wrapText("aa bb cc dd", 6, 1), ["aa bb…"]);
    assert.deepEqual(wrapText("", 5, 2), []);
  });
});

describe("history reading and refresh pacing", () => {
  /** A recorded history split into pages of the requested size, as Foundry pages it. */
  const pagedReader = (history: FoundryCheckpointHistory<unknown>, size: number) => {
    const requests: FoundryHistoryPage[] = [];
    const read = async (page: FoundryHistoryPage): Promise<FoundryCheckpointHistory<unknown>> => {
      requests.push(page);
      const start = page.after === undefined ? 0 : Number(page.after);
      const end = start + size;
      return { ...history, timeline: history.timeline.slice(start, end), nextCursor: end < history.timeline.length ? String(end) : null };
    };
    return { read, requests };
  };

  it("reads the whole timeline in order across pages", async () => {
    const history = recordedBody<FoundryCheckpointHistory<unknown>>("secured.agentHistory");
    const { read, requests } = pagedReader(history, 3);
    const whole = await readWholeHistory(read);
    assert.deepEqual(whole.timeline, history.timeline);
    assert.equal(whole.nextCursor, null);
    assert.deepEqual(requests.map(request => request.after), [undefined, "3", "6"]);
    assert.ok(requests.every(request => request.limit === HISTORY_PAGE_SIZE));
  });

  it("refuses a repeated cursor and a timeline past the page bound, never shortening it silently", async () => {
    const history = recordedBody<FoundryCheckpointHistory<unknown>>("secured.agentHistory");
    await assert.rejects(readWholeHistory(async () => ({ ...history, nextCursor: "same" })), /repeated a history cursor/);
    let next = 0;
    await assert.rejects(readWholeHistory(async () => ({ ...history, nextCursor: String(next++) })),
      new RegExp(`more than ${MAX_HISTORY_PAGES * HISTORY_PAGE_SIZE} entries`));
  });

  it("backs off 1, 2, 4 and 8 seconds, then every 15 seconds", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 40].map(pollDelayMs), [1_000, 2_000, 4_000, 8_000, 15_000, 15_000]);
  });

  it("encodes references and run ids in every link", () => {
    assert.equal(agentPath("air-agent@1.0.0"), "/configurator/agents/air-agent%401.0.0");
    assert.equal(phasePath("a@1", "x/y"), "/configurator/agents/a%401/phases/x%2Fy");
    assert.equal(runPath("composition", "r 1"), "/console/runs/compositions/r%201");
  });
});

describe("router outcomes in runs (recorded from Foundry slice 4)", () => {
  /** A recorded history's run summary. */
  const runOf = (name: string) => recordedBody<FoundryCheckpointHistory<FoundryCompositionRunSummary>>(name).run;
  const view = (name: string) => recordedBody<FoundryCompositionView>(name);

  for (const path of ["secured", "open"] as const) {
    it(`says which branch the router chose, and that the other was not chosen (${path})`, () => {
      const outcome = routerOutcome(view(`slice4:${path}.compositionView.created`), runOf(`slice4:${path}.history.routed`));
      assert.deepEqual(outcome?.classifier, { taskId: "classify", status: "COMPLETED" });
      assert.deepEqual(outcome?.branches.map(branch => [branch.taskId, branch.status, branch.outcome]),
        [["accept", "COMPLETED", "chosen"], ["escalate", "SKIPPED", "not chosen"]]);
      assert.equal(outcome?.decision, "Chosen: accept");
    });

    it(`names Foundry's NO_ROUTE_MATCHED refusal (${path})`, () => {
      const run = runOf(`slice4:${path}.history.unroutable`);
      assert.equal(run.errorCode, "NO_ROUTE_MATCHED");
      const outcome = routerOutcome(view(`slice4:${path}.compositionView.unroutable`), run);
      assert.equal(outcome?.decision, ROUTING_REFUSALS.NO_ROUTE_MATCHED);
      assert.ok(outcome?.branches.every(branch => branch.outcome === "not chosen"));
    });

    it(`says the fallback ran when no branch matched (${path})`, () => {
      const outcome = routerOutcome(view(`slice4:${path}.compositionView.fallback`), runOf(`slice4:${path}.history.fallback`));
      assert.equal(outcome?.decision, "No branch matched; the fallback escalate ran");
      assert.deepEqual(outcome?.branches.map(branch => [branch.taskId, branch.condition, branch.fallback]),
        [["accept", "tasks.classify.output.assistantMessage == 'never'", false], ["escalate", null, true]]);
    });
  }

  it("guesses nothing: a classifier still running chooses nothing, an unlisted branch is pending, a cancelled one is not chosen", () => {
    const routed = view("slice4:secured.compositionView.created");
    const running = routerOutcome(routed, { errorCode: null, tasks: [{ taskId: "classify", status: "RUNNING" }] });
    assert.equal(running?.decision, "The classifier has not finished: no branch is chosen yet");
    assert.deepEqual(running?.branches.map(branch => branch.outcome), ["pending", "pending"]);
    const failed = routerOutcome(routed, { errorCode: "TASK_FAILED", tasks: [{ taskId: "classify", status: "FAILED" }] });
    assert.equal(failed?.decision, "The classifier failed: no branch was chosen");
    const cancelled = routerOutcome(routed, { errorCode: null, tasks: [{ taskId: "classify", status: "COMPLETED" },
      { taskId: "accept", status: "CANCELLED" }] });
    assert.deepEqual(cancelled?.branches.map(branch => branch.outcome), ["cancelled", "pending"]);
    assert.equal(cancelled?.decision, "The classifier finished; no branch has started yet");
    const limit = routerOutcome(routed, { errorCode: "ROUTE_LIMIT_EXCEEDED", tasks: [{ taskId: "classify", status: "COMPLETED" }] });
    assert.equal(limit?.decision, "More branches matched than maxBranches allows: the run failed");
  });

  it("has no outcome for a composition that is not a router", () => {
    assert.equal(routerOutcome(view("slice4:secured.compositionView.deployment"), runOf("slice4:secured.history.routed")), null);
  });

  it("encodes the composition editor's links", () => {
    assert.equal(newCompositionPath("ROUTER"), "/configurator/compositions/new?pattern=ROUTER");
    assert.equal(editCompositionPath("triage@1.0.0"), "/configurator/compositions/triage%401.0.0/edit");
  });
});
