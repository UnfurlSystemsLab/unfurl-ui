import { Link, useNavigate, useParams } from "react-router-dom";
import { servesAgentAuthoring } from "@unfurl/foundry-client";
import { useFoundrySession } from "../FoundryContext.js";
import { LoopPanel, PhaseGraphPanel } from "../AgentPictures.js";
import { useLoad } from "../hooks.js";
import { FailureNotice } from "../parts.js";
import { CONFIGURATOR_PATH, editAgentPath, phasePath } from "../paths.js";
import { READ_ONLY_REASON } from "./AgentEditorScreen.js";

/**
 * An agent version in the Configurator (LLD 3, 9.1 and 10.1): its phase graph and the loop of the selected phase. A
 * single-phase agent shows its one loop directly. A version is never edited in place: where the profile serves authoring,
 * a created agent offers "Edit as a new version" and a deployment agent "Save as new"; otherwise the read-only reason.
 */
export function AgentScreen() {
  const { ref = "", phaseId } = useParams();
  const { client, tenantId } = useFoundrySession();
  const navigate = useNavigate();
  const view = useLoad(`agent-view:${tenantId}:${ref}`, () => client.agentView(ref));
  const profile = useLoad(`profile:${tenantId}`, () => client.profile());
  return (
    <div className="foundry-page">
      <header className="foundry-header">
        <p><Link to={CONFIGURATOR_PATH}>Configurator</Link></p>
        <h1>Agent {ref}</h1>
      </header>
      {view.state === "loading" && <p>Loading the agent's view…</p>}
      {view.state === "failed" && <FailureNotice error={view.error} action={`The view of ${ref} could not be read`} />}
      {view.state === "loaded" && (() => {
        const agent = view.value;
        const single = agent.phases.length === 1 ? agent.phases[0]!.id : undefined;
        const selected = phaseId ?? single;
        const loop = selected === undefined ? undefined : agent.loops[selected];
        return <>
          <p className="foundry-meta">Source: {agent.source}. Digest: <code>{agent.digest}</code></p>
          {profile.state === "failed" && <FailureNotice error={profile.error} action="Whether agents can be edited here could not be read" />}
          {profile.state === "loaded" && (servesAgentAuthoring(profile.value)
            ? <p className="foundry-actions"><Link to={editAgentPath(ref)}>{agent.source === "deployment" ? "Save as new" : "Edit as a new version"}</Link>
                {agent.source === "deployment" && <> (a deployment agent is read-only; this makes a created agent of a new identity)</>}</p>
            : <p className="foundry-note" role="note">{READ_ONLY_REASON}</p>)}
          {single === undefined && <PhaseGraphPanel view={agent} onSelect={id => navigate(phasePath(ref, id))} {...(selected ? { selected } : {})} />}
          {selected !== undefined && (loop
            ? <LoopPanel phaseId={selected} loop={loop} />
            : <p className="foundry-error" role="alert">This agent has no phase {selected}.</p>)}
          {selected === undefined && <p>Select a phase to see its loop.</p>}
        </>;
      })()}
    </div>
  );
}
