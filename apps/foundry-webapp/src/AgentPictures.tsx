import type { FoundryAgentView, FoundryLoopView } from "@unfurl/foundry-client";
import { layeredLayout, loopLayout } from "@unfurl/graph-layout";
import { FlowPicture } from "./FlowPicture.js";
import { StageTable } from "./parts.js";
import { stageMarks, type PhaseActivity } from "./events.js";
import { loopFlow, phaseGraphFlow, unavailableStages, unconfiguredStages, type OverlayMark } from "./views.js";

/**
 * One phase's loop (LLD 4, 9.4 and 13.5): the picture for a loop shape this UI knows, otherwise the HLD's sentence. The stage
 * table is always shown, so every setting and every unavailable reason is readable as text. A run drawn from checkpoints
 * says its active stage is not known; a run with stored events (`activity`) marks its active tool step on the stages and
 * shows the phase's tool calls (calls, never rounds: a round can hold several calls).
 */
export function LoopPanel({ phaseId, loop, phaseMark, activity }: {
  readonly phaseId: string; readonly loop: FoundryLoopView; readonly phaseMark?: OverlayMark;
  readonly activity?: PhaseActivity | null;
}) {
  const picture = loopLayout(loop.loopShapeVersion, loopFlow(loop));
  const marks = activity === undefined ? undefined : stageMarks(activity ?? undefined);
  const step = activity?.activeTool;
  return (
    <section className="foundry-panel" aria-label={`Loop of phase ${phaseId}`}>
      <h2>Loop of phase {phaseId}</h2>
      {phaseMark && (
        <p className={`foundry-phase-status foundry-status-${phaseMark.status}`}>
          Phase {phaseMark.status}{phaseMark.note ? `: ${phaseMark.note}` : ""}.
          {activity === undefined ? " The active stage is not known from checkpoints." : ""}
        </p>
      )}
      {activity !== undefined && (
        <p className="foundry-meta">
          {step ? (step.status === "CALLED" ? `Tool step: running ${step.toolName}. ` : `Tool step: waiting for approval of ${step.toolName}. `)
            : "No tool step is open. "}
          Tool calls: {activity?.toolCalls ?? 0}, failed: {activity?.toolFailures ?? 0}. Other stages are not recorded as events.
        </p>
      )}
      {picture.kind === "POSITIONED"
        ? <FlowPicture picture={picture} title={`Loop of phase ${phaseId}`} unavailable={unavailableStages(loop)} unconfigured={unconfiguredStages(loop)}
            {...(marks && marks.size > 0 ? { overlay: marks } : {})} />
        : <p className="foundry-error" role="alert">This Foundry uses a loop shape this UI does not know (version {picture.version}).</p>}
      <StageTable stages={loop.stages} />
    </section>
  );
}

/** The agent's phase graph; each phase opens its loop. */
export function PhaseGraphPanel({ view, selected, onSelect, overlay }: {
  readonly view: FoundryAgentView; readonly selected?: string; readonly onSelect: (phaseId: string) => void;
  readonly overlay?: ReadonlyMap<string, OverlayMark>;
}) {
  const graph = phaseGraphFlow(view);
  const picture = layeredLayout(graph.nodes, graph.edges);
  return (
    <section className="foundry-panel" aria-label="Phase graph">
      <h2>Phases</h2>
      {picture.kind === "POSITIONED"
        ? <FlowPicture picture={picture} title={`Phases of ${view.agentRef}`} selectableKinds={["PHASE"]} onSelect={onSelect}
            {...(selected ? { selected } : {})} {...(overlay ? { overlay } : {})} />
        : <p className="foundry-error" role="alert">The phase graph cannot be drawn: {picture.reason}.</p>}
      <ul className="foundry-list">
        {view.phases.map(phase => (
          <li key={phase.id}>
            <button type="button" className={phase.id === selected ? "foundry-link foundry-link-active" : "foundry-link"} onClick={() => onSelect(phase.id)}>
              {phase.id}
            </button>
            {phase.dependencies.length > 0 && <> after {phase.dependencies.join(", ")}</>}
            {phase.edges.map(edge => <span key={edge.to}>; to {edge.to}{edge.when ? ` when ${edge.when}` : ""}</span>)}
          </li>
        ))}
      </ul>
    </section>
  );
}
