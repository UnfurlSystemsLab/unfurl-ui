import { Link, useParams } from "react-router-dom";
import type { FoundryCompositionView } from "@unfurl/foundry-client";
import { patternLayout } from "@unfurl/graph-layout";
import { FlowPicture } from "../FlowPicture.js";
import { useFoundrySession } from "../FoundryContext.js";
import { useLoad } from "../hooks.js";
import { FailureNotice } from "../parts.js";
import { CONFIGURATOR_PATH, agentPath } from "../paths.js";
import { compositionFlow, type OverlayMark } from "../views.js";

/** A composition version's canvas in the Configurator (LLD 3 and 9.1). Read-only in wave 1. */
export function CompositionScreen() {
  const { ref = "" } = useParams();
  const { client, tenantId } = useFoundrySession();
  const view = useLoad(`composition-view:${tenantId}:${ref}`, () => client.compositionView(ref));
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
        <CompositionCanvas view={view.value} />
      </>}
    </div>
  );
}

/**
 * The canvas of a composition (LLD 4 and 9.4), optionally with a run overlay. A pattern this UI does not draw yet, or a
 * graph that cannot be drawn, is said so above the task table; the table is always shown.
 */
export function CompositionCanvas({ view, overlay }: { readonly view: FoundryCompositionView; readonly overlay?: ReadonlyMap<string, OverlayMark> }) {
  const picture = patternLayout(view.pattern, compositionFlow(view));
  return (
    <section className="foundry-panel" aria-label="Canvas">
      <h2>Canvas</h2>
      {picture.kind === "POSITIONED" && <FlowPicture picture={picture} title={`Canvas of ${view.ref}`} {...(overlay ? { overlay } : {})} />}
      {picture.kind === "UNSUPPORTED_PATTERN" && <p className="foundry-error" role="alert">This UI does not draw the {picture.pattern} pattern yet; its tasks are listed below.</p>}
      {picture.kind === "INVALID_GRAPH" && <p className="foundry-error" role="alert">The canvas cannot be drawn: {picture.reason}.</p>}
      <table className="foundry-table">
        <caption>Tasks</caption>
        <thead><tr><th scope="col">Task</th><th scope="col">Agent</th>{overlay && <th scope="col">Status</th>}</tr></thead>
        <tbody>
          {view.tasks.map(task => (
            <tr key={task.id}>
              <th scope="row">{task.id}</th>
              <td><Link to={agentPath(task.agentRef)}>{task.agentRef}</Link></td>
              {overlay && <td>{overlay.get(task.id)?.status ?? "pending"}{overlay.get(task.id)?.note ? ` (${overlay.get(task.id)!.note})` : ""}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {view.edges.length > 0 && (
        <ul className="foundry-list" aria-label="Edges">
          {view.edges.map(edge => <li key={`${edge.from}->${edge.to}`}>{edge.from} to {edge.to} ({edge.kind}){edge.when ? ` when ${edge.when}` : ""}</li>)}
        </ul>
      )}
    </section>
  );
}
