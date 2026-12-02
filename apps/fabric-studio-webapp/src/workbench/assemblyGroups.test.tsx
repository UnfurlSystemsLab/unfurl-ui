import { it } from "node:test";
import assert from "node:assert/strict";
import { renderToString } from "react-dom/server";
import { twoDLayout, TwoDRenderer, NODE_BOX_WIDTH, NODE_BOX_HEIGHT } from "./renderers.js";
import type { ModelNode, ViewModel } from "./projectors.js";

/** Fixture Factory: interleaved siblings and a nested assembly exercise containment rather than list ordering. */
function model(): ViewModel {
  const node = (id: string, parentId?: string): ModelNode => ({ id, label: id, kind: "COMPONENT", facts: [], ...(parentId ? { parentId } : {}) });
  return { view: "FLOW", nodes: [node("A"), node("B"), node("a1", "A"), node("b1", "B"), node("nested", "A"), node("leaf", "nested")],
    edges: [{ id: "CONTAINS:A->a1", from: "A", to: "a1", kind: "CONTAINS" }], notes: [] };
}

it("groups descendants under named boundaries without overlapping sibling cards", () => {
  const data = model(); const layout = twoDLayout(data);
  assert.equal(layout.boxes.size, data.nodes.length);
  assert.equal(layout.groups.length, 3);
  for (const [id, box] of layout.boxes) {
    for (const [otherId, other] of layout.boxes) {
      if (id === otherId) continue;
      assert.ok(box.left + NODE_BOX_WIDTH <= other.left || other.left + NODE_BOX_WIDTH <= box.left
        || box.top + NODE_BOX_HEIGHT <= other.top || other.top + NODE_BOX_HEIGHT <= box.top, `${id} overlaps ${otherId}`);
    }
  }
  for (const group of layout.groups) {
    for (const child of data.nodes.filter(node => node.parentId === group.parentId)) {
      const box = layout.boxes.get(child.id)!;
      assert.ok(box.left > group.left && box.top >= group.top + 36);
      assert.ok(box.left + NODE_BOX_WIDTH < group.left + group.width);
      assert.ok(box.top + NODE_BOX_HEIGHT < group.top + group.height);
    }
  }
  const line = layout.edges.get(data.edges[0]!.id)!;
  assert.equal(line.x2, layout.boxes.get("a1")!.left + NODE_BOX_WIDTH / 2);
  const html = renderToString(<TwoDRenderer model={data} badges={new Map()} onSelect={() => {}} />);
  assert.equal((html.match(/class="workbench-assembly-group"/g) ?? []).length, 3);
  assert.match(html, />nested<\/span>/);
});

it("keeps flat models ungrouped and cycles finite with every node present", () => {
  const data = model();
  assert.equal(twoDLayout({ ...data, nodes: data.nodes.map(({ parentId: _parent, ...node }) => node), edges: [] }).groups.length, 0);
  const cycle = { ...data, nodes: data.nodes.map(node => node.id === "A" ? { ...node, parentId: "a1" } : node) };
  assert.equal(twoDLayout(cycle).boxes.size, data.nodes.length);
});
