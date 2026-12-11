import { Link, useParams } from "react-router-dom";
import { servesCompositionAuthoring, type FoundryCompositionView } from "@unfurl/foundry-client";
import { isOfferedPattern, offeredPatterns } from "../compositionDraft.js";
import { patternLayout } from "@unfurl/graph-layout";
import { FlowPicture } from "../FlowPicture.js";
import { useFoundrySession } from "../FoundryContext.js";
import { useLoad } from "../hooks.js";
import { FailureNotice } from "../parts.js";
import { CONFIGURATOR_PATH, agentPath, editCompositionPath, runPath } from "../paths.js";
import { COMPOSITION_READ_ONLY_REASON, patternNotOfferedReason } from "./CompositionEditorScreen.js";
import { compositionFlow, type OverlayMark } from "../views.js";

/**
 * A composition version's canvas in the Configurator (LLD 3, 9.1 and 11.1), with "Edit as a new version" (a created
 * composition) or "Save as new" (a deployment composition) where composition authoring is served, and the reason where not.
 */
export function CompositionScreen() {
  const { ref = "" } = useParams();
  const { client, tenantId } = useFoundrySession();
  const view = useLoad(`composition-view:${tenantId}:${ref}`, () => client.compositionView(ref));
  const profile = useLoad(`profile:${tenantId}`, () => client.profile());
  return (
    <div className="foundry-page">
      <header className="foundry-header">
        <p><Link to={CONFIGURATOR_PATH}>Configurator</Link></p>
        <h1>Composition {ref}</h1>
      </header>
      {view.state === "loading" && <p>Loading the composition's view…</p>}
      {view.state === "failed" && <FailureNotice error={view.error} action={`The view of ${ref} could not be read`} />}
      {view.state === "loaded" && <>
        <p className="foundry-meta">Source: {view.value.source}. Pattern: {view.value.pattern}. Digest: <code>{view.value.digest}</code></p>
        {profile.state === "loaded" && (!servesCompositionAuthoring(profile.value)
          ? <p className="foundry-note" role="note">{COMPOSITION_READ_ONLY_REASON}</p>
          : !isOfferedPattern(view.value.pattern, offeredPatterns(profile.value))
            ? <p className="foundry-note" role="note">{patternNotOfferedReason(view.value.pattern, offeredPatterns(profile.value))}</p>
            : <p className="foundry-actions"><Link to={editCompositionPath(ref)}>{view.value.source === "deployment" ? "Save as new" : "Edit as a new version"}</Link></p>)}
        <CompositionCanvas view={view.value} />
      </>}
    </div>
  );
}

/**
 * The canvas of a composition (LLD 4, 9.4 and 12.6), optionally with a run overlay and, in a run, each task's agent run (the
 * history's `childRunId`, null for a task not started). A pattern this UI does not draw yet, or a graph that cannot be drawn,
 * is said so above the task table; the table is always shown, and a `SUPERVISOR`'s workers are listed under it.
 */
export function CompositionCanvas({ view, overlay, taskRuns }: {
  readonly view: FoundryCompositionView; readonly overlay?: ReadonlyMap<string, OverlayMark>;
  readonly taskRuns?: ReadonlyMap<string, string | null>;
}) {
  const picture = patternLayout(view.pattern, compositionFlow(view));
  return (
    <section className="foundry-panel" aria-label="Canvas">
      <h2>Canvas</h2>
      {picture.kind === "POSITIONED" && <FlowPicture picture={picture} title={`Canvas of ${view.ref}`} {...(overlay ? { overlay } : {})} />}
      {picture.kind === "UNSUPPORTED_PATTERN" && <p className="foundry-error" role="alert">This UI does not draw the {picture.pattern} pattern yet; its tasks are listed below.</p>}
      {picture.kind === "INVALID_GRAPH" && <p className="foundry-error" role="alert">The canvas cannot be drawn: {picture.reason}.</p>}
      <table className="foundry-table">
        <caption>Tasks</caption>
        <thead><tr><th scope="col">Task</th><th scope="col">Agent</th>{overlay && <th scope="col">Status</th>}{taskRuns && <th scope="col">Agent run</th>}</tr></thead>
        <tbody>
          {view.tasks.map(task => {
            const childRunId = taskRuns?.get(task.id) ?? null;
            return (
              <tr key={task.id}>
                <th scope="row">{task.id}</th>
                <td><Link to={agentPath(task.agentRef)}>{task.agentRef}</Link></td>
                {overlay && <td>{overlay.get(task.id)?.status ?? "pending"}{overlay.get(task.id)?.note ? ` (${overlay.get(task.id)!.note})` : ""}</td>}
                {taskRuns && <td>{childRunId !== null ? <Link to={runPath("agent", childRunId)}>{childRunId}</Link> : "not started"}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {view.pattern === "SUPERVISOR" && (view.workers.length === 0
        ? <p className="foundry-note" role="note">Foundry lists no workers for this supervisor: its agent declares no agent tool it can resolve.</p>
        : <ul className="foundry-list" aria-label="Workers">
          {view.workers.map(worker => (
            <li key={`${worker.supervisorTaskId}:${worker.agentRef}`}>
              Worker <Link to={agentPath(worker.agentRef)}>{worker.agentRef}</Link>, an agent tool of {worker.supervisorTaskId}
              {taskRuns ? "; its runs are listed on the supervisor task's agent run" : ""}
            </li>
          ))}
        </ul>)}
      {view.edges.length > 0 && (
        <ul className="foundry-list" aria-label="Edges">
          {view.edges.map(edge => <li key={`${edge.from}->${edge.to}`}>{edge.from} to {edge.to} ({edge.kind}){edge.when ? ` when ${edge.when}` : ""}</li>)}
        </ul>
      )}
    </section>
  );
}
