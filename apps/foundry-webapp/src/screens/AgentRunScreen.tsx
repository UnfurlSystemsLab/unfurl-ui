import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { isTerminalRunStatus, type FoundryAgentRun, type FoundryAgentRunSummary, type FoundryHistory } from "@unfurl/foundry-client";
import { LoopPanel, PhaseGraphPanel } from "../AgentPictures.js";
import { useFoundrySession } from "../FoundryContext.js";
import { readWholeHistory } from "../history.js";
import { useLoad, useWatchedRun } from "../hooks.js";
import { CountersTable, FailureNotice, HistorySourceNote, TimelineTable, When } from "../parts.js";
import { CONFIGURATOR_PATH, agentPath } from "../paths.js";
import { runOverlay } from "../views.js";

/** An agent run as the Console reads it: the run (with its output when completed) and its whole history. */
type AgentRunState = { readonly run: FoundryAgentRun; readonly history: FoundryHistory<FoundryAgentRunSummary> };

/**
 * An agent run in the Console (LLD 6 and 9.4), drawn from its checkpoints: the phase graph with each phase's status, the
 * selected phase's loop, the run's counters and its timeline. While the run is not terminal it is re-read with backoff.
 */
export function AgentRunScreen() {
  const { runId = "" } = useParams();
  const { client, tenantId } = useFoundrySession();
  const watched = useWatchedRun<AgentRunState>(`agent-run:${tenantId}:${runId}`, async () => {
    const [run, history] = await Promise.all([client.agentRun(runId), readWholeHistory(page => client.agentHistory(runId, page))]);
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
        <HistorySourceNote history={watched.value.history} />
        <AgentRunPictures state={watched.value} />
        <CountersTable counters={watched.value.history.counters} />
        <TimelineTable history={watched.value.history} />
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

/** The agent's phase graph with the run's phase statuses, and the loop of the chosen phase. */
function AgentRunPictures({ state }: { readonly state: AgentRunState }) {
  const { client, tenantId } = useFoundrySession();
  const ref = state.history.run.agentRef;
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
    {selected !== undefined && loop && <LoopPanel phaseId={selected} loop={loop} {...(mark ? { phaseMark: mark } : {})} />}
  </>;
}
