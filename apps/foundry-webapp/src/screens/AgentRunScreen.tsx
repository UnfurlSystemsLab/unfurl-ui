import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  isTerminalRunStatus,
  isWorkerWait,
  type FoundryAgentRun,
  type FoundryAgentRunSummary,
  type FoundryHistory
} from "@unfurl/foundry-client";
import { LoopPanel, PhaseGraphPanel } from "../AgentPictures.js";
import { useFoundrySession } from "../FoundryContext.js";
import { eventActivity, workersFromEvents, type WorkerRow } from "../events.js";
import { readHistoryOrExpiry, type HistoryOrExpiry } from "../history.js";
import { useLoad, useWatchedRun } from "../hooks.js";
import { ExpiredHistoryNotice, FailureNotice, HistoryRecord, HistorySourceNote, When } from "../parts.js";
import { CONFIGURATOR_PATH, WAITS_PATH, agentPath, runPath } from "../paths.js";
import { runOverlay, workerOfTool } from "../views.js";

/**
 * An agent run as the Console reads it: the run (with its output when completed) and its whole history, or the history's
 * expiry (`410 HISTORY_EXPIRED`, LLD 13.3): the run itself is still served then.
 */
type AgentRunState = { readonly run: FoundryAgentRun; readonly history: HistoryOrExpiry<FoundryAgentRunSummary> };

/**
 * An agent run in the Console (LLD 6, 9.4, 12.6 and 13.5): the phase graph with each phase's status, the selected phase's
 * loop, a supervisor's wait on its worker and the workers it started, and the run's record: counters and timeline from
 * checkpoints, or stored events with their completeness and the active tool step. While the run is not terminal it is
 * re-read with backoff.
 */
export function AgentRunScreen() {
  const { runId = "" } = useParams();
  const { client, tenantId } = useFoundrySession();
  const watched = useWatchedRun<AgentRunState>(`agent-run:${tenantId}:${runId}`, async () => {
    const [run, history] = await Promise.all([client.agentRun(runId), readHistoryOrExpiry(page => client.agentHistory(runId, page))]);
    return { run, history };
  }, state => isTerminalRunStatus(state.run.status));
  return (
    <div className="foundry-page">
      <header className="foundry-header">
        <p><Link to={CONFIGURATOR_PATH}>Configurator</Link></p>
        <h1>Agent run {runId}</h1>
      </header>
      {watched.state === "loading" && <p>Loading the run…</p>}
      {watched.state === "failed" && <FailureNotice error={watched.error} action={`Run ${runId} could not be read`} />}
      {watched.state === "loaded" && <>
        <RunHeader run={watched.value.run} refreshing={watched.refreshing} />
        {watched.refreshError !== undefined && <>
          <FailureNotice error={watched.refreshError} action="Refreshing stopped" />
          <button type="button" onClick={watched.retry}>Retry</button>
        </>}
        {watched.value.run.status === "WAITING" && (
          <p className="foundry-note" role="note">This run waits. Its decisions are on the <Link to={WAITS_PATH}>waits screen</Link>.</p>
        )}
        {watched.value.history.expired
          ? <ExpiredHistoryNotice runStillShown />
          : <HistorySourceNote history={watched.value.history.history} />}
        <WorkerWaits run={watched.value.run} />
        <AgentRunPictures state={watched.value} />
        {!watched.value.history.expired && <WorkersPanel history={watched.value.history.history} />}
        {!watched.value.history.expired && <HistoryRecord history={watched.value.history.history} />}
        {watched.value.run.output && (
          <details className="foundry-panel"><summary>Output</summary><pre>{JSON.stringify(watched.value.run.output, null, 2)}</pre></details>
        )}
      </>}
    </div>
  );
}

/** The run's identity, status, error, times and cost. */
function RunHeader({ run, refreshing }: { readonly run: FoundryAgentRun; readonly refreshing: boolean }) {
  const ref = `${run.agentId}@${run.agentVersion}`;
  return (
    <section className="foundry-panel" aria-label="Run">
      <p className={`foundry-run-status foundry-status-${run.status.toLowerCase()}`}>Status: {run.status}{refreshing ? " (refreshing while the run is in progress)" : ""}</p>
      {run.errorCode && <p className="foundry-error">Error {run.errorCode}{run.errorMessage ? `: ${run.errorMessage}` : ""}</p>}
      <p className="foundry-meta">Agent <Link to={agentPath(ref)}>{ref}</Link>. Started <When at={run.createdAt} />, updated <When at={run.updatedAt} />.
        Tokens: {run.cost.promptTokens} prompt, {run.cost.completionTokens} completion.</p>
    </section>
  );
}

/**
 * The agent's phase graph with the run's phase statuses, and the loop of the chosen phase; with stored events, the loop also
 * marks the phase's active tool step (LLD 13.5).
 */
function AgentRunPictures({ state }: { readonly state: AgentRunState }) {
  const { client, tenantId } = useFoundrySession();
  // The run route names the agent version for both sources, and for an expired history too.
  const ref = `${state.run.agentId}@${state.run.agentVersion}`;
  const history = state.history.expired ? undefined : state.history.history;
  const activity = history?.source === "EVENTS" ? eventActivity(history.events) : undefined;
  const view = useLoad(`agent-view:${tenantId}:${ref}`, () => client.agentView(ref));
  const overlay = runOverlay(state.run.phases.map(phase => ({ id: phase.phaseId, status: phase.status, errorCode: phase.errorCode, toolWait: phase.toolWait })));
  // The phase worth looking at first: one that waits or failed, else the one running, else the first.
  const focus = state.run.phases.find(phase => phase.status === "WAITING" || phase.status === "FAILED")
    ?? state.run.phases.find(phase => phase.status === "RUNNING") ?? state.run.phases[0];
  const [chosen, setChosen] = useState<string>();
  if (view.state === "loading") return <p>Loading the agent's view…</p>;
  if (view.state === "failed") return <FailureNotice error={view.error} action={`The view of ${ref} could not be read`} />;
  const selected = chosen ?? focus?.phaseId ?? view.value.phases[0]?.id;
  const loop = selected === undefined ? undefined : view.value.loops[selected];
  const mark = selected === undefined ? undefined : overlay.get(selected);
  return <>
    {view.value.phases.length > 1 && <PhaseGraphPanel view={view.value} overlay={overlay} onSelect={setChosen} {...(selected ? { selected } : {})} />}
    {selected !== undefined && loop && <LoopPanel phaseId={selected} loop={loop} {...(mark ? { phaseMark: mark } : {})}
      {...(activity ? { activity: activity.phases.get(selected) ?? null } : {})} />}
  </>;
}

/** How a supervisor's wait on its worker ends (LLD 12.1); its decisions are the waits screen's (LLD 13.4). */
export const WORKER_WAIT_ENDS = "Foundry continues the supervisor with continue-worker once that run finishes. Its decisions are on the waits screen.";

/**
 * The Worker wait panel (LLD 12.6): each phase of the run that waits on its worker (`toolWait.waitKind: WORKER`), with the
 * worker its agent tool names and the worker run linked, and how the wait ends, linking the waits screen. No decision is
 * offered here: the waits screen offers Foundry's.
 */
function WorkerWaits({ run }: { readonly run: FoundryAgentRun }) {
  const waits = run.phases.flatMap(phase => phase.toolWait && isWorkerWait(phase.toolWait) ? [{ phaseId: phase.phaseId, wait: phase.toolWait }] : []);
  if (waits.length === 0) return null;
  return (
    <section className="foundry-panel" aria-label="Worker wait">
      <h2>Waiting on a worker</h2>
      {waits.map(({ phaseId, wait }) => (
        <p key={`${phaseId}:${wait.toolCallId}`} className="foundry-status" role="status">
          Phase {phaseId} waits on its worker <Link to={agentPath(workerOfTool(wait.toolName))}>{workerOfTool(wait.toolName)}</Link>,
          run <Link to={runPath("agent", wait.childRunId)}>{wait.childRunId}</Link>.
        </p>
      ))}
      <p className="foundry-note" role="note">{WORKER_WAIT_ENDS} <Link to={WAITS_PATH}>Open the waits screen</Link>.</p>
    </section>
  );
}

/**
 * The workers a run's agent tools started, by the history's source (LLD 12.6 and 13.5). From checkpoints: the timeline's
 * `CALL` entries with `delegation`, in timeline order, each with the call's status and failure code and when it was
 * dispatched. From stored events: the `DELEGATION_CHANGED` events (`workersFromEvents`).
 */
export function workersOf(history: FoundryHistory<unknown>): readonly WorkerRow[] {
  if (history.source === "EVENTS") return workersFromEvents(history.events);
  return history.timeline.flatMap(entry => entry.type === "CALL" && entry.delegation ? [{ workerRef: entry.delegation.workerRef,
    childRunId: entry.delegation.childRunId, status: `${entry.status}${entry.failureCode ? ` (${entry.failureCode})` : ""}`, at: entry.at }] : []);
}

/**
 * The Workers panel (LLD 12.6 and 13.5): one row per worker the run's agent tools started, from either history source: the
 * worker agent and its run, each linked, its status, and when it started. Shown only when the run delegated.
 */
function WorkersPanel({ history }: { readonly history: FoundryHistory<FoundryAgentRunSummary> }) {
  const workers = workersOf(history);
  if (workers.length === 0) return null;
  return (
    <section className="foundry-panel" aria-label="Workers">
      <h2>Workers</h2>
      <table className="foundry-table">
        <thead><tr><th scope="col">Worker</th><th scope="col">Worker run</th><th scope="col">Status</th><th scope="col">When</th></tr></thead>
        <tbody>
          {workers.map(worker => (
            <tr key={worker.childRunId}>
              <th scope="row"><Link to={agentPath(worker.workerRef)}>{worker.workerRef}</Link></th>
              <td><Link to={runPath("agent", worker.childRunId)}>{worker.childRunId}</Link></td>
              <td>{worker.status}</td>
              <td><When at={worker.at} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
