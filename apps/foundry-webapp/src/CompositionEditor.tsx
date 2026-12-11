/**
 * The composition editor (LLD-foundry-configurator-and-console 11.4 and 12.4): a draft of Foundry's composition create
 * request, edited through the identity fields, the task list and the selected task, the pattern's own panel (the `ROUTER`
 * editor's classifier, branch conditions, `maxBranches` and `onNoRoute`; the `GRAPH` editor's edges; the `SUPERVISOR` panel's
 * workers, as Foundry's view lists them), the schemas and the whole definition as JSON. Every change is kept in the draft store and sent, debounced, to the validate route; the answer's issues
 * land on the fields they name, and a valid answer's view redraws the canvas. Save and Run post the draft to Foundry through
 * the save flow the agent editor shares. The editor holds no rules of its own: Foundry decides what is valid.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type {
  FoundryCompositionRequest,
  FoundryCompositionValidation,
  FoundryCompositionView,
  FoundryCreatedComposition,
  FoundryDraftIssue
} from "@unfurl/foundry-client";
import {
  addTask,
  classifierOf,
  conditionAt,
  listFromText,
  onNoRouteOf,
  patternOf,
  removeTask,
  renameTask,
  setClassifier,
  setConditionAt,
  setOnNoRoute,
  setSupervisorAgent,
  singleTaskReason,
  tasksOf,
  taskIds,
  type CompositionDraft,
  type TaskAgentChoice
} from "./compositionDraft.js";
import { edgesOf, getAt, hasIssueUnder, placeIssues, pointer, removeAt, setAt, setNumberField, setTextField, stringsAt, textAt } from "./draft.js";
import { IssueList, SaveStatus, ValidationStatus, parseRunInput, useSaveFlow } from "./draftEditing.js";
import type { DraftRepository } from "./draftStore.js";
import { FieldIssues, JsonField, PlacedIssues, SelectField, TextField, type Choice } from "./editorFields.js";
import { useFoundrySession } from "./FoundryContext.js";
import { useDraftValidation, type Loaded } from "./hooks.js";
import { FailureNotice } from "./parts.js";
import { agentPath, compositionPath, runPath } from "./paths.js";
import { CompositionCanvas } from "./screens/CompositionScreen.js";

/** Where the draft came from, as the header says it. */
export type CompositionOrigin = { readonly kind: "new" } | { readonly kind: "created" | "deployment"; readonly ref: string };

/** The failure policies Foundry's task definition takes (`CompositionFailurePolicy`); unset is Foundry's `FAIL_FAST`. */
const FAILURE_POLICIES: readonly Choice[] = ["FAIL_FAST", "CONTINUE_WITH_PARTIAL", "RETRY_TRANSIENT", "ESCALATE"].map(value => ({ value, label: value }));

/** The condition vocabulary Foundry evaluates (Foundry LLD 4.3), shown beside every condition field. */
export const CONDITION_HINT = "A reference such as tasks.classify.output.topic, or input.<path>, compared with == or != to a quoted string, "
  + "a number, true, false, null or another reference; a reference alone is true when it holds a value.";

/**
 * Every pointer the editor renders a field for (LLD 10.5 and 11.4), for the selected task: what `issueTarget` places issues
 * on. A test renders the editor and checks that its `data-pointer` fields are exactly these, so the two never drift.
 */
export function compositionTargets(request: FoundryCompositionRequest, selected: number): string[] {
  const targets = ["/definition", "/definition/id", "/definition/version", "/definition/tasks", "/definition/inputSchema", "/definition/outputSchema"];
  tasksOf(request).forEach((_task, index) => targets.push(pointer("definition", "tasks", index)));
  const task = tasksOf(request)[selected];
  if (task !== undefined) {
    ["id", "objectiveTemplate", "contextProjection", "toolScope", "permissionScope", "aggregationKey", "failurePolicy"]
      .forEach(field => targets.push(pointer("definition", "tasks", selected, field)));
    targets.push(pointer("definition", "tasks", selected, "target", "agentRef"));
  }
  const pattern = patternOf(request);
  if (pattern === "ROUTER" || pattern === "GRAPH") targets.push("/definition/edges");
  if (pattern === "ROUTER") {
    targets.push("/definition/routing", "/definition/routing/maxBranches", "/definition/routing/onNoRoute");
  }
  if (pattern === "ROUTER" || pattern === "GRAPH") {
    edgesOf(request).forEach((_edge, index) => {
      targets.push(pointer("definition", "edges", index), pointer("definition", "edges", index, "when"));
      if (pattern === "GRAPH") targets.push(pointer("definition", "edges", index, "from"), pointer("definition", "edges", index, "to"));
    });
  }
  return targets;
}

/**
 * The editor. `initial` is the draft to start from (restored from the store, a source, or a new composition); every change is
 * kept in `store`, and a saved draft is removed from it. While a save (or run) is in flight the draft is frozen (LLD 10.6).
 */
export function CompositionEditor({ initial, restoredAt, origin, store, agents, onDiscard }: {
  readonly initial: CompositionDraft; readonly restoredAt?: Date; readonly origin: CompositionOrigin;
  readonly store: DraftRepository<FoundryCompositionRequest>; readonly agents: Loaded<readonly TaskAgentChoice[]>; readonly onDiscard: () => void;
}) {
  const { client } = useFoundrySession();
  const navigate = useNavigate();
  const [draft, setDraft] = useState(initial);
  const [edited, setEdited] = useState(false);
  const [selected, setSelected] = useState(0);
  const [editError, setEditError] = useState<string>();
  const [runInput, setRunInput] = useState("{}");
  const [runInputProblem, setRunInputProblem] = useState<string>();
  const [lastView, setLastView] = useState<FoundryCompositionView>();
  const flow = useSaveFlow<FoundryCompositionRequest, FoundryCreatedComposition>(draft, candidate => client.createComposition(candidate), store.settle);
  const request = draft.request;
  const validation = useDraftValidation(request, (candidate: FoundryCompositionRequest) => client.validateComposition(candidate));

  // Keep every edit in the draft store (LLD 11.3); merely opening an editor keeps nothing.
  useEffect(() => { if (edited) store.keep(draft); }, [draft, edited, store]);
  // A valid answer's view is the canvas until a later valid answer replaces it.
  useEffect(() => { if (validation.answered?.answer.view) setLastView(validation.answered.answer.view); }, [validation.answered]);

  const tasks = tasksOf(request);
  const current = Math.min(selected, Math.max(tasks.length - 1, 0));
  const pattern = patternOf(request);
  const answer: FoundryCompositionValidation | undefined = validation.answered?.request === request ? validation.answered.answer : undefined;
  const validateFailure = validation.failed?.request === request ? validation.failed.error : undefined;
  const refusal = flow.state.state === "refused" && flow.state.request === request ? flow.state : undefined;
  const issues: readonly FoundryDraftIssue[] = refusal?.issues ?? answer?.issues ?? validation.answered?.answer.issues ?? [];
  const targets = useMemo(() => compositionTargets(request, current), [request, current]);
  const placed = useMemo(() => placeIssues(issues, targets), [issues, targets]);
  const canSave = answer?.valid === true && !validation.checking && !flow.busy;

  /** Applies one change to the draft; a change the model refuses is shown, and nothing changes. Refused while a save is in flight. */
  const change = (edit: (value: FoundryCompositionRequest) => FoundryCompositionRequest) => {
    if (flow.inFlight.current) return;
    try {
      const next = edit(request);
      setEditError(undefined);
      if (next === request) return;
      setDraft({ ...draft, request: next });
      setEdited(true);
      flow.edited();
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
    }
  };

  /** Saves the draft and opens the saved version, unless the author has left the editor. */
  const onSave = async () => {
    const created = await flow.save();
    if (created && flow.mounted.current) navigate(compositionPath(created.compositionRef));
  };

  /** Saves the draft, starts the saved version with the run input, and opens the run in the Console. */
  const onRun = async () => {
    const parsed = parseRunInput(runInput);
    if ("problem" in parsed) { setRunInputProblem(parsed.problem); return; }
    setRunInputProblem(undefined);
    const created = await flow.save();
    if (!created) return;
    try {
      const run = await client.startComposition(created.compositionRef, parsed.input);
      if (flow.mounted.current) navigate(runPath("composition", run.runId));
    } catch (error) {
      flow.startFailed(created, error);
    }
  };

  const agentChoices: readonly Choice[] = agents.state === "loaded" ? agents.value.map(agentChoice) : [];

  return (
    <PlacedIssues.Provider value={placed}>
      <div className="foundry-editor">
        <section className="foundry-panel" aria-label="Draft">
          <p>{origin.kind === "new" ? `A new ${pattern} composition.` : origin.kind === "deployment"
            ? <>Derived from deployment composition <Link to={compositionPath(origin.ref)}>{origin.ref}</Link>. Foundry refuses a deployment composition's identity: give this draft a new id or version.</>
            : <>Derived from <Link to={compositionPath(origin.ref)}>{origin.ref}</Link>. Saving makes a new version; the original is unchanged.</>}</p>
          {restoredAt && (
            <p className="foundry-note" role="note">
              Restored the draft kept in this browser tab ({restoredAt.toLocaleString()}). <button type="button" disabled={flow.busy} onClick={onDiscard}>Discard the draft</button>
            </p>
          )}
          <ValidationStatus checking={validation.checking} answer={answer} failure={validateFailure} />
          {editError && <p className="foundry-error" role="alert">{editError}</p>}
          <SaveStatus state={flow.state} savedLink={saved => <Link to={compositionPath(saved.compositionRef)}>{saved.compositionRef}</Link>} />
          <div className="foundry-actions">
            <button type="button" disabled={!canSave} onClick={() => { void onSave(); }}>Save</button>
            <label>Run input (JSON) <textarea rows={2} value={runInput} disabled={flow.busy} onChange={event => { setRunInput(event.target.value); setRunInputProblem(undefined); }} /></label>
            <button type="button" disabled={!canSave} onClick={() => { void onRun(); }}>Save and run</button>
          </div>
          {runInputProblem && <p className="foundry-error" role="alert">{runInputProblem}</p>}
        </section>

        <IssueList issues={issues} current={answer !== undefined || refusal !== undefined} />

        {/* Every field of the draft, disabled together while a save is in flight (LLD 10.6). */}
        <fieldset className="foundry-editor-fields" disabled={flow.busy} aria-busy={flow.busy}>
          <section className="foundry-panel" aria-label="Identity">
            <h2>Identity</h2>
            <TextField label="Id" path="/definition/id" value={textAt(request, "/definition/id")} onChange={text => change(value => setAt(value, "/definition/id", text))} />
            <TextField label="Version" path="/definition/version" value={textAt(request, "/definition/version")} placeholder="a new exact version, e.g. 1.1.0"
              onChange={text => change(value => setAt(value, "/definition/version", text))} />
            <p className="foundry-meta">Pattern: {pattern}. A different pattern is a new composition.</p>
          </section>

          {/* The canvas is CompositionCanvas's own "Canvas" region once a view exists; a placeholder region until then. */}
          {!lastView && (
            <section className="foundry-panel" aria-label="Canvas">
              <h2>Canvas</h2><p>The canvas appears once Foundry accepts the draft.</p>
            </section>
          )}
          {lastView && answer?.valid !== true && <p className="foundry-note" role="note">The canvas is as last validated: the current draft is not yet accepted.</p>}
          {lastView && <CompositionCanvas view={lastView} />}

          <TaskList request={request} current={current} issues={issues} agentRef={agentChoices[0]?.value ?? null} onSelect={setSelected} change={change} />
          {tasks[current] !== undefined && (
            <TaskEditor request={request} index={current} agents={agents} agentChoices={agentChoices} change={change} />
          )}
          {pattern === "ROUTER" && <RouterPanel request={request} change={change} />}
          {pattern === "GRAPH" && <EdgesPanel request={request} change={change} />}
          {pattern === "SUPERVISOR" && <SupervisorPanel request={request} view={lastView} accepted={answer?.valid === true} />}

          <section className="foundry-panel" aria-label="Schemas">
            <h2>Schemas</h2>
            <JsonField label="Input schema" path="/definition/inputSchema" value={getAt(request, "/definition/inputSchema") ?? {}}
              onChange={value => change(draft => setAt(draft, "/definition/inputSchema", value))} />
            <JsonField label="Output schema (the output gate)" path="/definition/outputSchema" value={getAt(request, "/definition/outputSchema") ?? {}}
              hint="The output gate validates the combined output: one entry per finished task, whose agent output is at <task>.terminal.output. Empty is no gate."
              onChange={value => change(draft => setAt(draft, "/definition/outputSchema", value))} />
          </section>

          <section className="foundry-panel" aria-label="Definition as JSON">
            <h2>The definition as JSON</h2>
            <JsonField label="Definition" path="/definition" rows={16} value={request.definition}
              hint="Settings without a panel (budgets, retry policies, metadata) are edited here. Applied when the field loses focus."
              onChange={value => change(previous => {
                if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("The definition must be a JSON object");
                return { ...previous, definition: value as Record<string, unknown> };
              })} />
          </section>
        </fieldset>
      </div>
    </PlacedIssues.Provider>
  );
}

/** The draft's one change function, as panels receive it. */
type Change = (edit: (value: FoundryCompositionRequest) => FoundryCompositionRequest) => void;

/**
 * A task agent as the agent field offers it (LLD 12.4): its reference, and the workers its agent tools name, so the author
 * sees which agents can supervise.
 */
export function agentChoice(agent: TaskAgentChoice): Choice {
  return { value: agent.ref, label: agent.workers.length > 0 ? `${agent.ref} (workers: ${agent.workers.join(", ")})` : agent.ref };
}

/** The task list: select, add and remove tasks; a `SINGLE` or `SUPERVISOR` draft has exactly its one task. */
function TaskList({ request, current, issues, agentRef, onSelect, change }: {
  readonly request: FoundryCompositionRequest; readonly current: number; readonly issues: readonly FoundryDraftIssue[];
  readonly agentRef: string | null; readonly onSelect: (index: number) => void; readonly change: Change;
}) {
  const [newTask, setNewTask] = useState("");
  const tasks = tasksOf(request);
  const single = singleTaskReason(patternOf(request));
  const classifier = patternOf(request) === "ROUTER" ? classifierOf(request) : null;
  return (
    <section className="foundry-panel" aria-label="Tasks">
      <h2>Tasks</h2>
      <div className="foundry-field" data-pointer="/definition/tasks">
        <ul className="foundry-list">
          {tasks.map((task, index) => {
            const path = pointer("definition", "tasks", index);
            return (
              <li key={`${index}:${String(task.id)}`} data-pointer={path}>
                <button type="button" className={index === current ? "foundry-link foundry-link-active" : "foundry-link"} onClick={() => onSelect(index)}>
                  {String(task.id || "(no id)")}
                </button>
                {task.id === classifier ? " (classifier)" : ""}
                {hasIssueUnder(issues, path) && <span className="foundry-issue-mark"> has issues</span>}
                <button type="button" disabled={tasks.length === 1} onClick={() => change(value => removeTask(value, String(task.id)))}>Remove</button>
                <FieldIssues path={path} />
              </li>
            );
          })}
        </ul>
        <FieldIssues path="/definition/tasks" />
      </div>
      {single !== null ? <p className="foundry-hint">{single}.</p> : (
        <form className="foundry-form" onSubmit={event => { event.preventDefault(); change(value => addTask(value, newTask.trim(), agentRef)); setNewTask(""); }}>
          <label>New task id <input value={newTask} onChange={event => setNewTask(event.target.value)} /></label>
          <button type="submit" disabled={!newTask.trim()}>{classifier !== null ? "Add branch" : "Add task"}</button>
        </form>
      )}
    </section>
  );
}

/**
 * The selected task: its id, agent, objective, projection, scopes, aggregation key and failure policy. A supervisor's agent
 * choice also refills both scopes with the chosen agent's agent tools ({@link setSupervisorAgent}, LLD 12.3).
 */
function TaskEditor({ request, index, agents, agentChoices, change }: {
  readonly request: FoundryCompositionRequest; readonly index: number; readonly agents: Loaded<readonly TaskAgentChoice[]>;
  readonly agentChoices: readonly Choice[]; readonly change: Change;
}) {
  const task = tasksOf(request)[index]!;
  const taskId = String(task.id);
  const at = (...segments: (string | number)[]) => pointer("definition", "tasks", index, ...segments);
  const [rename, setRename] = useState(taskId);
  useEffect(() => setRename(taskId), [taskId]);
  // A supervisor's agent choice also refills its scopes with that agent's agent tools (LLD 12.3).
  const supervised = patternOf(request) === "SUPERVISOR";
  return (
    <section className="foundry-panel" aria-label={`Task ${taskId}`}>
      <h2>Task {taskId}</h2>
      <div className="foundry-field" data-pointer={at("id")}>
        <form className="foundry-form" onSubmit={event => { event.preventDefault(); change(value => renameTask(value, taskId, rename.trim())); }}>
          <label>Task id <input value={rename} onChange={event => setRename(event.target.value)} /></label>
          <button type="submit" disabled={rename.trim() === taskId}>Rename</button>
        </form>
        <FieldIssues path={at("id")} />
      </div>
      {agents.state === "failed" && <>
        <FailureNotice error={agents.error} action="Agents could not be listed" />
        <TextField label="Agent (reference)" path={at("target", "agentRef")} value={textAt(request, at("target", "agentRef"))}
          onChange={text => change(draft => setAt(draft, at("target", "agentRef"), text))} />
      </>}
      {agents.state !== "failed" && (
        <SelectField label="Agent" path={at("target", "agentRef")} value={textAt(request, at("target", "agentRef"))} choices={agentChoices}
          none="(choose an agent)" {...(agents.state === "loading" ? { hint: "Loading the agents…" } : {})}
          onChange={value => change(draft => supervised && agents.state === "loaded" && value !== ""
            ? setSupervisorAgent(draft, value, agents.value) : setAt(draft, at("target", "agentRef"), value))} />
      )}
      <TextField label="Objective" path={at("objectiveTemplate")} value={textAt(request, at("objectiveTemplate"))}
        onChange={text => change(draft => setAt(draft, at("objectiveTemplate"), text))} />
      <JsonField label="Context projection (key: input.<path> or tasks.<id>.output.<path>)" path={at("contextProjection")}
        value={getAt(request, at("contextProjection")) ?? {}} onChange={value => change(draft => setAt(draft, at("contextProjection"), value))} />
      <TextField label="Tool scope (comma-separated)" path={at("toolScope")} value={stringsAt(request, at("toolScope")).join(", ")}
        onChange={text => change(draft => setAt(draft, at("toolScope"), listFromText(text)))} />
      <TextField label="Permission scope (comma-separated)" path={at("permissionScope")} value={stringsAt(request, at("permissionScope")).join(", ")}
        onChange={text => change(draft => setAt(draft, at("permissionScope"), listFromText(text)))} />
      <TextField label="Aggregation key (KEYED_OUTPUTS)" path={at("aggregationKey")} value={textAt(request, at("aggregationKey"))}
        onChange={text => change(draft => setTextField(draft, at("aggregationKey"), text))} />
      <SelectField label="Failure policy" path={at("failurePolicy")} value={textAt(request, at("failurePolicy"))} choices={FAILURE_POLICIES}
        none="(Foundry's default, FAIL_FAST)" onChange={value => change(draft => setTextField(draft, at("failurePolicy"), value))} />
    </section>
  );
}

/** Where a supervisor's workers are changed (LLD 12.4): they are its agent's agent tools, edited on that agent. */
export const WORKERS_ARE_AGENT_TOOLS = "Workers are the supervisor agent's agent tools: change them on that agent.";

/**
 * The `SUPERVISOR` panel (LLD 12.4): the workers Foundry's last accepted view lists (`workers`), each linked to its agent,
 * and where they are changed, linked to the supervisor task's agent. Nothing is derived here: until Foundry accepts the draft
 * no workers are listed, and Foundry's `SUPERVISOR_WITHOUT_WORKERS` stands on the task's agent field.
 */
function SupervisorPanel({ request, view, accepted }: {
  readonly request: FoundryCompositionRequest; readonly view: FoundryCompositionView | undefined; readonly accepted: boolean;
}) {
  const supervisor = textAt(request, pointer("definition", "tasks", 0, "target", "agentRef"));
  const workers = view?.pattern === "SUPERVISOR" ? view.workers : [];
  return (
    <section className="foundry-panel" aria-label="Supervisor">
      <h2>Supervisor</h2>
      <p>{WORKERS_ARE_AGENT_TOOLS}{supervisor !== "" && <> The supervisor is <Link to={agentPath(supervisor)}>{supervisor}</Link>.</>}</p>
      {workers.length === 0
        ? <p className="foundry-note" role="note">No workers are listed: Foundry lists them once it accepts the draft, and refuses a supervisor whose agent declares no agent tool (SUPERVISOR_WITHOUT_WORKERS).</p>
        : <>
          {!accepted && <p className="foundry-note" role="note">The workers are as last validated: the current draft is not yet accepted.</p>}
          <table className="foundry-table">
            <caption>Workers</caption>
            <thead><tr><th scope="col">Worker</th><th scope="col">Of task</th></tr></thead>
            <tbody>
              {workers.map(worker => (
                <tr key={`${worker.supervisorTaskId}:${worker.agentRef}`}>
                  <th scope="row"><Link to={agentPath(worker.agentRef)}>{worker.agentRef}</Link></th>
                  <td>{worker.supervisorTaskId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>}
    </section>
  );
}

/**
 * The `ROUTER` editor (LLD 11.4): the classifier, each branch's condition on its edge, `maxBranches`, and `onNoRoute`, chosen
 * explicitly ("(choose)" until the author picks `FAIL` or a fallback branch, whose edge then has no condition).
 */
function RouterPanel({ request, change }: { readonly request: FoundryCompositionRequest; readonly change: Change }) {
  const classifier = classifierOf(request);
  const onNoRoute = onNoRouteOf(request);
  const branches = taskIds(request).filter(id => id !== classifier);
  const edges = edgesOf(request);
  const onNoRouteChoices: Choice[] = [{ value: "FAIL", label: "FAIL: the run fails" },
    ...branches.map(id => ({ value: id, label: `${id}: the fallback branch runs` }))];
  return (
    <section className="foundry-panel" aria-label="Router">
      <h2>Router</h2>
      <div className="foundry-field" data-pointer="/definition/routing">
        <SelectField label="Classifier" path="/definition/edges" value={classifier ?? ""} none="(no single classifier)"
          choices={taskIds(request).map(id => ({ value: id, label: id }))}
          hint="The task that runs first; every other task is a branch reached from it."
          onChange={value => { if (value !== "") change(draft => setClassifier(draft, value)); }} />
        <fieldset className="foundry-fieldset">
          <legend>Branches</legend>
          {edges.length === 0 && <p className="foundry-hint">None.</p>}
          {edges.map((edge, index) => {
            const to = String(edge.to);
            const path = pointer("definition", "edges", index);
            return (
              <div key={index} className="foundry-field" data-pointer={path}>
                {to === onNoRoute
                  ? <p data-pointer={pointer("definition", "edges", index, "when")}>Branch {to} is the fallback: it runs only when no branch matched.
                      <FieldIssues path={pointer("definition", "edges", index, "when")} /></p>
                  : <TextField label={`Branch ${to}: when`} path={pointer("definition", "edges", index, "when")} value={conditionAt(request, index)}
                      hint={CONDITION_HINT} onChange={text => change(draft => setConditionAt(draft, index, text))} />}
                <FieldIssues path={path} />
              </div>
            );
          })}
        </fieldset>
        <TextField label="Most branches that may run (maxBranches)" path="/definition/routing/maxBranches"
          value={textAt(request, "/definition/routing/maxBranches")}
          onChange={text => change(draft => setNumberField(draft, "/definition/routing/maxBranches", text))} />
        <SelectField label="When no branch matches (onNoRoute)" path="/definition/routing/onNoRoute" value={onNoRoute} none="(choose)"
          choices={onNoRouteChoices} onChange={value => change(draft => setOnNoRoute(draft, value))} />
        <FieldIssues path="/definition/routing" />
      </div>
    </section>
  );
}

/** The `GRAPH` editor's edges: from, to and an optional condition, added and removed. */
function EdgesPanel({ request, change }: { readonly request: FoundryCompositionRequest; readonly change: Change }) {
  const ids = taskIds(request);
  const choices: Choice[] = ids.map(id => ({ value: id, label: id }));
  return (
    <section className="foundry-panel" aria-label="Edges">
      <h2>Edges</h2>
      <div className="foundry-field" data-pointer="/definition/edges">
        {edgesOf(request).length === 0 && <p className="foundry-hint">None: every task runs from the start.</p>}
        {edgesOf(request).map((edge, index) => {
          const at = (field: string) => pointer("definition", "edges", index, field);
          return (
            <div key={index} className="foundry-edge-row" data-pointer={pointer("definition", "edges", index)}>
              <SelectField label="From" path={at("from")} value={String(edge.from ?? "")} choices={choices} none="(choose a task)"
                onChange={value => change(draft => setAt(draft, at("from"), value))} />
              <SelectField label="To" path={at("to")} value={String(edge.to ?? "")} choices={choices} none="(choose a task)"
                onChange={value => change(draft => setAt(draft, at("to"), value))} />
              <TextField label="When (empty for always)" path={at("when")} value={conditionAt(request, index)} hint={CONDITION_HINT}
                onChange={text => change(draft => setConditionAt(draft, index, text))} />
              <button type="button" onClick={() => change(draft => removeAt(draft, pointer("definition", "edges", index)))}>Remove edge</button>
              <FieldIssues path={pointer("definition", "edges", index)} />
            </div>
          );
        })}
        <button type="button" disabled={ids.length < 2}
          onClick={() => change(draft => setAt(draft, pointer("definition", "edges", edgesOf(draft).length), { from: ids[0]!, to: ids[1]!, when: null }))}>
          Add edge
        </button>
        <FieldIssues path="/definition/edges" />
      </div>
    </section>
  );
}
