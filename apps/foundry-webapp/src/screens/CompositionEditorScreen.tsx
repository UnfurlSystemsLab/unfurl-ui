import { useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { servesCompositionAuthoring, type FoundryCompositionRequest, type FoundryCompositionSource } from "@unfurl/foundry-client";
import { CompositionEditor, type CompositionOrigin } from "../CompositionEditor.js";
import {
  defaultTaskAgent,
  draftFromCompositionSource,
  isOfferedPattern,
  newCompositionRequest,
  offeredPatterns,
  patternOf,
  taskAgentChoices,
  type CompositionDraft,
  type EditablePattern,
  type TaskAgentChoice
} from "../compositionDraft.js";
import { COMPOSITION_DRAFTS, createDraftRepository, newCompositionSlot, type DraftRepository, type Kept } from "../draftStore.js";
import { useFoundrySession } from "../FoundryContext.js";
import { useLoad, type Loaded } from "../hooks.js";
import { FailureNotice } from "../parts.js";
import { CONFIGURATOR_PATH, compositionPath, newCompositionPath } from "../paths.js";

/** The reason compositions are read-only when the profile serves no composition authoring (LLD 11.1). */
export const COMPOSITION_READ_ONLY_REASON = "This Foundry's composition has no composition definition store, so compositions are read-only here.";

/** Why a pattern is not edited here (LLD 11.1 and 12.1): Foundry refuses it until the slice that runs it. */
export function patternNotOfferedReason(pattern: string, offered: readonly EditablePattern[]): string {
  return `This Foundry cannot run the ${pattern} pattern yet: Foundry refuses it with PATTERN_NOT_AVAILABLE, so it is not edited here. `
    + `The patterns offered are ${offered.join(", ")}.`;
}

/**
 * The composition editor's screen (LLD 11.1 and 12.1): a new composition at `/configurator/compositions/new?pattern=`, or a
 * draft derived from an exact version at `/configurator/compositions/:ref/edit`. It reads whether composition authoring is
 * served and which patterns this Foundry runs, the source to derive from and the tenant's agents (with their workers), then
 * restores a kept draft or starts one. Without authoring it shows the reason and no editor; a pattern not offered here shows
 * why; when the profile cannot be read it shows that failure, offers wave 4's patterns, and lets the editor's own routes
 * decide.
 */
export function CompositionEditorScreen() {
  const { ref } = useParams();
  const [search] = useSearchParams();
  const { client, tenantId, drafts } = useFoundrySession();
  const profile = useLoad(`profile:${tenantId}`, () => client.profile());
  const source = useLoad<FoundryCompositionSource | null>(`composition-source:${tenantId}:${ref ?? ""}`,
    async () => ref === undefined ? null : client.compositionSource(ref));
  const agents = useLoad(`agents:${tenantId}`, async () => taskAgentChoices(await client.listAgents()));
  const store = useMemo(() => createDraftRepository(drafts, tenantId, COMPOSITION_DRAFTS), [drafts, tenantId]);
  const authoring = profile.state === "loaded" ? servesCompositionAuthoring(profile.value) : undefined;
  const offered = offeredPatterns(profile.state === "loaded" ? profile.value : undefined);
  const requested = search.get("pattern") ?? "";
  const title = ref === undefined ? `New ${requested || "composition"}` : `Edit ${ref} as a new version`;
  return (
    <div className="foundry-page">
      <header className="foundry-header">
        <p><Link to={CONFIGURATOR_PATH}>Configurator</Link>{ref !== undefined && <> / <Link to={compositionPath(ref)}>{ref}</Link></>}</p>
        <h1>{title}</h1>
      </header>
      {profile.state === "failed" && <FailureNotice error={profile.error} action="Whether this Foundry serves composition authoring could not be read" />}
      {authoring === false && <p className="foundry-note" role="note">{COMPOSITION_READ_ONLY_REASON}</p>}
      {authoring !== false && profile.state !== "loading" && (ref === undefined && !isOfferedPattern(requested, offered)
        ? <PatternChoice requested={requested} offered={offered} />
        : <EditorLoader sourceRef={ref ?? null} pattern={requested} offered={offered} source={source} agents={agents} store={store} />)}
      {profile.state === "loading" && <p>Reading this Foundry's profile…</p>}
    </div>
  );
}

/** A new composition's pattern is missing or not offered: why, and the patterns that are. */
function PatternChoice({ requested, offered }: { readonly requested: string; readonly offered: readonly EditablePattern[] }) {
  return (
    <section className="foundry-panel" aria-label="Pattern">
      {requested !== "" && <p className="foundry-note" role="note">{patternNotOfferedReason(requested, offered)}</p>}
      <p>Choose the new composition's pattern:</p>
      <ul className="foundry-list">
        {offered.map(pattern => <li key={pattern}><Link to={newCompositionPath(pattern)}>New {pattern} composition</Link></li>)}
      </ul>
    </section>
  );
}

/**
 * Starts the editor once its source (if any) and, for a new draft, the agent list are settled: from the kept draft, the
 * source, or a new composition of the requested pattern, its tasks running {@link defaultTaskAgent}. A source of a pattern
 * not offered on this Foundry opens nothing.
 */
function EditorLoader({ sourceRef, pattern, offered, source, agents, store }: {
  readonly sourceRef: string | null; readonly pattern: string; readonly offered: readonly EditablePattern[];
  readonly source: Loaded<FoundryCompositionSource | null>; readonly agents: Loaded<readonly TaskAgentChoice[]>;
  readonly store: DraftRepository<FoundryCompositionRequest>;
}) {
  // The kept draft is read once per slot; discarding it bumps the generation, so the editor restarts from the source.
  const [generation, setGeneration] = useState(0);
  const slot = sourceRef ?? newCompositionSlot(pattern);
  const kept = useMemo<Kept<FoundryCompositionRequest> | undefined>(() => store.load(slot), [store, slot, generation]);
  if (source.state === "loading") return <p>Loading the composition's definition…</p>;
  if (source.state === "failed") return <FailureNotice error={source.error} action={`The definition of ${sourceRef ?? "the composition"} could not be read`} />;
  if (source.value !== null && !isOfferedPattern(patternOf(source.value), offered)) {
    return <p className="foundry-note" role="note">{patternNotOfferedReason(patternOf(source.value), offered)}</p>;
  }
  if (kept === undefined && source.value === null && agents.state === "loading") return <p>Loading the agent list…</p>;
  const origin: CompositionOrigin = source.value === null ? { kind: "new" }
    : { kind: source.value.source === "deployment" ? "deployment" : "created", ref: source.value.compositionRef };
  const initial: CompositionDraft = kept?.draft ?? (source.value !== null ? draftFromCompositionSource(source.value)
    : newDraft(isOfferedPattern(pattern, offered) ? pattern : "GRAPH", agents.state === "loaded" ? agents.value : []));
  return (
    <CompositionEditor key={`${slot}:${generation}`} initial={initial} origin={origin} store={store} agents={agents}
      {...(kept ? { restoredAt: kept.updatedAt } : {})}
      onDiscard={() => { store.discard(slot); setGeneration(value => value + 1); }} />
  );
}

/** A new composition's draft of a pattern, its tasks running the pattern's default agent among the listed ones (LLD 12.3). */
function newDraft(pattern: EditablePattern, agents: readonly TaskAgentChoice[]): CompositionDraft {
  return { sourceRef: null, request: newCompositionRequest(pattern, defaultTaskAgent(pattern, agents), agents) };
}
