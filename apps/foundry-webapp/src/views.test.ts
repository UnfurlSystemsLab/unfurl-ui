import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FoundryAgentView, FoundryCompositionView, FoundryHistory, FoundryHistoryPage } from "@unfurl/foundry-client";
import { loopLayout, patternLayout } from "@unfurl/graph-layout";
import { HISTORY_PAGE_SIZE, MAX_HISTORY_PAGES, pollDelayMs, readWholeHistory } from "./history.js";
import { agentPath, phasePath, runPath } from "./paths.js";
import { recordedBody } from "./testSupport.js";
import { compositionFlow, limitText, loopFlow, phaseGraphFlow, runOverlay, stageLabel, unavailableStages, unconfiguredStages, wrapText } from "./views.js";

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

  it("marks run items by status, leaves pending items undrawn, and names what a tool wait waits for", () => {
    const overlay = runOverlay([
      { id: "a", status: "COMPLETED", errorCode: null },
      { id: "b", status: "FAILED", errorCode: "MODEL_TIMEOUT" },
      { id: "c", status: "WAITING", errorCode: null, toolWait: { toolName: "deploy", approvalId: "ap-1" } },
      { id: "d", status: "PENDING", errorCode: null }
    ]);
    assert.deepEqual(overlay.get("a"), { status: "completed" });
    assert.deepEqual(overlay.get("b"), { status: "failed", note: "MODEL_TIMEOUT" });
    assert.deepEqual(overlay.get("c"), { status: "waiting", note: "waits for approval ap-1 of deploy" });
    assert.equal(overlay.has("d"), false);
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
  const pagedReader = (history: FoundryHistory<unknown>, size: number) => {
    const requests: FoundryHistoryPage[] = [];
    const read = async (page: FoundryHistoryPage): Promise<FoundryHistory<unknown>> => {
      requests.push(page);
      const start = page.after === undefined ? 0 : Number(page.after);
      const end = start + size;
      return { ...history, timeline: history.timeline.slice(start, end), nextCursor: end < history.timeline.length ? String(end) : null };
    };
    return { read, requests };
  };

  it("reads the whole timeline in order across pages", async () => {
    const history = recordedBody<FoundryHistory<unknown>>("secured.agentHistory");
    const { read, requests } = pagedReader(history, 3);
    const whole = await readWholeHistory(read);
    assert.deepEqual(whole.timeline, history.timeline);
    assert.equal(whole.nextCursor, null);
    assert.deepEqual(requests.map(request => request.after), [undefined, "3", "6"]);
    assert.ok(requests.every(request => request.limit === HISTORY_PAGE_SIZE));
  });

  it("refuses a repeated cursor and a timeline past the page bound, never shortening it silently", async () => {
    const history = recordedBody<FoundryHistory<unknown>>("secured.agentHistory");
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
