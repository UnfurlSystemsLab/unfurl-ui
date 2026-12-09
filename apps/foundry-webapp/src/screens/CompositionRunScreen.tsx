import { Link, useParams } from "react-router-dom";
import { isTerminalRunStatus, type FoundryCompositionRunSummary, type FoundryHistory } from "@unfurl/foundry-client";
import { useFoundrySession } from "../FoundryContext.js";
import { readWholeHistory } from "../history.js";
import { useLoad, useWatchedRun } from "../hooks.js";
import { CountersTable, FailureNotice, HistorySourceNote, TimelineTable, When } from "../parts.js";
import { CONFIGURATOR_PATH, compositionPath } from "../paths.js";
import { runOverlay } from "../views.js";
import { CompositionCanvas } from "./CompositionScreen.js";

/**
 * A composition run in the Console (LLD 9.1 and 9.4), drawn from its history's content-free summary: the canvas with each
 * task's status, the counters and the timeline. The query route is not used, because its checkpoint carries the run's
 * input. While the run is not terminal it is re-read with backoff.
 */
export function CompositionRunScreen() {
  const { runId = "" } = useParams();
  const { client, tenantId } = useFoundrySession();
  const watched = useWatchedRun<FoundryHistory<FoundryCompositionRunSummary>>(`composition-run:${tenantId}:${runId}`,
    () => readWholeHistory(page => client.compositionHistory(runId, page)), history => isTerminalRunStatus(history.run.status));
  return (
    <div className="foundry-page">
      <header className="foundry-header">
        <p><Link to={CONFIGURATOR_PATH}>Configurator</Link></p>
        <h1>Composition run {runId}</h1>
      </header>
      {watched.state === "loading" && <p>Loading the run…</p>}
      {watched.state === "failed" && <FailureNotice error={watched.error} action={`Run ${runId} could not be read`} />}
      {watched.state === "loaded" && (() => {
        const run = watched.value.run;
        return <>
          <section className="foundry-panel" aria-label="Run">
            <p className={`foundry-run-status foundry-status-${run.status.toLowerCase()}`}>
              Status: {run.status}{watched.refreshing ? " (refreshing while the run is in progress)" : ""}
            </p>
            {run.errorCode && <p className="foundry-error">Error {run.errorCode}{run.errorMessage ? `: ${run.errorMessage}` : ""}</p>}
            <p className="foundry-meta">Composition <Link to={compositionPath(run.compositionRef)}>{run.compositionRef}</Link>.
              Started <When at={run.createdAt} />, updated <When at={run.updatedAt} />.</p>
          </section>
          {watched.refreshError !== undefined && <>
            <FailureNotice error={watched.refreshError} action="Refreshing stopped" />
            <button type="button" onClick={watched.retry}>Retry</button>
          </>}
          <HistorySourceNote history={watched.value} />
          <RunCanvas history={watched.value} />
          <CountersTable counters={watched.value.counters} />
          <TimelineTable history={watched.value} />
        </>;
      })()}
    </div>
  );
}

/** The composition's canvas with the run's task statuses. */
function RunCanvas({ history }: { readonly history: FoundryHistory<FoundryCompositionRunSummary> }) {
  const { client, tenantId } = useFoundrySession();
  const ref = history.run.compositionRef;
  const view = useLoad(`composition-view:${tenantId}:${ref}`, () => client.compositionView(ref));
  if (view.state === "loading") return <p>Loading the composition's view…</p>;
  if (view.state === "failed") return <FailureNotice error={view.error} action={`The view of ${ref} could not be read`} />;
  const overlay = runOverlay(history.run.tasks.map(task => ({ id: task.taskId, status: task.status, errorCode: null })));
  return <CompositionCanvas view={view.value} overlay={overlay} />;
}
