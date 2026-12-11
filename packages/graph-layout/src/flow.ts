/**
 * Flow layouts (LLD-foundry-configurator-and-console, 9.3, 11.5 and 12.5): positioned pictures of an agent phase's fixed loop, a phase
 * graph and a composition pattern, as pure data with stable positions. They know no service: callers pass generic nodes
 * and edges, and the renderer (`FlowPicture`) draws whatever they position. A shape or pattern this code does not know
 * is answered as such, never guessed.
 */

/**
 * What a node stands for; the renderer styles by it. Gates and the response node are drawing elements, not data. A `WORKER`
 * is an agent a supervisor task delegates to through an agent tool (LLD 12.5).
 */
export type FlowNodeKind = "STAGE" | "PHASE" | "TASK" | "WORKER" | "GATE" | "RESPONSE";

/**
 * What an edge stands for: forward flow, a bounded back edge, a dependency, the lead into the output gate, or a supervisor's
 * delegation to a worker (whose result returns through the same agent-tool call).
 */
export type FlowEdgeKind = "FORWARD" | "BACK" | "FLOW" | "CONDITIONAL" | "DEPENDENCY" | "TO_GATE" | "DELEGATION";

/** A node before layout: its id, the label drawn in it, and an optional line of visible detail. */
export type FlowNode = {
  readonly id: string;
  readonly label: string;
  readonly kind: FlowNodeKind;
  readonly detail?: string;
};

/** An edge before layout; `label` is drawn on it (a condition, or a back edge's limit). */
export type FlowEdge = {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: FlowEdgeKind;
  readonly label?: string;
};

/** A node with its box: top-left corner and size, in picture units. */
export type PositionedFlowNode = FlowNode & {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

/** A drawable picture: positioned nodes, the edges between them, and the picture's overall size. */
export type PositionedFlow = {
  readonly kind: "POSITIONED";
  readonly nodes: readonly PositionedFlowNode[];
  readonly edges: readonly FlowEdge[];
  readonly width: number;
  readonly height: number;
};

/** A loop shape version this code has no position table for; the caller shows the stages as a table instead. */
export type UnknownLoopShape = { readonly kind: "UNKNOWN_SHAPE"; readonly version: number; readonly reason: string };

/** A pattern this code does not draw yet; the caller shows its tasks as a table instead. */
export type UnsupportedPattern = { readonly kind: "UNSUPPORTED_PATTERN"; readonly pattern: string };

/** A graph that cannot be drawn as declared (a cycle, or an edge to a node that does not exist). */
export type InvalidGraph = { readonly kind: "INVALID_GRAPH"; readonly reason: string };

/** The answer of a loop layout. */
export type LoopLayoutResult = PositionedFlow | UnknownLoopShape;

/** The answer of a pattern or graph layout. */
export type GraphLayoutResult = PositionedFlow | UnsupportedPattern | InvalidGraph;

/** Box size and spacing shared by every flow layout, so pictures read alike. */
export const FLOW_NODE_WIDTH = 260;
export const FLOW_NODE_HEIGHT = 64;
const ROW_GAP = 84;
const COLUMN_GAP = 300;
/** Room left of a loop's main column for back edges, drawn as arcs on that side. */
const BACK_EDGE_MARGIN = 280;

/** One loop shape version's position table: the stage order of the main column, and stages placed beside it. */
type LoopShapeTable = {
  /** The main line, top to bottom; forward edges join each stage to the next. */
  readonly mainLine: readonly string[];
  /** Stages off the main line: stage id to the main-line stage it sits beside. */
  readonly beside: Readonly<Record<string, string>>;
};

/**
 * Strategy table, one entry per known loop shape version (Foundry LLD 7, "Loop shape version 1"). Version 1: the ten
 * stages in loop order, with `safe-failure` beside `budget`, because only `budget-stop` or a failure reaches it.
 */
const LOOP_SHAPES: Readonly<Record<number, LoopShapeTable>> = {
  1: {
    mainLine: ["input-policy", "build-context", "reason", "tool-policy", "tool-execution", "sanitise", "output-validation", "budget", "release"],
    beside: { "safe-failure": "budget" }
  }
};

/** The loop shape versions this code can draw. */
export const KNOWN_LOOP_SHAPE_VERSIONS: readonly number[] = Object.keys(LOOP_SHAPES).map(Number);

/**
 * Loop layout (Strategy per shape version): places a phase's stages by the version's fixed table and adds the forward
 * edges of the main line. Back edges come from the caller (the server's view) and are kept as given. A version without
 * a table, or stages that do not match the version's table exactly, answers {@link UnknownLoopShape}.
 *
 * @param shapeVersion the server's `loopShapeVersion`
 * @param loop         the stages (any order) and the back edges, already labelled
 */
export function loopLayout(shapeVersion: number, loop: { readonly stages: readonly FlowNode[]; readonly backEdges: readonly FlowEdge[] }): LoopLayoutResult {
  const table = LOOP_SHAPES[shapeVersion];
  if (!table) return { kind: "UNKNOWN_SHAPE", version: shapeVersion, reason: `no position table for loop shape version ${shapeVersion}` };
  const expected = [...table.mainLine, ...Object.keys(table.beside)].sort();
  const given = loop.stages.map(stage => stage.id).sort();
  if (expected.length !== given.length || expected.some((id, index) => id !== given[index])) {
    return { kind: "UNKNOWN_SHAPE", version: shapeVersion, reason: `the stages do not match loop shape version ${shapeVersion}` };
  }
  const byId = new Map(loop.stages.map(stage => [stage.id, stage]));
  const row = new Map(table.mainLine.map((id, index) => [id, index]));
  const nodes: PositionedFlowNode[] = table.mainLine.map((id, index) => box(byId.get(id)!, BACK_EDGE_MARGIN, index * (FLOW_NODE_HEIGHT + ROW_GAP)));
  for (const [id, anchor] of Object.entries(table.beside)) {
    nodes.push(box(byId.get(id)!, BACK_EDGE_MARGIN + COLUMN_GAP, row.get(anchor)! * (FLOW_NODE_HEIGHT + ROW_GAP)));
  }
  const forward: FlowEdge[] = table.mainLine.slice(1).map((id, index) => ({
    id: `forward:${table.mainLine[index]}->${id}`, from: table.mainLine[index]!, to: id, kind: "FORWARD"
  }));
  for (const edge of loop.backEdges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) {
      return { kind: "UNKNOWN_SHAPE", version: shapeVersion, reason: `back edge ${edge.id} joins stages outside loop shape version ${shapeVersion}` };
    }
  }
  return picture(nodes, [...forward, ...loop.backEdges]);
}

/**
 * Layered layout (longest-path layering): each node's row is one more than the deepest node with an edge into it, so
 * every edge points down; nodes keep their given order within a row, and rows are centred on the widest. A cycle or an
 * edge naming an unknown node answers {@link InvalidGraph}. Used for phase graphs and the `GRAPH` pattern.
 */
export function layeredLayout(nodes: readonly FlowNode[], edges: readonly FlowEdge[]): PositionedFlow | InvalidGraph {
  const order = new Map(nodes.map((node, index) => [node.id, index]));
  if (order.size !== nodes.length) return { kind: "INVALID_GRAPH", reason: "node ids are not unique" };
  const incoming = new Map(nodes.map(node => [node.id, [] as string[]]));
  for (const edge of edges) {
    if (!order.has(edge.from) || !order.has(edge.to)) return { kind: "INVALID_GRAPH", reason: `edge ${edge.id} names a node that does not exist` };
    if (edge.from === edge.to) return { kind: "INVALID_GRAPH", reason: `edge ${edge.id} is a cycle` };
    incoming.get(edge.to)!.push(edge.from);
  }
  // Kahn's algorithm in definition order: a node's layer is fixed once all its predecessors have theirs.
  const layer = new Map<string, number>();
  const remaining = new Map(nodes.map(node => [node.id, new Set(incoming.get(node.id))]));
  while (layer.size < nodes.length) {
    const ready = nodes.filter(node => !layer.has(node.id) && remaining.get(node.id)!.size === 0);
    if (ready.length === 0) return { kind: "INVALID_GRAPH", reason: "the graph has a cycle" };
    for (const node of ready) {
      layer.set(node.id, Math.max(-1, ...incoming.get(node.id)!.map(from => layer.get(from)!)) + 1);
      remaining.forEach(predecessors => predecessors.delete(node.id));
    }
  }
  const rows: FlowNode[][] = [];
  for (const node of nodes) (rows[layer.get(node.id)!] ??= []).push(node);
  const widest = Math.max(...rows.map(row => row.length));
  const positioned = rows.flatMap((row, rowIndex) => row.map((node, index) =>
    box(node, ((widest - row.length) * COLUMN_GAP) / 2 + index * COLUMN_GAP, rowIndex * (FLOW_NODE_HEIGHT + ROW_GAP))));
  return picture(positioned, edges);
}

/**
 * Pattern layout (Strategy per composition pattern). `GRAPH` is the layered layout of the tasks; `SINGLE` is its one
 * task; `ROUTER` (LLD 11.5) is its classifier on the first row and its branches on the second, once its shape is checked
 * ({@link routerShapeProblem}); `SUPERVISOR` (LLD 12.5) is {@link supervisorLayout}. All end at the output gate (kind
 * `GATE`) and the response node (kind `RESPONSE`): every task without an outgoing edge leads into the gate. The drawing's
 * own nodes and edges take ids the graph does not use ({@link freshId}), so every task id the server accepts is drawn;
 * callers find them by kind. `HANDOFF` answers {@link UnsupportedPattern} until the wave that draws it.
 *
 * @param pattern the view's `pattern`
 * @param graph   the tasks (kind `TASK`) and their edges, in definition order; for `SUPERVISOR` also its workers (kind
 *                `WORKER`) and the delegation edges into them
 */
export function patternLayout(pattern: string, graph: { readonly nodes: readonly FlowNode[]; readonly edges: readonly FlowEdge[] }): GraphLayoutResult {
  if (pattern === "SUPERVISOR") return supervisorLayout(graph);
  if (pattern !== "GRAPH" && pattern !== "SINGLE" && pattern !== "ROUTER") return { kind: "UNSUPPORTED_PATTERN", pattern };
  if (pattern === "SINGLE" && (graph.nodes.length !== 1 || graph.edges.length !== 0)) {
    return { kind: "INVALID_GRAPH", reason: "a SINGLE composition has exactly one task and no edges" };
  }
  if (pattern === "ROUTER") {
    const problem = routerShapeProblem(graph);
    if (problem !== null) return { kind: "INVALID_GRAPH", reason: problem };
  }
  const nodeIds = new Set(graph.nodes.map(node => node.id));
  const gateId = freshId("output-gate", nodeIds);
  const responseId = freshId("response", nodeIds);
  const edgeIds = new Set(graph.edges.map(edge => edge.id));
  const withOutgoing = new Set(graph.edges.map(edge => edge.from));
  const sinks = graph.nodes.filter(node => !withOutgoing.has(node.id));
  const ending: FlowEdge[] = [
    ...sinks.map(node => ({ id: freshId(`to-gate:${node.id}`, edgeIds), from: node.id, to: gateId, kind: "TO_GATE" as const })),
    { id: freshId("gate-to-response", edgeIds), from: gateId, to: responseId, kind: "FORWARD" }
  ];
  return layeredLayout([...graph.nodes, { id: gateId, label: "Output gate", kind: "GATE" },
    { id: responseId, label: "Response", kind: "RESPONSE" }], [...graph.edges, ...ending]);
}

/**
 * Shape check of a `ROUTER` (LLD 11.5): exactly one node without an incoming edge (the classifier), and every other node
 * with exactly one incoming edge, from the classifier. Answers why the graph is not a router, or null when it is; the
 * layered layout then puts the classifier on the first row and the branches, in definition order, on the second.
 */
export function routerShapeProblem(graph: { readonly nodes: readonly FlowNode[]; readonly edges: readonly FlowEdge[] }): string | null {
  const incoming = new Map(graph.nodes.map(node => [node.id, [] as string[]]));
  for (const edge of graph.edges) {
    const into = incoming.get(edge.to);
    if (!into || !incoming.has(edge.from)) return `edge ${edge.id} names a node that does not exist`;
    into.push(edge.from);
  }
  const roots = graph.nodes.filter(node => incoming.get(node.id)!.length === 0);
  if (roots.length !== 1) return `a router has exactly one classifier, the only task without an incoming edge; found ${roots.length}`;
  const classifier = roots[0]!.id;
  for (const node of graph.nodes) {
    if (node.id === classifier) continue;
    const from = incoming.get(node.id)!;
    if (from.length !== 1) return `branch ${node.id} has ${from.length} incoming edges; a router branch has exactly one`;
    if (from[0] !== classifier) return `branch ${node.id} is reached from ${from[0]}; a router branch is reached from the classifier ${classifier}`;
  }
  return null;
}

/**
 * Shape check of a `SUPERVISOR` (LLD 12.5): exactly one `TASK` node (the supervisor), any number of `WORKER` nodes, and only
 * `DELEGATION` edges, each from the supervisor into a worker, exactly one into each worker. Answers why the graph is not a
 * supervisor, or null when it is.
 */
export function supervisorShapeProblem(graph: { readonly nodes: readonly FlowNode[]; readonly edges: readonly FlowEdge[] }): string | null {
  if (new Set(graph.nodes.map(node => node.id)).size !== graph.nodes.length) return "node ids are not unique";
  const tasks = graph.nodes.filter(node => node.kind === "TASK");
  if (tasks.length !== 1) return `a supervisor composition has exactly one task; found ${tasks.length}`;
  const other = graph.nodes.find(node => node.kind !== "TASK" && node.kind !== "WORKER");
  if (other) return `node ${other.id} is neither the supervisor task nor a worker`;
  const supervisor = tasks[0]!.id;
  const kinds = new Map(graph.nodes.map(node => [node.id, node.kind]));
  const delegations = new Map<string, number>();
  for (const edge of graph.edges) {
    if (!kinds.has(edge.from) || !kinds.has(edge.to)) return `edge ${edge.id} names a node that does not exist`;
    if (edge.kind !== "DELEGATION") return `edge ${edge.id} is a ${edge.kind} edge; a supervisor composition has only delegations`;
    if (edge.from !== supervisor) return `edge ${edge.id} delegates from ${edge.from}; only the supervisor ${supervisor} delegates`;
    if (kinds.get(edge.to) !== "WORKER") return `edge ${edge.id} delegates to ${edge.to}, which is not a worker`;
    delegations.set(edge.to, (delegations.get(edge.to) ?? 0) + 1);
  }
  for (const worker of graph.nodes.filter(node => node.kind === "WORKER")) {
    const count = delegations.get(worker.id) ?? 0;
    if (count !== 1) return `worker ${worker.id} has ${count} delegations into it; a worker has exactly one, from the supervisor`;
  }
  return null;
}

/**
 * Supervisor layout (LLD 12.5), once {@link supervisorShapeProblem} accepts the graph: the supervisor on the first row in
 * the first column; its workers on the second row from the second column, in the given order; the output gate in the first
 * column on the row after the workers (the second row without workers), and the response node below it. The supervisor
 * leads into the gate; no edge leaves a worker, whose result returns through its delegation.
 */
function supervisorLayout(graph: { readonly nodes: readonly FlowNode[]; readonly edges: readonly FlowEdge[] }): PositionedFlow | InvalidGraph {
  const problem = supervisorShapeProblem(graph);
  if (problem !== null) return { kind: "INVALID_GRAPH", reason: problem };
  const supervisor = graph.nodes.find(node => node.kind === "TASK")!;
  const workers = graph.nodes.filter(node => node.kind === "WORKER");
  const nodeIds = new Set(graph.nodes.map(node => node.id));
  const edgeIds = new Set(graph.edges.map(edge => edge.id));
  const gateId = freshId("output-gate", nodeIds);
  const responseId = freshId("response", nodeIds);
  const rowHeight = FLOW_NODE_HEIGHT + ROW_GAP;
  const gateRow = workers.length > 0 ? 2 : 1;
  const nodes: PositionedFlowNode[] = [
    box(supervisor, 0, 0),
    ...workers.map((worker, index) => box(worker, (index + 1) * COLUMN_GAP, rowHeight)),
    box({ id: gateId, label: "Output gate", kind: "GATE" }, 0, gateRow * rowHeight),
    box({ id: responseId, label: "Response", kind: "RESPONSE" }, 0, (gateRow + 1) * rowHeight)
  ];
  const ending: FlowEdge[] = [
    { id: freshId(`to-gate:${supervisor.id}`, edgeIds), from: supervisor.id, to: gateId, kind: "TO_GATE" },
    { id: freshId("gate-to-response", edgeIds), from: gateId, to: responseId, kind: "FORWARD" }
  ];
  return picture(nodes, [...graph.edges, ...ending]);
}

/**
 * Id helper for drawing elements: the preferred id when nothing in `taken` uses it, else the first free `<preferred>#<n>`
 * from 2. The chosen id is added to `taken`, so several elements drawn into one picture never share an id either.
 */
function freshId(preferred: string, taken: Set<string>): string {
  let id = preferred;
  for (let n = 2; taken.has(id); n++) id = `${preferred}#${n}`;
  taken.add(id);
  return id;
}

/** Positions one node's box at (x, y) with the shared size. */
function box(node: FlowNode, x: number, y: number): PositionedFlowNode {
  return { ...node, x, y, width: FLOW_NODE_WIDTH, height: FLOW_NODE_HEIGHT };
}

/** Builder: the picture with its size, the extent of its boxes plus a margin on the right and bottom. */
function picture(nodes: readonly PositionedFlowNode[], edges: readonly FlowEdge[]): PositionedFlow {
  const width = Math.max(...nodes.map(node => node.x + node.width)) + 40;
  const height = Math.max(...nodes.map(node => node.y + node.height)) + 40;
  return { kind: "POSITIONED", nodes, edges, width, height };
}
