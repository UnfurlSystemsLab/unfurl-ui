import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FoundryAgentSummary, FoundryCompositionRequest, FoundryCompositionSource, FoundryProfile } from "@unfurl/foundry-client";
import {
  BASE_PATTERNS,
  EDITABLE_PATTERNS,
  addTask,
  classifierOf,
  conditionAt,
  defaultTaskAgent,
  draftFromCompositionSource,
  newCompositionRequest,
  offeredPatterns,
  onNoRouteOf,
  removeTask,
  renameReferences,
  renameTask,
  setClassifier,
  setConditionAt,
  setOnNoRoute,
  setSupervisorAgent,
  taskAgentChoices,
  taskIds
} from "./compositionDraft.js";
import { edgesOf, getAt, setAt } from "./draft.js";
import { AGENT_DRAFTS, COMPOSITION_DRAFTS, createDraftRepository, createDraftStore, draftSlotKey, newCompositionSlot } from "./draftStore.js";
import { memoryStorage, recorded, recordedBody } from "./testSupport.js";

/** The recorded triage router (classify, then accept or escalate), as the request that created it. */
function triage(): FoundryCompositionRequest {
  return structuredClone(recorded("slice4:secured.create").request.body) as FoundryCompositionRequest;
}

describe("new compositions (LLD 11.3)", () => {
  it("starts a new router exactly as the request recorded from Foundry, with neither maxBranches nor onNoRoute chosen", () => {
    const request = newCompositionRequest("ROUTER", "air-agent@1.0.0");
    assert.deepEqual(request, recorded("slice4:secured.validate.newRouter").request.body);
    assert.deepEqual(getAt(request, "/definition/routing"), {});
    assert.equal(onNoRouteOf(request), "");
    assert.equal(classifierOf(request), "classify");
  });

  it("starts SINGLE and GRAPH with one task, and leaves the agent empty when none is listed", () => {
    for (const pattern of ["SINGLE", "GRAPH"] as const) {
      const request = newCompositionRequest(pattern, null);
      assert.deepEqual(taskIds(request), ["main"], pattern);
      assert.deepEqual(edgesOf(request), [], pattern);
      assert.equal(getAt(request, "/definition/tasks/0/target/agentRef"), "", pattern);
      assert.equal(getAt(request, "/definition/routing"), undefined, pattern);
      assert.deepEqual(getAt(request, "/definition/outputSchema"), {}, `${pattern}: no output gate`);
    }
  });

  it("derives a draft from a recorded source with the version cleared and everything else kept", () => {
    const source = recordedBody<FoundryCompositionSource>("slice4:secured.compositionSource.created");
    const draft = draftFromCompositionSource(source);
    assert.equal(draft.sourceRef, "triage@1.0.0");
    assert.deepEqual(draft.request.definition, { ...source.definition, version: "" });
  });
});

describe("new supervisors (LLD 12.1 and 12.3)", () => {
  it("starts a new SUPERVISOR exactly as the request recorded from Foundry: one task, no edges, its workers in both scopes", () => {
    const choices = taskAgentChoices(recordedBody<FoundryAgentSummary[]>("slice5:secured.agents"));
    const request = newCompositionRequest("SUPERVISOR", "desk-lead@1.0.0", choices);
    assert.deepEqual({ definition: { ...request.definition, id: "desk" } }, recorded("slice5:secured.validate.supervisor").request.body);
    assert.deepEqual(taskIds(request), ["supervise"]);
    assert.deepEqual(edgesOf(request), []);
  });

  it("starts a supervisor with the first listed agent that has workers, else the first listed agent", () => {
    const choices = taskAgentChoices(recordedBody<FoundryAgentSummary[]>("slice5:secured.agents"));
    assert.deepEqual(choices.find(choice => choice.ref === "desk-lead@1.0.0")?.workers, ["air-agent@1.0.0"]);
    assert.deepEqual(choices.find(choice => choice.ref === "air-agent@1.0.0")?.workers, []);
    const first = choices.find(choice => choice.workers.length > 0)!.ref;
    assert.equal(defaultTaskAgent("SUPERVISOR", choices), first);
    assert.equal(defaultTaskAgent("ROUTER", choices), choices[0]!.ref);
    assert.equal(defaultTaskAgent("SUPERVISOR", choices.filter(choice => choice.workers.length === 0)), choices.filter(choice => choice.workers.length === 0)[0]!.ref);
    assert.equal(defaultTaskAgent("SUPERVISOR", []), null);
  });

  it("offers SUPERVISOR only on a Foundry that serves continue-worker (slice 5), and wave 4's patterns otherwise", () => {
    assert.deepEqual(offeredPatterns(recordedBody<FoundryProfile>("slice5:secured.profile")), EDITABLE_PATTERNS);
    assert.deepEqual(offeredPatterns(recordedBody<FoundryProfile>("slice5:open.profile")), EDITABLE_PATTERNS);
    assert.deepEqual(offeredPatterns(recordedBody<FoundryProfile>("slice4:secured.profile")), BASE_PATTERNS);
    assert.deepEqual(offeredPatterns(undefined), BASE_PATTERNS);
  });

  it("refills both scopes on another agent: the old agent's tools go, the new one's come, the author's other entries stay", () => {
    const choices = [{ ref: "lead@1", workers: ["writer@1", "checker@1"] }, { ref: "other@1", workers: ["checker@1", "reader@2"] },
      { ref: "plain@1", workers: [] }];
    const request = newCompositionRequest("SUPERVISOR", "lead@1", choices);
    assert.deepEqual(getAt(request, "/definition/tasks/0/toolScope"), ["agent:writer@1", "agent:checker@1"]);
    const edited = setAt(request, "/definition/tasks/0/permissionScope", ["lookup", "agent:writer@1", "agent:checker@1"]);
    const other = setSupervisorAgent(edited, "other@1", choices);
    assert.equal(getAt(other, "/definition/tasks/0/target/agentRef"), "other@1");
    assert.deepEqual(getAt(other, "/definition/tasks/0/toolScope"), ["agent:checker@1", "agent:reader@2"]);
    assert.deepEqual(getAt(other, "/definition/tasks/0/permissionScope"), ["lookup", "agent:checker@1", "agent:reader@2"]);
    assert.deepEqual(getAt(setSupervisorAgent(other, "plain@1", choices), "/definition/tasks/0/permissionScope"), ["lookup"]);
    // An agent the list does not hold changes only the agent: its workers are unknown, so Foundry judges the scopes.
    const typed = setSupervisorAgent(other, "typed@1", choices);
    assert.equal(getAt(typed, "/definition/tasks/0/target/agentRef"), "typed@1");
    assert.deepEqual(getAt(typed, "/definition/tasks/0/toolScope"), ["agent:checker@1", "agent:reader@2"]);
    assert.deepEqual(getAt(newCompositionRequest("SUPERVISOR", null), "/definition/tasks/0/toolScope"), []);
  });

  it("refuses a second task in a supervisor, whose workers are its agent's agent tools", () => {
    assert.throws(() => addTask(newCompositionRequest("SUPERVISOR", null), "second", null),
      /A SUPERVISOR composition has exactly its one task; its workers are its agent's agent tools/);
  });
});

describe("editing tasks", () => {
  it("renames a task and every reference to it: edges, onNoRoute, projections and conditions", () => {
    let request = setOnNoRoute(triage(), "escalate");
    request = { definition: { ...request.definition, tasks: [...(request.definition.tasks as object[]).slice(0, 2),
      { ...(request.definition.tasks as Record<string, unknown>[])[2], contextProjection: { topic: "tasks.classify.output.topic" } }] } };
    const renamed = renameTask(renameTask(request, "classify", "sort"), "escalate", "human");
    assert.deepEqual(taskIds(renamed), ["sort", "accept", "human"]);
    assert.deepEqual(edgesOf(renamed).map(edge => `${String(edge.from)}->${String(edge.to)}`), ["sort->accept", "sort->human"]);
    assert.equal(conditionAt(renamed, 0), "tasks.sort.output.assistantMessage == 'air-gapped'");
    assert.equal(onNoRouteOf(renamed), "human");
    assert.deepEqual(getAt(renamed, "/definition/tasks/2/contextProjection"), { topic: "tasks.sort.output.topic" });
    assert.throws(() => renameTask(renamed, "sort", "accept"), /Task accept already exists/);
  });

  it("renames whole references only, never another task whose id starts the same way", () => {
    assert.equal(renameReferences("tasks.a.output.x == tasks.ab.output.y", "a", "z"), "tasks.z.output.x == tasks.ab.output.y");
    assert.equal(renameReferences("tasks.a.outputs", "a", "z"), "tasks.a.outputs");
    assert.equal(renameReferences("xtasks.a.output", "a", "z"), "xtasks.a.output");
  });

  it("adds a router branch joined from the classifier without a condition, and refuses a second SINGLE task or a used id", () => {
    const added = addTask(triage(), "review", "air-agent@1.0.0");
    assert.deepEqual(edgesOf(added).at(-1), { from: "classify", to: "review", when: null });
    assert.throws(() => addTask(added, "review", null), /Task review already exists/);
    assert.throws(() => addTask(newCompositionRequest("SINGLE", null), "second", null), /exactly its one task/);
    const graph = addTask(newCompositionRequest("GRAPH", null), "second", null);
    assert.deepEqual(edgesOf(graph), [], "a GRAPH task is added without an edge");
  });

  it("removes a task with its edges and clears an onNoRoute that named it, leaving references for Foundry to name", () => {
    const removed = removeTask(setOnNoRoute(triage(), "escalate"), "escalate");
    assert.deepEqual(taskIds(removed), ["classify", "accept"]);
    assert.equal(edgesOf(removed).length, 1);
    assert.equal(getAt(removed, "/definition/routing/onNoRoute"), undefined);
    assert.equal(getAt(removed, "/definition/routing/maxBranches"), 1);
  });
});

describe("the ROUTER editor's changes", () => {
  it("makes a chosen fallback lose its condition, and gives it back an empty one when FAIL is chosen", () => {
    const fallback = setOnNoRoute(triage(), "escalate");
    assert.equal(getAt(fallback, "/definition/edges/1/when"), null);
    assert.equal(onNoRouteOf(fallback), "escalate");
    const failing = setOnNoRoute(fallback, "FAIL");
    assert.deepEqual(getAt(failing, "/definition/edges/1/when"), { expression: "" });
    assert.equal(onNoRouteOf(failing), "FAIL");
    const unchosen = setOnNoRoute(failing, "");
    assert.equal(getAt(unchosen, "/definition/routing/onNoRoute"), undefined);
  });

  it("re-points every branch edge at a new classifier, keeping each branch's condition", () => {
    const changed = setClassifier(triage(), "accept");
    assert.equal(classifierOf(changed), "accept");
    assert.deepEqual(edgesOf(changed).map(edge => `${String(edge.from)}->${String(edge.to)}:${JSON.stringify(edge.when)}`), [
      "accept->classify:null",
      "accept->escalate:{\"expression\":\"tasks.classify.output.assistantMessage != 'air-gapped'\"}"
    ]);
  });

  it("keeps a blank router condition for Foundry to ask for, and removes a blank GRAPH condition", () => {
    assert.deepEqual(getAt(setConditionAt(triage(), 0, ""), "/definition/edges/0/when"), { expression: "" });
    const graph: FoundryCompositionRequest = { definition: { pattern: "GRAPH", tasks: [{ id: "a" }, { id: "b" }],
      edges: [{ from: "a", to: "b", when: { expression: "input.go" } }] } };
    assert.equal(getAt(setConditionAt(graph, 0, ""), "/definition/edges/0/when"), null);
  });
});

describe("the draft store, for two kinds", () => {
  it("never lets an agent draft and a composition draft of the same source meet", () => {
    const storage = memoryStorage();
    const compositions = createDraftRepository(storage, "tenant-air", COMPOSITION_DRAFTS);
    const agents = createDraftStore(storage, "tenant-air");
    compositions.keep({ sourceRef: "shared@1.0.0", request: triage() });
    assert.equal(agents.load("shared@1.0.0"), undefined, "a composition draft is not an agent draft");
    assert.deepEqual([...storage.entries.keys()], ["unfurl.foundry.composition-draft:tenant-air:shared@1.0.0"]);
    assert.notEqual(draftSlotKey(AGENT_DRAFTS, "tenant-air", "shared@1.0.0"), draftSlotKey(COMPOSITION_DRAFTS, "tenant-air", "shared@1.0.0"));
    assert.deepEqual(compositions.load("shared@1.0.0")?.draft.request, triage());
  });

  it("keeps a new router and a new graph as separate drafts, and drops one kept in the wrong slot", () => {
    const storage = memoryStorage();
    const compositions = createDraftRepository(storage, "tenant-air", COMPOSITION_DRAFTS);
    const router = newCompositionRequest("ROUTER", "air-agent@1.0.0");
    const graph = newCompositionRequest("GRAPH", "air-agent@1.0.0");
    compositions.keep({ sourceRef: null, request: router });
    compositions.keep({ sourceRef: null, request: graph });
    assert.deepEqual(compositions.load(newCompositionSlot("ROUTER"))?.draft.request, router);
    assert.deepEqual(compositions.load(newCompositionSlot("GRAPH"))?.draft.request, graph);
    // A graph stored under the router's slot is not the router's draft: it is removed rather than restored there.
    storage.setItem(draftSlotKey(COMPOSITION_DRAFTS, "tenant-air", "new:ROUTER"),
      JSON.stringify({ sourceRef: null, request: graph, updatedAt: "2026-12-10T10:00:00.000Z" }));
    assert.equal(compositions.load(newCompositionSlot("ROUTER")), undefined);
    assert.equal(storage.getItem(draftSlotKey(COMPOSITION_DRAFTS, "tenant-air", "new:ROUTER")), null);
  });
});
