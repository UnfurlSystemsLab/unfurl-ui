import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  FLOW_NODE_HEIGHT,
  layeredLayout,
  loopLayout,
  patternLayout,
  type FlowEdge,
  type FlowNode,
  type PositionedFlow
} from "./index.js";

/** The ten stages of loop shape version 1, as a server lists them. */
const STAGES_V1 = ["input-policy", "build-context", "reason", "tool-policy", "tool-execution", "sanitise", "output-validation",
  "budget", "release", "safe-failure"];

/** Fixture: stage nodes in the given order. */
function stages(ids: readonly string[]): FlowNode[] {
  return ids.map(id => ({ id, label: id, kind: "STAGE" }));
}

/** Fixture: a task node. */
function task(id: string): FlowNode {
  return { id, label: id, kind: "TASK" };
}

/** Fixture: a supervisor's worker node. */
function worker(id: string): FlowNode {
  return { id, label: id, kind: "WORKER" };
}

/** Fixture: a supervisor's delegation edge to a worker. */
function delegation(from: string, to: string): FlowEdge {
  return { id: `${from}->${to}`, from, to, kind: "DELEGATION", label: "agent tool" };
}

/** Fixture: a flow edge. */
function flow(from: string, to: string): FlowEdge {
  return { id: `${from}->${to}`, from, to, kind: "FLOW" };
}

/** Asserts the result is a positioned picture and returns it. */
function positioned(result: { readonly kind: string }): PositionedFlow {
  assert.equal(result.kind, "POSITIONED", JSON.stringify(result));
  return result as PositionedFlow;
}

/** Lookup helper: a node's box by id. */
function at(picture: PositionedFlow, id: string) {
  const node = picture.nodes.find(candidate => candidate.id === id);
  assert.ok(node, `node ${id}`);
  return node;
}

/** Lookup helper: the one drawing element of a kind (the output gate or the response), found by kind as callers do. */
function ofKind(picture: PositionedFlow, kind: "GATE" | "RESPONSE") {
  const nodes = picture.nodes.filter(candidate => candidate.kind === kind);
  assert.equal(nodes.length, 1, `one ${kind} node`);
  return nodes[0]!;
}

describe("loopLayout", () => {
  it("places shape version 1 by its fixed table, whatever order the stages arrive in", () => {
    const backEdges: FlowEdge[] = [{ id: "tool-round", from: "tool-execution", to: "reason", kind: "BACK", label: "maxToolIterations 3" }];
    const ordered = positioned(loopLayout(1, { stages: stages(STAGES_V1), backEdges }));
    const shuffled = positioned(loopLayout(1, { stages: stages([...STAGES_V1].reverse()), backEdges }));

    assert.deepEqual(shuffled, ordered);
    const mainLine = STAGES_V1.slice(0, 9).map(id => at(ordered, id));
    mainLine.forEach((node, index) => {
      assert.equal(node.x, mainLine[0]!.x);
      assert.equal(node.y, index * (FLOW_NODE_HEIGHT + 84));
    });
    assert.equal(at(ordered, "safe-failure").y, at(ordered, "budget").y);
    assert.ok(at(ordered, "safe-failure").x > at(ordered, "budget").x);
    assert.equal(ordered.edges.filter(edge => edge.kind === "FORWARD").length, 8);
    assert.deepEqual(ordered.edges.find(edge => edge.kind === "BACK"), backEdges[0]);
  });

  it("refuses a version it has no table for, and stages that do not match the version", () => {
    assert.deepEqual(loopLayout(2, { stages: stages(STAGES_V1), backEdges: [] }),
      { kind: "UNKNOWN_SHAPE", version: 2, reason: "no position table for loop shape version 2" });
    assert.equal(loopLayout(1, { stages: stages(STAGES_V1.slice(1)), backEdges: [] }).kind, "UNKNOWN_SHAPE");
    assert.equal(loopLayout(1, { stages: stages(STAGES_V1),
      backEdges: [{ id: "x", from: "nowhere", to: "reason", kind: "BACK" }] }).kind, "UNKNOWN_SHAPE");
  });
});

describe("layeredLayout", () => {
  it("puts each node one row below its deepest predecessor, centred, in definition order", () => {
    const picture = positioned(layeredLayout([task("a"), task("b"), task("c"), task("d")],
      [flow("a", "c"), flow("b", "c"), flow("a", "d"), flow("c", "d")]));

    assert.equal(at(picture, "a").y, 0);
    assert.equal(at(picture, "b").y, 0);
    assert.ok(at(picture, "a").x < at(picture, "b").x);
    assert.equal(at(picture, "c").y, FLOW_NODE_HEIGHT + 84);
    assert.equal(at(picture, "d").y, 2 * (FLOW_NODE_HEIGHT + 84));
    assert.equal(at(picture, "c").x, (at(picture, "a").x + at(picture, "b").x) / 2);
  });

  it("refuses a cycle, a self edge, an unknown node and duplicate ids", () => {
    assert.deepEqual(layeredLayout([task("a"), task("b")], [flow("a", "b"), flow("b", "a")]), { kind: "INVALID_GRAPH", reason: "the graph has a cycle" });
    assert.equal(layeredLayout([task("a")], [flow("a", "a")]).kind, "INVALID_GRAPH");
    assert.equal(layeredLayout([task("a")], [flow("a", "z")]).kind, "INVALID_GRAPH");
    assert.equal(layeredLayout([task("a"), task("a")], []).kind, "INVALID_GRAPH");
  });
});

describe("patternLayout", () => {
  it("draws GRAPH as layers ending at the output gate and the response", () => {
    const picture = positioned(patternLayout("GRAPH", { nodes: [task("draft"), task("check"), task("notes")], edges: [flow("draft", "check")] }));

    assert.deepEqual(picture.edges.filter(edge => edge.kind === "TO_GATE").map(edge => edge.from), ["check", "notes"]);
    assert.ok(ofKind(picture, "GATE").y > at(picture, "check").y);
    assert.ok(ofKind(picture, "RESPONSE").y > ofKind(picture, "GATE").y);
    assert.equal(ofKind(picture, "GATE").id, "output-gate");
  });

  it("draws SINGLE as its one task, and refuses anything else as SINGLE", () => {
    const picture = positioned(patternLayout("SINGLE", { nodes: [task("only")], edges: [] }));
    assert.deepEqual(picture.nodes.map(node => node.id), ["only", "output-gate", "response"]);
    assert.equal(patternLayout("SINGLE", { nodes: [task("a"), task("b")], edges: [] }).kind, "INVALID_GRAPH");
  });

  /** Regression: the drawing's ids once refused valid task ids; a server's ids are drawn whatever they are. */
  it("draws tasks named like the drawing's own elements, which then take ids nothing else uses", () => {
    const single = positioned(patternLayout("SINGLE", { nodes: [task("response")], edges: [] }));
    assert.equal(at(single, "response").kind, "TASK");
    assert.equal(ofKind(single, "RESPONSE").id, "response#2");
    assert.deepEqual(single.edges.map(edge => [edge.from, edge.to]), [["response", "output-gate"], ["output-gate", "response#2"]]);

    const graph = positioned(patternLayout("GRAPH", {
      nodes: [task("output-gate"), task("output-gate#2"), task("response")],
      edges: [{ id: "to-gate:response", from: "output-gate", to: "output-gate#2", kind: "FLOW" }, flow("output-gate#2", "response")]
    }));
    const ids = graph.nodes.map(node => node.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(new Set(graph.edges.map(edge => edge.id)).size, graph.edges.length);
    assert.equal(ofKind(graph, "GATE").id, "output-gate#3");
    assert.equal(ofKind(graph, "RESPONSE").id, "response#2");
    assert.deepEqual(graph.edges.filter(edge => edge.kind === "TO_GATE").map(edge => [edge.id, edge.from, edge.to]),
      [["to-gate:response#2", "response", "output-gate#3"]]);
    assert.ok(ofKind(graph, "RESPONSE").y > at(graph, "response").y);
  });

  it("draws ROUTER as the classifier above its branches, in definition order, ending at the gate (LLD 11.5)", () => {
    const picture = positioned(patternLayout("ROUTER", {
      nodes: [task("classify"), task("billing"), task("technical"), task("general")],
      edges: [flow("classify", "billing"), flow("classify", "technical"), flow("classify", "general")]
    }));

    const row = FLOW_NODE_HEIGHT + 84;
    assert.equal(at(picture, "classify").y, 0);
    for (const branch of ["billing", "technical", "general"]) assert.equal(at(picture, branch).y, row);
    assert.ok(at(picture, "billing").x < at(picture, "technical").x && at(picture, "technical").x < at(picture, "general").x);
    assert.equal(at(picture, "classify").x, at(picture, "technical").x);
    assert.deepEqual(picture.edges.filter(edge => edge.kind === "TO_GATE").map(edge => edge.from), ["billing", "technical", "general"]);
    assert.equal(ofKind(picture, "GATE").y, 2 * row);
  });

  it("refuses a ROUTER whose shape is not a router, saying why, and never guesses a drawing", () => {
    assert.deepEqual(patternLayout("ROUTER", { nodes: [task("a"), task("b")], edges: [] }),
      { kind: "INVALID_GRAPH", reason: "a router has exactly one classifier, the only task without an incoming edge; found 2" });
    assert.deepEqual(patternLayout("ROUTER", { nodes: [task("c"), task("a"), task("b")], edges: [flow("c", "a"), flow("c", "b"), flow("a", "b")] }),
      { kind: "INVALID_GRAPH", reason: "branch b has 2 incoming edges; a router branch has exactly one" });
    assert.deepEqual(patternLayout("ROUTER", { nodes: [task("c"), task("a"), task("b")], edges: [flow("c", "a"), flow("a", "b")] }),
      { kind: "INVALID_GRAPH", reason: "branch b is reached from a; a router branch is reached from the classifier c" });
    assert.equal(patternLayout("ROUTER", { nodes: [task("c")], edges: [flow("c", "z")] }).kind, "INVALID_GRAPH");
  });

  it("answers the patterns it does not draw yet", () => {
    assert.deepEqual(patternLayout("HANDOFF", { nodes: [task("a")], edges: [] }), { kind: "UNSUPPORTED_PATTERN", pattern: "HANDOFF" });
  });
});

describe("patternLayout SUPERVISOR", () => {
  it("draws the supervisor on top, its workers below in order, then the gate and the response under the supervisor", () => {
    const picture = positioned(patternLayout("SUPERVISOR", { nodes: [task("lead"), worker("w:writer"), worker("w:checker")],
      edges: [delegation("lead", "w:writer"), delegation("lead", "w:checker")] }));
    const lead = at(picture, "lead"), writer = at(picture, "w:writer"), checker = at(picture, "w:checker");
    const gate = ofKind(picture, "GATE"), response = ofKind(picture, "RESPONSE");
    assert.equal(lead.y, 0);
    assert.equal(writer.y, checker.y);
    assert.ok(writer.y > lead.y, "workers are below the supervisor");
    assert.ok(writer.x > lead.x && checker.x > writer.x, "workers keep their order, right of the supervisor's column");
    assert.equal(gate.x, lead.x);
    assert.ok(gate.y > writer.y, "the gate is after the workers' row");
    assert.ok(response.y > gate.y && response.x === gate.x);
    assert.deepEqual(picture.edges.filter(edge => edge.kind === "TO_GATE").map(edge => [edge.from, edge.to]), [["lead", gate.id]]);
    assert.deepEqual(picture.edges.filter(edge => edge.kind === "DELEGATION").map(edge => edge.to), ["w:writer", "w:checker"]);
    assert.equal(picture.edges.filter(edge => edge.from === "w:writer" || edge.from === "w:checker").length, 0, "no edge leaves a worker");
  });

  it("draws a supervisor without workers, the gate on the row below it", () => {
    const picture = positioned(patternLayout("SUPERVISOR", { nodes: [task("lead")], edges: [] }));
    assert.equal(ofKind(picture, "GATE").y, at(picture, "lead").y + FLOW_NODE_HEIGHT + 84);
  });

  it("keeps a task named like a drawing element and takes fresh ids for the gate and response", () => {
    const picture = positioned(patternLayout("SUPERVISOR", { nodes: [task("output-gate"), worker("response")],
      edges: [delegation("output-gate", "response")] }));
    assert.notEqual(ofKind(picture, "GATE").id, "output-gate");
    assert.notEqual(ofKind(picture, "RESPONSE").id, "response");
    assert.equal(at(picture, "output-gate").kind, "TASK");
  });

  it("refuses a graph that is not a supervisor, saying why", () => {
    assert.deepEqual(patternLayout("SUPERVISOR", { nodes: [task("a"), task("b")], edges: [] }),
      { kind: "INVALID_GRAPH", reason: "a supervisor composition has exactly one task; found 2" });
    assert.deepEqual(patternLayout("SUPERVISOR", { nodes: [task("a"), worker("w")], edges: [flow("a", "w")] }),
      { kind: "INVALID_GRAPH", reason: "edge a->w is a FLOW edge; a supervisor composition has only delegations" });
    assert.deepEqual(patternLayout("SUPERVISOR", { nodes: [task("a"), worker("w")], edges: [] }),
      { kind: "INVALID_GRAPH", reason: "worker w has 0 delegations into it; a worker has exactly one, from the supervisor" });
    assert.deepEqual(patternLayout("SUPERVISOR", { nodes: [task("a"), worker("w"), worker("v")],
      edges: [delegation("a", "w"), delegation("w", "v")] }),
      { kind: "INVALID_GRAPH", reason: "edge w->v delegates from w; only the supervisor a delegates" });
    assert.equal(patternLayout("SUPERVISOR", { nodes: [task("a")], edges: [delegation("a", "ghost")] }).kind, "INVALID_GRAPH");
  });
});
