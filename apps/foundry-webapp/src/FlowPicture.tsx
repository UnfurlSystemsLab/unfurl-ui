import type { KeyboardEvent } from "react";
import type { FlowEdge, PositionedFlow, PositionedFlowNode } from "@unfurl/graph-layout";
import { wrapText, type OverlayMark } from "./views.js";

/** What {@link FlowPicture} draws besides the positioned picture. */
export type FlowPictureProps = {
  /** The positioned picture from `graph-layout`. */
  readonly picture: PositionedFlow;
  /** The picture's accessible name. */
  readonly title: string;
  /** Unavailable nodes with their reason, drawn greyed with the reason as visible text. */
  readonly unavailable?: ReadonlyMap<string, string>;
  /** Nodes the definition does not configure, drawn quieter. */
  readonly unconfigured?: ReadonlySet<string>;
  /** A run overlay: each node's status and note. */
  readonly overlay?: ReadonlyMap<string, OverlayMark>;
  /** The selected node, outlined. */
  readonly selected?: string;
  /** Makes the nodes of these kinds selectable, e.g. phases that open their loop. */
  readonly onSelect?: (nodeId: string) => void;
  /** Which node kinds `onSelect` applies to. */
  readonly selectableKinds?: readonly PositionedFlowNode["kind"][];
};

const TEXT_CHARS = 40;

/**
 * Renderer (LLD-foundry-configurator-and-console 4 and 9.4): one SVG picture of positioned nodes and edges, used by the
 * Configurator for settings and by the Console with a run overlay. It draws exactly what it is given. An unavailable node
 * shows its reason as visible text, never only in a tooltip.
 */
export function FlowPicture({ picture, title, unavailable, unconfigured, overlay, selected, onSelect, selectableKinds = [] }: FlowPictureProps) {
  const byId = new Map(picture.nodes.map(node => [node.id, node]));
  const backEdges = picture.edges.filter(edge => edge.kind === "BACK" && isUpward(edge, byId));
  return (
    <svg className="foundry-flow" role="img" aria-label={title} viewBox={`0 0 ${picture.width} ${picture.height}`}
      width={picture.width} height={picture.height}>
      <title>{title}</title>
      <defs>
        <marker id="foundry-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" className="foundry-arrow-head" />
        </marker>
      </defs>
      {picture.edges.map(edge => <EdgeShape key={edge.id} edge={edge} byId={byId} backIndex={backEdges.indexOf(edge)} />)}
      {picture.nodes.map(node => (
        <NodeShape key={node.id} node={node} reason={unavailable?.get(node.id)} quiet={unconfigured?.has(node.id) ?? false}
          mark={overlay?.get(node.id)} selected={selected === node.id}
          onSelect={onSelect && selectableKinds.includes(node.kind) ? () => onSelect(node.id) : undefined} />
      ))}
    </svg>
  );
}

/** True for a back edge that returns to an earlier row (drawn as an arc on the left); same-row edges are drawn straight. */
function isUpward(edge: FlowEdge, byId: ReadonlyMap<string, PositionedFlowNode>): boolean {
  const from = byId.get(edge.from), to = byId.get(edge.to);
  return from !== undefined && to !== undefined && from.y > to.y;
}

/** One node: its box, label, status word, and either its unavailable reason or its detail and run note. */
function NodeShape({ node, reason, quiet, mark, selected, onSelect }: {
  readonly node: PositionedFlowNode; readonly reason: string | undefined; readonly quiet: boolean;
  readonly mark: OverlayMark | undefined; readonly selected: boolean; readonly onSelect: (() => void) | undefined;
}) {
  const classes = ["foundry-node", `foundry-node-${node.kind.toLowerCase()}`, reason !== undefined ? "foundry-node-unavailable" : "",
    quiet ? "foundry-node-unconfigured" : "", mark ? `foundry-status-${mark.status}` : "", selected ? "foundry-node-selected" : ""]
    .filter(Boolean).join(" ");
  const lines = reason !== undefined ? wrapText(`Unavailable: ${reason}`, TEXT_CHARS, 2)
    : [...wrapText(node.detail ?? "", TEXT_CHARS, mark?.note ? 1 : 2), ...(mark?.note ? wrapText(mark.note, TEXT_CHARS, 1) : [])];
  const name = [node.label, mark ? mark.status : "", reason !== undefined ? `unavailable: ${reason}` : ""].filter(Boolean).join(", ");
  const interactive = onSelect ? {
    role: "button", tabIndex: 0, "aria-label": name, onClick: onSelect,
    onKeyDown: (event: KeyboardEvent) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(); } }
  } : { "aria-label": name };
  return (
    <g className={classes} transform={`translate(${node.x} ${node.y})`} {...interactive}>
      <rect width={node.width} height={node.height} rx={8} />
      <text className="foundry-node-label" x={10} y={20}>{node.label}</text>
      {mark && <text className="foundry-node-status" x={node.width - 10} y={20} textAnchor="end">{mark.status}</text>}
      {lines.map((line, index) => (
        <text key={index} className={reason !== undefined ? "foundry-node-reason" : "foundry-node-detail"} x={10} y={38 + index * 15}>{line}</text>
      ))}
    </g>
  );
}

/** One edge: a straight connector between rows or across a row, or an arc on the left for a back edge. */
function EdgeShape({ edge, byId, backIndex }: {
  readonly edge: FlowEdge; readonly byId: ReadonlyMap<string, PositionedFlowNode>; readonly backIndex: number;
}) {
  const from = byId.get(edge.from), to = byId.get(edge.to);
  if (!from || !to) return null;
  const className = `foundry-edge foundry-edge-${edge.kind.toLowerCase()}`;
  if (backIndex >= 0) {
    // Back edge: from the left of the later stage, around the left margin, into the left of the earlier one. Arcs are
    // staggered so several back edges stay apart, and the limit is written beside the arc.
    const sx = from.x, sy = from.y + from.height / 2, ex = to.x, ey = to.y + to.height / 2;
    const cx = Math.max(12, Math.min(sx, ex) - 40 - backIndex * 36);
    const labelLines = edge.label ? wrapText(edge.label, 34, 3) : [];
    return (
      <g className={className}>
        <path d={`M ${sx} ${sy} C ${cx} ${sy}, ${cx} ${ey}, ${ex} ${ey}`} markerEnd="url(#foundry-arrow)" fill="none" />
        {labelLines.map((line, index) => (
          <text key={index} className="foundry-edge-label" x={cx - 6} y={(sy + ey) / 2 + index * 14 - 8} textAnchor="end">{line}</text>
        ))}
      </g>
    );
  }
  const sameRow = Math.abs(from.y - to.y) < 1;
  const [sx, sy, ex, ey] = sameRow
    ? (from.x < to.x ? [from.x + from.width, from.y + from.height / 2, to.x, to.y + to.height / 2]
      : [from.x, from.y + from.height / 2, to.x + to.width, to.y + to.height / 2])
    : [from.x + from.width / 2, from.y + from.height, to.x + to.width / 2, to.y];
  const label = edge.label ? wrapText(edge.label, TEXT_CHARS, 1)[0] : undefined;
  return (
    <g className={className}>
      <line x1={sx} y1={sy} x2={ex} y2={ey} markerEnd="url(#foundry-arrow)" />
      {label && <text className="foundry-edge-label" x={(sx + ex) / 2 + 6} y={(sy + ey) / 2 - 4}>{label}<title>{edge.label}</title></text>}
    </g>
  );
}
