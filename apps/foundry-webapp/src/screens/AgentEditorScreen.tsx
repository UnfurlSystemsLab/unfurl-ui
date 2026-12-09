import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { servesAgentAuthoring, type FoundryAgentSource } from "@unfurl/foundry-client";
import { AgentEditor, type DraftOrigin, type EditorChoices } from "../AgentEditor.js";
import { draftFromSource, newAgentRequest, type AgentDraft } from "../draft.js";
import { createDraftStore, type KeptDraft } from "../draftStore.js";
import { useFoundrySession } from "../FoundryContext.js";
import { useLoad, type Loaded } from "../hooks.js";
import { FailureNotice } from "../parts.js";
import { CONFIGURATOR_PATH, agentPath } from "../paths.js";

/** The reason agents are read-only when the profile serves no authoring (LLD 10.1). */
export const READ_ONLY_REASON = "This Foundry's composition has no agent definition store, so agents are read-only here.";

/**
 * The agent editor's screen (LLD 10.1): a new agent at `/configurator/agents/new`, or a draft derived from an exact version at
 * `/configurator/agents/:ref/edit`. It reads whether authoring is served, the source to derive from, and the server's
 * choices (models, tools, agents), then restores a kept draft or starts one. Without authoring it shows the reason and no
 * editor; when the profile cannot be read it shows that failure and lets the editor's own routes decide.
 */
export function AgentEditorScreen() {
  const { ref } = useParams();
  const { client, tenantId, drafts } = useFoundrySession();
  const profile = useLoad(`profile:${tenantId}`, () => client.profile());
  const source = useLoad<FoundryAgentSource | null>(`agent-source:${tenantId}:${ref ?? ""}`, async () => ref === undefined ? null : client.agentSource(ref));
  const models = useLoad(`providers:${tenantId}`, async () => (await client.providers()).map(provider => provider.name));
  const tools = useLoad(`tools:${tenantId}`, async () => (await client.tools()).bindings.map(binding => binding.name));
  const agents = useLoad(`agents:${tenantId}`, async () => (await client.listAgents()).map(agent => `${agent.id}@${agent.version}`));
  const store = useMemo(() => createDraftStore(drafts, tenantId), [drafts, tenantId]);
  const authoring = profile.state === "loaded" ? servesAgentAuthoring(profile.value) : undefined;
  const title = ref === undefined ? "New agent" : `Edit ${ref} as a new version`;
  return (
    <div className="foundry-page">
      <header className="foundry-header">
        <p><Link to={CONFIGURATOR_PATH}>Configurator</Link>{ref !== undefined && <> / <Link to={agentPath(ref)}>{ref}</Link></>}</p>
        <h1>{title}</h1>
      </header>
      {profile.state === "failed" && <FailureNotice error={profile.error} action="Whether this Foundry serves agent authoring could not be read" />}
      {authoring === false && <p className="foundry-note" role="note">{READ_ONLY_REASON}</p>}
      {authoring !== false && profile.state !== "loading" && <EditorLoader sourceRef={ref ?? null} source={source} models={models} store={store}
        choices={{ models, tools, agents }} />}
      {profile.state === "loading" && <p>Reading this Foundry's profile…</p>}
    </div>
  );
}

/** Starts the editor once its source (if any) and the model list are settled: from the kept draft, the source, or a new agent. */
function EditorLoader({ sourceRef, source, models, store, choices }: {
  readonly sourceRef: string | null; readonly source: Loaded<FoundryAgentSource | null>; readonly models: Loaded<readonly string[]>;
  readonly store: ReturnType<typeof createDraftStore>; readonly choices: EditorChoices;
}) {
  // The kept draft is read once per source; discarding it bumps the generation, so the editor restarts from the source.
  const [generation, setGeneration] = useState(0);
  const kept = useMemo<KeptDraft | undefined>(() => store.load(sourceRef), [store, sourceRef, generation]);
  if (source.state === "loading") return <p>Loading the agent's definition…</p>;
  if (source.state === "failed") return <FailureNotice error={source.error} action={`The definition of ${sourceRef ?? "the agent"} could not be read`} />;
  if (kept === undefined && source.value === null && models.state === "loading") return <p>Loading the model list…</p>;
  const origin: DraftOrigin = source.value === null ? { kind: "new" }
    : { kind: source.value.source === "deployment" ? "deployment" : "created", ref: source.value.agentRef };
  const initial: AgentDraft = kept?.draft ?? (source.value !== null ? draftFromSource(source.value)
    : { sourceRef: null, request: newAgentRequest(models.state === "loaded" ? models.value[0] ?? null : null) });
  return (
    <AgentEditor key={`${sourceRef ?? "new"}:${generation}`} initial={initial} origin={origin} store={store} choices={choices}
      {...(kept ? { restoredAt: kept.updatedAt } : {})}
      onDiscard={() => { store.discard(sourceRef); setGeneration(value => value + 1); }} />
  );
}
