/**
 * The agent editor (LLD-foundry-configurator-and-console 10.4 to 10.6): a draft of Foundry's create request, edited through
 * the identity fields, the phase list, one panel per loop stage (HLD 5.1), the back-edge limits (HLD 5.2), the prompts and
 * tools the agent brings, and the whole definition as JSON. Every change is kept in the draft store and sent, debounced, to
 * the validate route; the answer's issues land on the fields they name, and a valid answer's view redraws the picture.
 * Save and Run post the draft to Foundry. The editor holds no rules of its own: Foundry decides what is valid.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  FoundryApiError,
  type FoundryAgentValidation,
  type FoundryAgentView,
  type FoundryCreatedAgent,
  type FoundryDraftIssue,
  type FoundryLoopView
} from "@unfurl/foundry-client";
import { LoopPanel, PhaseGraphPanel } from "./AgentPictures.js";
import {
  BACK_EDGE_IDS,
  BUDGET_FIELDS,
  addBroughtTool,
  addPhase,
  allowTool,
  bringPrompt,
  dropPrompt,
  edgesOf,
  getAt,
  hasIssueUnder,
  phasesOf,
  placeIssues,
  pointer,
  removeAt,
  removePhase,
  renamePhase,
  setAt,
  setNumberField,
  setTextField,
  stringsAt,
  textAt,
  toggleListValue,
  turnLimitPath,
  type AgentDraft,
  type BackEdgeId
} from "./draft.js";
import type { DraftStore } from "./draftStore.js";
import { CheckboxGroupField, FieldIssues, JsonField, PlacedIssues, SelectField, TextAreaField, TextField, type Choice } from "./editorFields.js";
import { useFoundrySession } from "./FoundryContext.js";
import { useDraftValidation, type Loaded } from "./hooks.js";
import { FailureNotice } from "./parts.js";
import { agentPath, runPath } from "./paths.js";
import { limitText, stageLabel } from "./views.js";

/** The server's lists the editor chooses from (LLD 5, "Choices come from the server"). */
export type EditorChoices = {
  /** Model references: the provider names of `GET /management/providers`. */
  readonly models: Loaded<readonly string[]>;
  /** The deployment's tool references for the tenant: `GET /management/tools`. */
  readonly tools: Loaded<readonly string[]>;
  /** Exact references of the tenant's agents, offered as agent tools: `GET /management/agents`. */
  readonly agents: Loaded<readonly string[]>;
};

/** Where the draft came from, as the header says it. */
export type DraftOrigin = { readonly kind: "new" } | { readonly kind: "created" | "deployment"; readonly ref: string };

/** Save and run progress: idle, saving, refused with issues (the draft kept), failed, or saved but not started. */
type SaveState =
  | { readonly state: "idle" }
  | { readonly state: "saving" }
  | { readonly state: "refused"; readonly request: AgentDraft["request"]; readonly issues: readonly FoundryDraftIssue[]; readonly conflict: boolean; readonly error: FoundryApiError }
  | { readonly state: "failed"; readonly error: unknown }
  | { readonly state: "startFailed"; readonly saved: FoundryCreatedAgent; readonly error: unknown };

/**
 * Every pointer the editor renders a field for (LLD 10.5), for the selected phase: what `issueTarget` places issues on. A
 * test renders the editor and checks that its `data-pointer` fields are exactly these, so the two never drift.
 */
export function editorTargets(request: AgentDraft["request"], selected: number): string[] {
  const targets = ["/definition", "/definition/id", "/definition/version", "/definition/defaultModelRef", "/definition/phases",
    "/definition/metadata/contextPolicy",
    "/definition/edges", "/definition/inputPolicyRefs", "/definition/delegationPolicy", turnLimitPath(request)];
  BUDGET_FIELDS.forEach(field => targets.push(pointer("definition", "budgetPolicy", field)));
  phasesOf(request).forEach((_phase, index) => targets.push(pointer("definition", "phases", index)));
  stringsAt(request, "/definition/toolRefs").forEach((_tool, index) => targets.push(pointer("definition", "toolRefs", index)));
  Object.keys(request.prompts).forEach(templateId => targets.push(pointer("prompts", templateId)));
  request.tools.forEach((_tool, index) => {
    targets.push(pointer("tools", index));
    ["name", "endpoint", "method", "timeoutSeconds", "protectedService"].forEach(field => targets.push(pointer("tools", index, field)));
  });
  const phase = phasesOf(request)[selected];
  if (phase !== undefined) {
    const base = (field: string) => pointer("definition", "phases", selected, field);
    ["id", "dependencies", "promptTemplateRef", "ragQueryRef", "skillRefs", "input", "modelRef", "allowedToolRefs", "outputSchemaRef",
      "semanticValidatorRef", "outputMapping", "maxToolIterations"].forEach(field => targets.push(base(field)));
    ["maxAttempts", "maxDurationMillis", "exhaustionAction"].forEach(field => targets.push(pointer("definition", "phases", selected, "correctionPolicy", field)));
    edgesOf(request).forEach((edge, index) => {
      if (edge.from === phase.id) targets.push(pointer("definition", "edges", index, "to"), pointer("definition", "edges", index, "when"));
    });
  }
  const phaseIds = new Set(phasesOf(request).map(item => String(item.id)));
  edgesOf(request).forEach((edge, index) => { if (!phaseIds.has(String(edge.from))) targets.push(pointer("definition", "edges", index)); });
  return targets;
}

/**
 * The editor. `initial` is the draft to start from (restored from the store, a source, or a new agent); every change is
 * kept in `store`, and a saved draft is removed from it. While a save (or run) is in flight the draft is frozen, so what
 * is saved is what is on the screen and no edit can be lost to the save's success (LLD 10.6).
 */
export function AgentEditor({ initial, restoredAt, origin, store, choices, onDiscard }: {
  readonly initial: AgentDraft; readonly restoredAt?: Date; readonly origin: DraftOrigin; readonly store: DraftStore;
  readonly choices: EditorChoices; readonly onDiscard: () => void;
}) {
  const { client } = useFoundrySession();
  const navigate = useNavigate();
  const [draft, setDraft] = useState(initial);
  const [edited, setEdited] = useState(false);
  const [selected, setSelected] = useState(0);
  const [editError, setEditError] = useState<string>();
  const [saveState, setSaveState] = useState<SaveState>({ state: "idle" });
  const [runInput, setRunInput] = useState("{}");
  const [runInputProblem, setRunInputProblem] = useState<string>();
  const [lastView, setLastView] = useState<FoundryAgentView>();
  // Set synchronously when a save starts, so a change arriving before the "saving" render is refused too.
  const inFlight = useRef(false);
  // An editor the author has left does not navigate when its save answers.
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const request = draft.request;
  const validation = useDraftValidation(request, (candidate: AgentDraft["request"]) => client.validateAgent(candidate));

  // Keep every edit in the draft store (LLD 10.3); merely opening an editor keeps nothing.
  useEffect(() => { if (edited) store.keep(draft); }, [draft, edited, store]);
  // A valid answer's view is the picture until a later valid answer replaces it.
  useEffect(() => { if (validation.answered?.answer.view) setLastView(validation.answered.answer.view); }, [validation.answered]);

  const phases = phasesOf(request);
  const current = Math.min(selected, Math.max(phases.length - 1, 0));
  const phase = phases[current];
  const answer: FoundryAgentValidation | undefined = validation.answered?.request === request ? validation.answered.answer : undefined;
  const validateFailure = validation.failed?.request === request ? validation.failed.error : undefined;
  const refusal = saveState.state === "refused" && saveState.request === request ? saveState : undefined;
  const issues: readonly FoundryDraftIssue[] = refusal?.issues ?? answer?.issues ?? validation.answered?.answer.issues ?? [];
  const targets = useMemo(() => editorTargets(request, current), [request, current]);
  const placed = useMemo(() => placeIssues(issues, targets), [issues, targets]);
  const viewIsCurrent = answer?.valid === true;
  const busy = saveState.state === "saving";
  const canSave = answer?.valid === true && !validation.checking && !busy;

  /**
   * Applies one change to the draft; a change the model refuses (a duplicate phase id) is shown, and nothing changes. A
   * change while a save is in flight is refused: the fields are disabled then, and this is the guarantee behind it.
   */
  const change = (edit: (value: AgentDraft["request"]) => AgentDraft["request"]) => {
    if (inFlight.current) return;
    try {
      const next = edit(request);
      setEditError(undefined);
      if (next === request) return;
      setDraft({ ...draft, request: next });
      setEdited(true);
      setSaveState({ state: "idle" });
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
    }
  };

  /**
   * Posts the draft, frozen until the answer; a refusal keeps it and places the issues (a 409 asks for a new version). On
   * success the kept draft is settled: removed only if it is this draft, so a newer one kept elsewhere stays. A successful
   * save stays "saving" (frozen) for the caller, which navigates or, for a run, starts it.
   */
  const save = async (): Promise<FoundryCreatedAgent | undefined> => {
    inFlight.current = true;
    setSaveState({ state: "saving" });
    const saved: AgentDraft = draft;
    try {
      const created = await client.createAgent(saved.request);
      store.settle(saved);
      return created;
    } catch (error) {
      inFlight.current = false;
      if (error instanceof FoundryApiError && error.issues.length > 0) {
        setSaveState({ state: "refused", request: saved.request, issues: error.issues, conflict: error.status === 409, error });
      } else {
        setSaveState({ state: "failed", error });
      }
      return undefined;
    }
  };

  const onSave = async () => {
    const created = await save();
    if (created && mounted.current) navigate(agentPath(created.agentRef));
  };

  const onRun = async () => {
    let input: unknown;
    try {
      input = JSON.parse(runInput);
    } catch (error) {
      setRunInputProblem(`The run input is not JSON: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (input === null || typeof input !== "object" || Array.isArray(input)) { setRunInputProblem("The run input must be a JSON object."); return; }
    setRunInputProblem(undefined);
    const created = await save();
    if (!created) return;
    try {
      const run = await client.startAgent(created.agentRef, input as Record<string, unknown>);
      if (mounted.current) navigate(runPath("agent", run.runId));
    } catch (error) {
      // Saved but not started: the draft is no longer in flight, and edits resume (a further save makes a new version).
      inFlight.current = false;
      setSaveState({ state: "startFailed", saved: created, error });
    }
  };

  const modelChoices: readonly Choice[] = choices.models.state === "loaded" ? choices.models.value.map(name => ({ value: name, label: name })) : [];
  const ownId = textAt(request, "/definition/id");
  const toolChoices: Choice[] = [
    ...(choices.tools.state === "loaded" ? choices.tools.value.map(name => ({ value: name, label: `${name} (deployment)` })) : []),
    ...request.tools.filter(tool => tool.name).map(tool => ({ value: tool.name, label: `${tool.name} (brought)` })),
    ...(choices.agents.state === "loaded" ? choices.agents.value.filter(ref => !ref.startsWith(`${ownId}@`))
      .map(ref => ({ value: `agent:${ref}`, label: `agent ${ref}` })) : [])
  ];
  const promptChoices: Choice[] = Object.keys(request.prompts).map(templateId => ({ value: templateId, label: `${templateId} (brought)` }));
  const loop: FoundryLoopView | undefined = phase && lastView ? lastView.loops[String(phase.id)] : undefined;

  return (
    <PlacedIssues.Provider value={placed}>
      <div className="foundry-editor">
        <section className="foundry-panel" aria-label="Draft">
          <p>{origin.kind === "new" ? "A new agent." : origin.kind === "deployment"
            ? <>Derived from deployment agent <Link to={agentPath(origin.ref)}>{origin.ref}</Link>. Foundry refuses a deployment agent's identity: give this draft a new id or version.</>
            : <>Derived from <Link to={agentPath(origin.ref)}>{origin.ref}</Link>. Saving makes a new version; the original is unchanged.</>}</p>
          {restoredAt && (
            <p className="foundry-note" role="note">
              Restored the draft kept in this browser tab ({restoredAt.toLocaleString()}). <button type="button" disabled={busy} onClick={onDiscard}>Discard the draft</button>
            </p>
          )}
          <ValidationStatus checking={validation.checking} answer={answer} failure={validateFailure} />
          {editError && <p className="foundry-error" role="alert">{editError}</p>}
          <SaveStatus state={saveState} />
          <div className="foundry-actions">
            <button type="button" disabled={!canSave} onClick={() => { void onSave(); }}>Save</button>
            <label>Run input (JSON) <textarea rows={2} value={runInput} disabled={busy} onChange={event => { setRunInput(event.target.value); setRunInputProblem(undefined); }} /></label>
            <button type="button" disabled={!canSave} onClick={() => { void onRun(); }}>Save and run</button>
          </div>
          {runInputProblem && <p className="foundry-error" role="alert">{runInputProblem}</p>}
        </section>

        <IssueList issues={issues} current={answer !== undefined || refusal !== undefined} />

        {/* Every field of the draft, disabled together while a save is in flight (LLD 10.6). */}
        <fieldset className="foundry-editor-fields" disabled={busy} aria-busy={busy}>

          <section className="foundry-panel" aria-label="Identity">
            <h2>Identity</h2>
            <TextField label="Id" path="/definition/id" value={textAt(request, "/definition/id")} onChange={text => change(value => setAt(value, "/definition/id", text))} />
            <TextField label="Version" path="/definition/version" value={textAt(request, "/definition/version")} placeholder="a new exact version, e.g. 1.1.0"
              onChange={text => change(value => setAt(value, "/definition/version", text))} />
            <ModelField label="Default model" path="/definition/defaultModelRef" none="No default model" models={choices.models} choices={modelChoices}
              value={textAt(request, "/definition/defaultModelRef")} onChange={text => change(value => setTextField(value, "/definition/defaultModelRef", text))} />
          </section>

          <PhaseList request={request} current={current} issues={issues} onSelect={setSelected} change={change} />

          <section className="foundry-panel" aria-label="Picture">
            <h2>Picture</h2>
            {!lastView && <p>The picture appears once Foundry accepts the draft.</p>}
            {lastView && !viewIsCurrent && <p className="foundry-note" role="note">As last validated: the current draft is not yet accepted.</p>}
            {lastView && lastView.phases.length > 1 && (
              <PhaseGraphPanel view={lastView} selected={phase ? String(phase.id) : ""} onSelect={id => {
                const index = phases.findIndex(item => item.id === id);
                if (index >= 0) setSelected(index);
              }} />
            )}
            {phase && loop && <LoopPanel phaseId={String(phase.id)} loop={loop} />}
            {phase && lastView && !loop && <p>Phase {String(phase.id)} is not in the last validated view.</p>}
          </section>

          {phase && (
            <PhaseEditor request={request} index={current} loop={loop} modelChoices={modelChoices} models={choices.models}
              promptChoices={promptChoices} toolChoices={toolChoices} toolsFailure={choices.tools.state === "failed" ? choices.tools.error : undefined}
              agentsFailure={choices.agents.state === "failed" ? choices.agents.error : undefined} change={change} />
          )}

          <BackEdges request={request} index={current} loop={loop} change={change} />
          <BroughtPrompts request={request} change={change} />
          <BroughtTools request={request} change={change} />
          <AgentSettings request={request} change={change} />

          <section className="foundry-panel" aria-label="Definition as JSON">
            <h2>The definition as JSON</h2>
            <JsonField label="Definition" path="/definition" rows={16} value={request.definition}
              hint="Settings without a panel (for example metadata) are edited here. Applied when the field loses focus."
              onChange={value => change(previous => value !== null && typeof value === "object" && !Array.isArray(value)
                ? { ...previous, definition: value as Record<string, unknown> } : (() => { throw new Error("The definition must be a JSON object"); })())} />
          </section>
        </fieldset>
      </div>
    </PlacedIssues.Provider>
  );
}

/** The validate route's state as words: checking, the answer, or why validation (and so saving) is unavailable. */
function ValidationStatus({ checking, answer, failure }: { readonly checking: boolean; readonly answer: FoundryAgentValidation | undefined; readonly failure: unknown }) {
  if (failure !== undefined) return <FailureNotice error={failure} action="Foundry could not validate the draft, so it cannot be saved" />;
  if (checking || answer === undefined) return <p className="foundry-status" role="status">Checking…</p>;
  return answer.valid
    ? <p className="foundry-status" role="status">Foundry accepts this draft.</p>
    : <p className="foundry-status" role="status">Foundry found {answer.issues.length} {answer.issues.length === 1 ? "issue" : "issues"}.</p>;
}

/** What the last save or run did. */
function SaveStatus({ state }: { readonly state: SaveState }) {
  switch (state.state) {
    case "idle": return null;
    case "saving": return <p className="foundry-status" role="status">Saving…</p>;
    case "refused": return (
      <p className="foundry-error" role="alert">
        Foundry refused the save ({state.error.code ?? state.error.status}); the draft is kept.
        {state.conflict ? " Enter a new version and save again: nothing was overwritten." : " Its issues are shown on the fields they name."}
      </p>
    );
    case "failed": return <FailureNotice error={state.error} action="The draft could not be saved; it is kept" />;
    case "startFailed": return <>
      <p className="foundry-note" role="note">Saved as <Link to={agentPath(state.saved.agentRef)}>{state.saved.agentRef}</Link>.</p>
      <FailureNotice error={state.error} action="The run could not be started" />
    </>;
  }
}

/** Every issue of the latest answer, listed with its path, so none is only on a field the author cannot see. */
function IssueList({ issues, current }: { readonly issues: readonly FoundryDraftIssue[]; readonly current: boolean }) {
  return (
    <section className="foundry-panel" aria-label="Issues">
      <h2>Issues</h2>
      {issues.length === 0 ? <p>{current ? "None." : "None so far."}</p> : (
        <ul className="foundry-issues">
          {issues.map(issue => <li key={`${issue.code}:${issue.path}`} data-issue-path={issue.path}><code>{issue.path}</code>: {issue.message} ({issue.code})</li>)}
        </ul>
      )}
      <FieldIssues path="" />
    </section>
  );
}

/** A model field: a choice from the provider list, or, when the list could not be read, its reason and the reference as text. */
function ModelField({ label, path, value, models, choices, none, onChange }: {
  readonly label: string; readonly path: string; readonly value: string; readonly models: Loaded<readonly string[]>;
  readonly choices: readonly Choice[]; readonly none: string; readonly onChange: (value: string) => void;
}) {
  if (models.state === "failed") {
    return <>
      <FailureNotice error={models.error} action="The model list could not be read" />
      <TextField label={`${label} (reference)`} path={path} value={value} onChange={onChange} />
    </>;
  }
  return <SelectField label={label} path={path} value={value} choices={choices} none={none} onChange={onChange}
    {...(models.state === "loading" ? { hint: "Loading the model list…" } : {})} />;
}

/** The draft's one change function, as panels receive it. */
type Change = (edit: (value: AgentDraft["request"]) => AgentDraft["request"]) => void;

/** The phase list: select, add and remove phases; edges whose `from` names no phase, so they can be removed. */
function PhaseList({ request, current, issues, onSelect, change }: {
  readonly request: AgentDraft["request"]; readonly current: number; readonly issues: readonly FoundryDraftIssue[];
  readonly onSelect: (index: number) => void; readonly change: Change;
}) {
  const [newPhase, setNewPhase] = useState("");
  const phases = phasesOf(request);
  const phaseIds = new Set(phases.map(phase => String(phase.id)));
  return (
    <section className="foundry-panel" aria-label="Phases">
      <h2>Phases</h2>
      <div className="foundry-field" data-pointer="/definition/phases">
        <ul className="foundry-list">
          {phases.map((phase, index) => {
            const path = pointer("definition", "phases", index);
            return (
              <li key={`${index}:${String(phase.id)}`} data-pointer={path}>
                <button type="button" className={index === current ? "foundry-link foundry-link-active" : "foundry-link"} onClick={() => onSelect(index)}>
                  {String(phase.id || "(no id)")}
                </button>
                {hasIssueUnder(issues, path) && <span className="foundry-issue-mark"> has issues</span>}
                <button type="button" disabled={phases.length === 1} onClick={() => change(value => removePhase(value, String(phase.id)))}>Remove</button>
                <FieldIssues path={path} />
              </li>
            );
          })}
        </ul>
        <FieldIssues path="/definition/phases" />
      </div>
      <form className="foundry-form" onSubmit={event => { event.preventDefault(); change(value => addPhase(value, newPhase.trim())); setNewPhase(""); }}>
        <label>New phase id <input value={newPhase} onChange={event => setNewPhase(event.target.value)} /></label>
        <button type="submit" disabled={!newPhase.trim()}>Add phase</button>
      </form>
      <div className="foundry-field" data-pointer="/definition/edges">
        {edgesOf(request).map((edge, index) => phaseIds.has(String(edge.from)) ? null : (
          <div key={index} className="foundry-field" data-pointer={pointer("definition", "edges", index)}>
            Edge from {String(edge.from)} (no such phase) to {String(edge.to)}{" "}
            <button type="button" onClick={() => change(value => removeAt(value, pointer("definition", "edges", index)))}>Remove edge</button>
            <FieldIssues path={pointer("definition", "edges", index)} />
          </div>
        ))}
        <FieldIssues path="/definition/edges" />
      </div>
    </section>
  );
}

/** The selected phase: its id, dependencies and edges, and one panel per stage of HLD 5.1. */
function PhaseEditor({ request, index, loop, modelChoices, models, promptChoices, toolChoices, toolsFailure, agentsFailure, change }: {
  readonly request: AgentDraft["request"]; readonly index: number; readonly loop: FoundryLoopView | undefined;
  readonly modelChoices: readonly Choice[]; readonly models: Loaded<readonly string[]>; readonly promptChoices: readonly Choice[];
  readonly toolChoices: readonly Choice[]; readonly toolsFailure: unknown; readonly agentsFailure: unknown; readonly change: Change;
}) {
  const phase = phasesOf(request)[index]!;
  const phaseId = String(phase.id);
  const at = (...segments: (string | number)[]) => pointer("definition", "phases", index, ...segments);
  const [rename, setRename] = useState(phaseId);
  useEffect(() => setRename(phaseId), [phaseId]);
  const others: Choice[] = phasesOf(request).filter((_item, other) => other !== index).map(item => ({ value: String(item.id), label: String(item.id) }));
  const leaving = edgesOf(request).map((edge, edgeIndex) => ({ edge, edgeIndex })).filter(({ edge }) => edge.from === phaseId);
  const promptRef = textAt(request, at("promptTemplateRef"));
  return (
    <section className="foundry-panel" aria-label={`Phase ${phaseId}`}>
      <h2>Phase {phaseId}</h2>
      <div className="foundry-field" data-pointer={at("id")}>
        <form className="foundry-form" onSubmit={event => { event.preventDefault(); change(value => renamePhase(value, phaseId, rename.trim())); }}>
          <label>Phase id <input value={rename} onChange={event => setRename(event.target.value)} /></label>
          <button type="submit" disabled={rename.trim() === phaseId}>Rename</button>
        </form>
        <FieldIssues path={at("id")} />
      </div>
      <CheckboxGroupField label="Runs after" path={at("dependencies")} selected={stringsAt(request, at("dependencies"))} choices={others}
        empty="No other phases." onToggle={(value, checked) => change(draft => toggleListValue(draft, at("dependencies"), value, checked))} />
      <fieldset className="foundry-fieldset">
        <legend>Conditional edges from {phaseId}</legend>
        {leaving.length === 0 && <p className="foundry-hint">None.</p>}
        {leaving.map(({ edge, edgeIndex }) => {
          const edgeAt = (field: string) => pointer("definition", "edges", edgeIndex, field);
          const when = getAt(edge, "/when/expression");
          return (
            <div key={edgeIndex} className="foundry-edge-row">
              <SelectField label="To" path={edgeAt("to")} value={String(edge.to ?? "")} choices={others} none="(choose a phase)"
                onChange={value => change(draft => setAt(draft, edgeAt("to"), value))} />
              <TextField label="When (expression; empty for always)" path={edgeAt("when")} value={typeof when === "string" ? when : ""}
                onChange={text => change(draft => text === "" ? setAt(draft, edgeAt("when"), null) : setAt(draft, edgeAt("when"), { expression: text }))} />
              <button type="button" onClick={() => change(draft => removeAt(draft, pointer("definition", "edges", edgeIndex)))}>Remove edge</button>
            </div>
          );
        })}
        <button type="button" disabled={others.length === 0}
          onClick={() => change(draft => setAt(draft, pointer("definition", "edges", edgesOf(draft).length), { from: phaseId, to: others[0]!.value, when: null }))}>
          Add edge
        </button>
      </fieldset>

      <StagePanel stage="input-policy" loop={loop}>
        <InputPolicies request={request} />
      </StagePanel>
      <StagePanel stage="build-context" loop={loop}>
        <SelectField label="Prompt template" path={at("promptTemplateRef")} value={promptRef} choices={promptChoices} none="(none)"
          hint="A prompt the agent brings, or a deployment prompt by its id (type it in the JSON panel)."
          onChange={value => change(draft => setTextField(draft, at("promptTemplateRef"), value))} />
        <TextField label="RAG query" path={at("ragQueryRef")} value={textAt(request, at("ragQueryRef"))}
          onChange={text => change(draft => setTextField(draft, at("ragQueryRef"), text))} />
        <TextField label="Skills (comma-separated)" path={at("skillRefs")} value={stringsAt(request, at("skillRefs")).join(", ")}
          onChange={text => change(draft => setAt(draft, at("skillRefs"), text.split(",").map(item => item.trim()).filter(Boolean)))} />
        <JsonField label="Input mapping" path={at("input")} value={getAt(request, at("input")) ?? {}}
          onChange={value => change(draft => setAt(draft, at("input"), value))} />
        <ContextPolicyField request={request} change={change} />
      </StagePanel>
      <StagePanel stage="reason" loop={loop}>
        <ModelField label="Model" path={at("modelRef")} none="The agent's default model" models={models} choices={modelChoices}
          value={textAt(request, at("modelRef"))} onChange={text => change(draft => setTextField(draft, at("modelRef"), text))} />
      </StagePanel>
      <StagePanel stage="tool-policy" loop={loop}>
        {toolsFailure !== undefined && <FailureNotice error={toolsFailure} action="The deployment's tools could not be listed" />}
        {agentsFailure !== undefined && <FailureNotice error={agentsFailure} action="Agents could not be listed as tools" />}
        <CheckboxGroupField label="Allowed tools" path={at("allowedToolRefs")} selected={stringsAt(request, at("allowedToolRefs"))}
          choices={toolChoices} empty="No tools are listed." onToggle={(value, checked) => change(draft => allowTool(draft, index, value, checked))} />
      </StagePanel>
      <StagePanel stage="tool-execution" loop={loop}>
        <p>The tools this agent brings are edited under "Tools the agent brings"; deployment tools run as the deployment configures them.</p>
      </StagePanel>
      <StagePanel stage="sanitise" loop={loop}>
        <p>The deployment's interceptors; nothing to set per agent.</p>
      </StagePanel>
      <StagePanel stage="output-validation" loop={loop}>
        <TextField label="Output schema" path={at("outputSchemaRef")} value={textAt(request, at("outputSchemaRef"))}
          onChange={text => change(draft => setTextField(draft, at("outputSchemaRef"), text))} />
        <TextField label="Semantic validator" path={at("semanticValidatorRef")} value={textAt(request, at("semanticValidatorRef"))}
          onChange={text => change(draft => setTextField(draft, at("semanticValidatorRef"), text))} />
        <p className="foundry-hint">Corrections are limited on the correction back edge.</p>
      </StagePanel>
      <StagePanel stage="budget" loop={loop}>
        <p className="foundry-hint">The run budget is the limit of the budget-stop back edge.</p>
      </StagePanel>
      <StagePanel stage="release" loop={loop}>
        <JsonField label="Output mapping" path={at("outputMapping")} value={getAt(request, at("outputMapping")) ?? {}}
          onChange={value => change(draft => setAt(draft, at("outputMapping"), value))} />
      </StagePanel>
      <StagePanel stage="safe-failure" loop={loop}>
        <p>Always present: every path ends in release or in a safe failure with its events.</p>
      </StagePanel>
    </section>
  );
}

/** One stage's panel: its name, Foundry's summary and availability from the last validated view, and its fields. */
function StagePanel({ stage, loop, children }: { readonly stage: string; readonly loop: FoundryLoopView | undefined; readonly children: ReactNode }) {
  const view = loop?.stages.find(item => item.id === stage);
  return (
    <fieldset className="foundry-fieldset foundry-stage" aria-label={`Stage ${stageLabel(stage)}`}>
      <legend>{stageLabel(stage)}</legend>
      {view && <p className="foundry-hint">Foundry: {view.summary}{view.available ? "" : `. Unavailable: ${view.unavailableReason ?? ""}`}</p>}
      {children}
    </fieldset>
  );
}

/**
 * The agent's context policy (`metadata.contextPolicy`, LLD 10.4), which every start requires: the token allocation and the two
 * retention flags, one field so Foundry's issue about it lands here.
 */
function ContextPolicyField({ request, change }: { readonly request: AgentDraft["request"]; readonly change: Change }) {
  const base = "/definition/metadata/contextPolicy";
  // Each flag is chosen explicitly: unset, yes or no. An unset flag is not "no"; Foundry says it must be chosen.
  const flag = (name: string) => { const value = getAt(request, `${base}/${name}`); return value === true ? "true" : value === false ? "false" : ""; };
  return (
    <fieldset className="foundry-fieldset" data-pointer={base}>
      <legend>Context policy (the whole agent)</legend>
      <label>Token allocation <input value={textAt(request, `${base}/tokenAllocation`)}
        onChange={event => change(draft => setNumberField(draft, `${base}/tokenAllocation`, event.target.value))} /></label>
      {(["retainToolResults", "retainProvenance"] as const).map(name => (
        <label key={name}>{name === "retainToolResults" ? "Keep tool results in context" : "Keep provenance in context"}
          <select value={flag(name)} onChange={event => change(draft => event.target.value === ""
            ? removeAt(draft, `${base}/${name}`) : setAt(draft, `${base}/${name}`, event.target.value === "true"))}>
            <option value="">(choose)</option>
            <option value="true">yes</option>
            <option value="false">no</option>
          </select>
        </label>
      ))}
      <FieldIssues path={base} />
    </fieldset>
  );
}

/** The input-policy stage (LLD 10.1): the draft's policies are shown and kept; choosing them waits for Foundry's listing. */
function InputPolicies({ request }: { readonly request: AgentDraft["request"] }) {
  const refs = stringsAt(request, "/definition/inputPolicyRefs");
  return (
    <div className="foundry-field" data-pointer="/definition/inputPolicyRefs">
      <p>{refs.length === 0 ? "No input policies." : `Input policies, in order: ${refs.join(", ")}.`}</p>
      <p className="foundry-hint">This Foundry does not list input policies, so none can be chosen here.</p>
      <FieldIssues path="/definition/inputPolicyRefs" />
    </div>
  );
}

/** The back-edge limits of shape version 1, each edited on its edge (LLD 10.4); an edge the view does not draw is "not taken". */
function BackEdges({ request, index, loop, change }: {
  readonly request: AgentDraft["request"]; readonly index: number; readonly loop: FoundryLoopView | undefined; readonly change: Change;
}) {
  const phase = phasesOf(request)[index];
  const at = (...segments: (string | number)[]) => pointer("definition", "phases", index, ...segments);
  const drawn = (id: BackEdgeId) => loop?.backEdges.find(edge => edge.id === id);
  const number = (label: string, path: string) => (
    <TextField key={path} label={label} path={path} value={textAt(request, path)} onChange={text => change(draft => setNumberField(draft, path, text))} />
  );
  const correctionAction = textAt(request, at("correctionPolicy", "exhaustionAction"));
  return (
    <section className="foundry-panel" aria-label="Back edges">
      <h2>Back edges{phase ? ` of phase ${String(phase.id)}` : ""}</h2>
      {BACK_EDGE_IDS.map(id => {
        const edge = drawn(id);
        return (
          <fieldset key={id} className="foundry-fieldset" aria-label={`Back edge ${id}`}>
            <legend>{id}</legend>
            <p className="foundry-hint">{edge ? `Drawn: ${limitText(edge.limit)}.` : loop ? "Not taken: its limit does not let the loop take it." : "Not yet validated."}</p>
            {id === "tool-round" && phase && number("Tool rounds (maxToolIterations)", at("maxToolIterations"))}
            {id === "correction" && phase && <>
              {number("Correction attempts (maxAttempts)", at("correctionPolicy", "maxAttempts"))}
              {number("Correction time in ms (maxDurationMillis)", at("correctionPolicy", "maxDurationMillis"))}
              <SelectField label="When corrections run out" path={at("correctionPolicy", "exhaustionAction")} value={correctionAction}
                choices={[{ value: "FAIL", label: "FAIL" }, { value: "ESCALATE", label: "ESCALATE" }]} none="(choose)"
                onChange={value => change(draft => setTextField(draft, at("correctionPolicy", "exhaustionAction"), value))} />
            </>}
            {id === "turn" && number("Turns (harness)", turnLimitPath(request))}
            {id === "budget-stop" && BUDGET_FIELDS.map(field => number(field, pointer("definition", "budgetPolicy", field)))}
          </fieldset>
        );
      })}
    </section>
  );
}

/** The prompts the agent brings, each written here as Markdown. */
function BroughtPrompts({ request, change }: { readonly request: AgentDraft["request"]; readonly change: Change }) {
  const [templateId, setTemplateId] = useState("");
  return (
    <section className="foundry-panel" aria-label="Prompts the agent brings">
      <h2>Prompts the agent brings</h2>
      {Object.entries(request.prompts).map(([id, text]) => (
        <div key={id}>
          <TextAreaField label={`Prompt ${id} (Markdown)`} path={pointer("prompts", id)} value={text}
            onChange={value => change(draft => setAt(draft, pointer("prompts", id), value))} />
          <button type="button" onClick={() => change(draft => dropPrompt(draft, id))}>Stop bringing {id}</button>
        </div>
      ))}
      <form className="foundry-form" onSubmit={event => { event.preventDefault(); change(draft => bringPrompt(draft, templateId.trim())); setTemplateId(""); }}>
        <label>New prompt id <input value={templateId} onChange={event => setTemplateId(event.target.value)} /></label>
        <button type="submit" disabled={!templateId.trim()}>Bring a prompt</button>
      </form>
    </section>
  );
}

/** The HTTP tools the agent brings: name, endpoint, method, timeout and protected service, as Foundry's create request takes them. */
function BroughtTools({ request, change }: { readonly request: AgentDraft["request"]; readonly change: Change }) {
  return (
    <section className="foundry-panel" aria-label="Tools the agent brings">
      <h2>Tools the agent brings</h2>
      {request.tools.length === 0 && <p>None.</p>}
      {request.tools.map((tool, index) => {
        const at = (field: string) => pointer("tools", index, field);
        return (
          <fieldset key={index} className="foundry-fieldset" data-pointer={pointer("tools", index)}>
            <legend>Tool {tool.name || index + 1}</legend>
            <TextField label="Name" path={at("name")} value={tool.name} onChange={text => change(draft => setAt(draft, at("name"), text))} />
            <TextField label="Endpoint" path={at("endpoint")} value={tool.endpoint} onChange={text => change(draft => setAt(draft, at("endpoint"), text))} />
            <TextField label="Method (default POST)" path={at("method")} value={tool.method ?? ""} onChange={text => change(draft => setTextField(draft, at("method"), text))} />
            <TextField label="Timeout in seconds (default 30)" path={at("timeoutSeconds")} value={tool.timeoutSeconds == null ? "" : String(tool.timeoutSeconds)}
              onChange={text => change(draft => setNumberField(draft, at("timeoutSeconds"), text))} />
            <TextField label="Protected service (needs identity in the contract)" path={at("protectedService")} value={tool.protectedService ?? ""}
              onChange={text => change(draft => setTextField(draft, at("protectedService"), text))} />
            <button type="button" onClick={() => change(draft => removeAt(draft, pointer("tools", index)))}>Remove tool</button>
            <FieldIssues path={pointer("tools", index)} />
          </fieldset>
        );
      })}
      <button type="button" onClick={() => change(draft => addBroughtTool(draft, { name: "", endpoint: "" }))}>Add a tool</button>
    </section>
  );
}

/** Agent-level settings: the declared tools (`toolRefs`) and the delegation bound agent tools need. */
function AgentSettings({ request, change }: { readonly request: AgentDraft["request"]; readonly change: Change }) {
  const declared = stringsAt(request, "/definition/toolRefs");
  return (
    <section className="foundry-panel" aria-label="Agent settings">
      <h2>Agent settings</h2>
      <h3>Declared tools</h3>
      {declared.length === 0 && <p>None.</p>}
      <ul className="foundry-list">
        {declared.map((toolRef, index) => (
          <li key={`${index}:${toolRef}`} data-pointer={pointer("definition", "toolRefs", index)}>
            {toolRef} <button type="button" onClick={() => change(draft => removeAt(draft, pointer("definition", "toolRefs", index)))}>Remove</button>
            <FieldIssues path={pointer("definition", "toolRefs", index)} />
          </li>
        ))}
      </ul>
      <TextField label="Delegation depth (delegationPolicy.maxDepth; needed with agent tools)" path="/definition/delegationPolicy"
        value={textAt(request, "/definition/delegationPolicy/maxDepth")}
        onChange={text => change(draft => text.trim() === "" ? removeAt(draft, "/definition/delegationPolicy") : setNumberField(draft, "/definition/delegationPolicy/maxDepth", text))} />
    </section>
  );
}
