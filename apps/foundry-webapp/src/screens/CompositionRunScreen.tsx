import { Link, useParams } from "react-router-dom";
import { isTerminalRunStatus, type FoundryCompositionRunSummary, type FoundryHistory } from "@unfurl/foundry-client";
import { useFoundrySession } from "../FoundryContext.js";
import { readWholeHistory } from "../history.js";
import { useLoad, useWatchedRun } from "../hooks.js";
import { CountersTable, FailureNotice, HistorySourceNote, TimelineTable, When } from "../parts.js";
import { CONFIGURATOR_PATH, compositionPath } from "../paths.js";
import { routerOutcome, runOverlay, type RouterOutcome } from "../views.js";
import { CompositionCanvas } from "./CompositionScreen.js";

/**
 * A composition run in the Console (LLD 9.1, 9.4, 11.6 and 12.6), drawn from its history's content-free summary: the router's
 * outcome (a `ROUTER` only), the canvas with each task's status and the agent run it started, the counters and the timeline. The query route is not used, because its checkpoint carries the run's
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

/**
 * The composition's canvas with the run's task statuses and each task's agent run (LLD 12.6: the history's `childRunId`, so a
 * supervisor task opens the run where its workers are), and, for a `ROUTER`, the Routing panel (LLD 11.6).
 */
function RunCanvas({ history }: { readonly history: FoundryHistory<FoundryCompositionRunSummary> }) {
  const { client, tenantId } = useFoundrySession();
  const ref = history.run.compositionRef;
  const view = useLoad(`composition-view:${tenantId}:${ref}`, () => client.compositionView(ref));
  if (view.state === "loading") return <p>Loading the composition's view…</p>;
  if (view.state === "failed") return <FailureNotice error={view.error} action={`The view of ${ref} could not be read`} />;
  const overlay = runOverlay(history.run.tasks.map(task => ({ id: task.taskId, status: task.status, errorCode: null })));
  const routing = routerOutcome(view.value, history.run);
  const taskRuns = new Map(history.run.tasks.map(task => [task.taskId, task.childRunId ?? null]));
  return <>
    {routing && <RoutingPanel outcome={routing} errorMessage={history.run.errorMessage} />}
    <CompositionCanvas view={view.value} overlay={overlay} taskRuns={taskRuns} />
  </>;
}

/**
 * The Routing panel (LLD 11.6): what the router decided, the classifier's status, and each branch with its condition (or
 * "fallback") and whether it was chosen. Foundry's own message stands under a routing refusal.
 */
export function RoutingPanel({ outcome, errorMessage }: { readonly outcome: RouterOutcome; readonly errorMessage: string | null }) {
  return (
    <section className="foundry-panel" aria-label="Routing">
      <h2>Routing</h2>
      <p className="foundry-status" role="status">{outcome.decision}.</p>
      {outcome.decision.endsWith("the run failed") && errorMessage && <p className="foundry-meta">Foundry: {errorMessage}</p>}
      <table className="foundry-table">
        <thead><tr><th scope="col">Task</th><th scope="col">Role</th><th scope="col">Condition</th><th scope="col">Status</th><th scope="col">Outcome</th></tr></thead>
        <tbody>
          <tr>
            <th scope="row">{outcome.classifier.taskId}</th><td>classifier</td><td></td><td>{outcome.classifier.status}</td><td></td>
          </tr>
          {outcome.branches.map(branch => (
            <tr key={branch.taskId} className={`foundry-branch-${branch.outcome.replace(" ", "-")}`}>
              <th scope="row">{branch.taskId}</th>
              <td>{branch.fallback ? "fallback" : "branch"}</td>
              <td>{branch.fallback ? "runs only when no branch matched" : branch.condition ?? ""}</td>
              <td>{branch.status}</td>
              <td>{branch.outcome}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
