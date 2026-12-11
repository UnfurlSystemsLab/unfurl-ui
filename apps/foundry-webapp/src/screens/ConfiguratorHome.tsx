import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  servesAgentAuthoring,
  parseExactRef,
  servesCompositionAuthoring,
  servesCompositionListing,
  servesCompositionViews,
  servesWaits,
  type FoundryCompositionSummary,
  type FoundryProfile
} from "@unfurl/foundry-client";
import { offeredPatterns } from "../compositionDraft.js";
import { useFoundrySession } from "../FoundryContext.js";
import { useLoad, type Loaded } from "../hooks.js";
import { FailureNotice } from "../parts.js";
import { NEW_AGENT_PATH, WAITS_PATH, agentPath, compositionPath, newCompositionPath, runPath } from "../paths.js";
import { READ_ONLY_REASON } from "./AgentEditorScreen.js";
import { COMPOSITION_READ_ONLY_REASON } from "./CompositionEditorScreen.js";

/**
 * The Configurator's first screen (LLD 9.1, 11.1 and 13.1): the tenant's agents and compositions as Foundry lists them, the new
 * agent and new composition links where authoring is served, the Console's waits where Foundry serves wait discovery (and
 * when its profile cannot be read, so the waits route's own answer decides), and opening a run by id. Nothing is listed from
 * any other source.
 */
export function ConfiguratorHome() {
  const { client, tenantId } = useFoundrySession();
  const agents = useLoad(`agents:${tenantId}`, () => client.listAgents());
  const profile = useLoad(`profile:${tenantId}`, () => client.profile());
  return (
    <div className="foundry-page">
      <header className="foundry-header">
        <h1>Configurator</h1><p>Agents and orchestrations of tenant {tenantId}.</p>
        {(profile.state === "failed" || (profile.state === "loaded" && servesWaits(profile.value))) && (
          <p className="foundry-actions"><Link to={WAITS_PATH}>Open waits</Link></p>
        )}
      </header>
      <section className="foundry-panel" aria-label="Agents">
        <h2>Agents</h2>
        {profile.state === "loaded" && (servesAgentAuthoring(profile.value)
          ? <p className="foundry-actions"><Link to={NEW_AGENT_PATH}>New agent</Link></p>
          : <p className="foundry-note" role="note">{READ_ONLY_REASON}</p>)}
        {agents.state === "loading" && <p>Loading agents…</p>}
        {agents.state === "failed" && <FailureNotice error={agents.error} action="Agents could not be listed" />}
        {agents.state === "loaded" && (agents.value.length === 0 ? <p>This tenant has no agents.</p> : (
          <table className="foundry-table">
            <thead><tr><th scope="col">Agent</th><th scope="col">Source</th><th scope="col">Phases</th><th scope="col">Execution modes</th><th scope="col">Tools</th></tr></thead>
            <tbody>
              {agents.value.map(agent => {
                const ref = `${agent.id}@${agent.version}`;
                return (
                  <tr key={ref}>
                    <th scope="row"><Link to={agentPath(ref)}>{ref}</Link>{agent.defaultAgent ? " (default)" : ""}</th>
                    <td>{agent.source}</td>
                    <td>{agent.phases.join(", ")}</td>
                    <td>{agent.executionModes.join(", ")}</td>
                    <td>{agent.toolRefs.length === 0 ? "none" : agent.toolRefs.join(", ")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ))}
      </section>
      <CompositionsSection profile={profile} />
      <OpenRun />
    </div>
  );
}

/**
 * The compositions section (LLD 11.1): the tenant's compositions as Foundry lists them, with their source and pattern, and
 * "New composition" of each pattern offered on this Foundry (LLD 12.1) when composition authoring is served (its read-only reason when not). A Foundry
 * whose profile has no composition route says so. A Foundry that serves composition views but not their listing (before its
 * slice 4), or whose profile cannot be read, offers opening a composition by its exact reference.
 */
function CompositionsSection({ profile }: { readonly profile: Loaded<FoundryProfile> }) {
  const { client, tenantId } = useFoundrySession();
  const views = profile.state !== "loaded" || servesCompositionViews(profile.value);
  return (
    <section className="foundry-panel" aria-label="Compositions">
      <h2>Compositions</h2>
      {profile.state === "loading" && <p>Reading this Foundry's profile…</p>}
      {profile.state === "failed" && <FailureNotice error={profile.error} action="Whether this Foundry serves compositions could not be read" />}
      {profile.state === "loaded" && !views && <p>This Foundry does not serve compositions: composition.run is not in its profile.</p>}
      {profile.state === "loaded" && views && (servesCompositionAuthoring(profile.value)
        ? <p className="foundry-actions">{offeredPatterns(profile.value).map(pattern => <Link key={pattern} to={newCompositionPath(pattern)}>New {pattern} composition</Link>)}</p>
        : <p className="foundry-note" role="note">{COMPOSITION_READ_ONLY_REASON}</p>)}
      {profile.state === "loaded" && views && (servesCompositionListing(profile.value)
        ? <CompositionList load={() => client.listCompositions()} tenantId={tenantId} />
        : <>
          <p>Foundry lists compositions once it serves GET /management/compositions (its Phase 10 slice 4). Until then, open one by its exact id@version.</p>
          <OpenByReference />
        </>)}
      {profile.state === "failed" && <OpenByReference />}
    </section>
  );
}

/** The tenant's compositions, listed by Foundry (`GET /management/compositions`), each linking to its canvas. */
function CompositionList({ load, tenantId }: { readonly load: () => Promise<readonly FoundryCompositionSummary[]>; readonly tenantId: string }) {
  const compositions = useLoad(`compositions:${tenantId}`, load);
  if (compositions.state === "loading") return <p>Loading compositions…</p>;
  if (compositions.state === "failed") return <FailureNotice error={compositions.error} action="Compositions could not be listed" />;
  if (compositions.value.length === 0) return <p>This tenant has no compositions.</p>;
  return (
    <table className="foundry-table">
      <thead><tr><th scope="col">Composition</th><th scope="col">Source</th><th scope="col">Pattern</th></tr></thead>
      <tbody>
        {compositions.value.map(composition => (
          <tr key={composition.ref}>
            <th scope="row"><Link to={compositionPath(composition.ref)}>{composition.ref}</Link></th>
            <td>{composition.source}</td>
            <td>{composition.pattern}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Opens a composition by its exact reference; the view route's answer decides whether it exists. */
function OpenByReference() {
  const navigate = useNavigate();
  const [reference, setReference] = useState("");
  const [problem, setProblem] = useState<string>();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      parseExactRef(reference.trim());
      navigate(compositionPath(reference.trim()));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <form className="foundry-form" onSubmit={submit}>
      <label>Composition (id@version) <input value={reference} onChange={event => { setReference(event.target.value); setProblem(undefined); }} /></label>
      <button type="submit">Open composition</button>
      {problem && <p className="foundry-error" role="alert">{problem}</p>}
    </form>
  );
}

/** Opens a run in the Console by its id; Foundry lists no runs in slice 1, so the id comes from whoever started it. */
function OpenRun() {
  const navigate = useNavigate();
  const [runId, setRunId] = useState("");
  const [kind, setKind] = useState<"agent" | "composition">("agent");
  return (
    <section className="foundry-panel" aria-label="Open a run">
      <h2>Console</h2>
      <form className="foundry-form" onSubmit={event => { event.preventDefault(); if (runId.trim()) navigate(runPath(kind, runId.trim())); }}>
        <label>Run id <input value={runId} onChange={event => setRunId(event.target.value)} /></label>
        <label>Kind
          <select value={kind} onChange={event => setKind(event.target.value === "composition" ? "composition" : "agent")}>
            <option value="agent">Agent run</option>
            <option value="composition">Composition run</option>
          </select>
        </label>
        <button type="submit" disabled={!runId.trim()}>Open run</button>
      </form>
    </section>
  );
}
