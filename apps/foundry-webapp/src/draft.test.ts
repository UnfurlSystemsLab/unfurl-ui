import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FoundryAgentRequest, FoundryAgentSource } from "@unfurl/foundry-client";
import {
  addPhase,
  allowTool,
  bringPrompt,
  draftFromSource,
  getAt,
  hasIssueUnder,
  issueTarget,
  newAgentRequest,
  parsePointer,
  placeIssues,
  pointer,
  removeAt,
  removePhase,
  renamePhase,
  setAt,
  setNumberField,
  turnLimitPath
} from "./draft.js";
import { createDraftStore, draftKey } from "./draftStore.js";
import { memoryStorage, recordedBody } from "./testSupport.js";

/** A two-phase request with an edge, a key the editor has no panel for, and declared prompts. */
function twoPhases(): FoundryAgentRequest {
  return {
    definition: {
      id: "writer", version: "1.0.0",
      metadata: { promptTemplateRefs: ["plan", "write"], contextPolicy: { tokenAllocation: 8192 }, custom: { keep: true } },
      phases: [
        { id: "plan", promptTemplateRef: "plan", allowedToolRefs: [], dependencies: [], maxToolIterations: 1 },
        { id: "write", promptTemplateRef: "write", allowedToolRefs: [], dependencies: ["plan"], maxToolIterations: 1 }
      ],
      edges: [{ from: "plan", to: "write", when: { expression: "$.ready" } }],
      toolRefs: []
    },
    prompts: { plan: "You plan.", write: "You write." },
    tools: []
  };
}

describe("JSON Pointers", () => {
  it("escapes and parses segments as RFC 6901 says", () => {
    assert.equal(pointer("prompts", "a/b~c"), "/prompts/a~1b~0c");
    assert.deepEqual(parsePointer("/prompts/a~1b~0c"), ["prompts", "a/b~c"]);
    assert.deepEqual(parsePointer(""), []);
    assert.throws(() => parsePointer("prompts"), /not a JSON Pointer/);
  });

  it("sets and removes values without changing the original, keeping keys the editor does not know", () => {
    const original = twoPhases();
    const changed = setAt(original, "/definition/phases/1/modelRef", "air-primary");
    assert.equal(getAt(changed, "/definition/phases/1/modelRef"), "air-primary");
    assert.equal(getAt(original, "/definition/phases/1/modelRef"), undefined);
    assert.deepEqual(getAt(changed, "/definition/metadata/custom"), { keep: true });
    assert.equal(getAt(changed, "/definition/phases/0"), getAt(original, "/definition/phases/0"), "off-path values are shared");
    const created = setAt(original, "/definition/budgetPolicy/maxBudgetUsd", 2);
    assert.deepEqual(getAt(created, "/definition/budgetPolicy"), { maxBudgetUsd: 2 });
    const removed = removeAt(changed, "/definition/edges/0");
    assert.deepEqual(getAt(removed, "/definition/edges"), []);
    assert.equal(removeAt(original, "/definition/nothing/here"), original, "a missing path changes nothing");
  });

  it("keeps a number field's unreadable text for Foundry to name, and removes a blank one", () => {
    const request = twoPhases();
    assert.equal(getAt(setNumberField(request, "/definition/phases/0/maxToolIterations", "3"), "/definition/phases/0/maxToolIterations"), 3);
    assert.equal(getAt(setNumberField(request, "/definition/phases/0/maxToolIterations", "many"), "/definition/phases/0/maxToolIterations"), "many");
    assert.equal(getAt(setNumberField(request, "/definition/phases/0/maxToolIterations", " "), "/definition/phases/0/maxToolIterations"), undefined);
  });
});

describe("phase editing", () => {
  it("renames a phase and every reference to it", () => {
    const renamed = renamePhase(twoPhases(), "plan", "outline");
    assert.deepEqual(getAt(renamed, "/definition/phases/0/id"), "outline");
    assert.deepEqual(getAt(renamed, "/definition/phases/1/dependencies"), ["outline"]);
    assert.deepEqual(getAt(renamed, "/definition/edges/0"), { from: "outline", to: "write", when: { expression: "$.ready" } });
    assert.throws(() => renamePhase(twoPhases(), "plan", "write"), /already exists/);
  });

  it("removes a phase with its dependencies and edges, and adds one with its own declared prompt", () => {
    const removed = removePhase(twoPhases(), "plan");
    assert.deepEqual((getAt(removed, "/definition/phases") as unknown[]).length, 1);
    assert.deepEqual(getAt(removed, "/definition/phases/0/dependencies"), []);
    assert.deepEqual(getAt(removed, "/definition/edges"), []);
    const added = addPhase(twoPhases(), "review");
    assert.equal(getAt(added, "/definition/phases/2/promptTemplateRef"), "review");
    assert.equal(added.prompts.review, "");
    assert.deepEqual(getAt(added, "/definition/metadata/promptTemplateRefs"), ["plan", "write", "review"]);
    assert.throws(() => addPhase(twoPhases(), "plan"), /already exists/);
    assert.equal(bringPrompt(twoPhases(), "plan").prompts.plan, "You plan.", "a brought prompt is kept as it is");
  });

  it("keeps the declared tools in step with the tools phases allow", () => {
    const allowed = allowTool(twoPhases(), 0, "agent:researcher@1.0.0", true);
    assert.deepEqual(getAt(allowed, "/definition/phases/0/allowedToolRefs"), ["agent:researcher@1.0.0"]);
    assert.deepEqual(getAt(allowed, "/definition/toolRefs"), ["agent:researcher@1.0.0"]);
    const twice = allowTool(allowed, 1, "agent:researcher@1.0.0", true);
    const once = allowTool(twice, 0, "agent:researcher@1.0.0", false);
    assert.deepEqual(getAt(once, "/definition/toolRefs"), ["agent:researcher@1.0.0"], "still allowed by phase 1");
    assert.deepEqual(getAt(allowTool(once, 1, "agent:researcher@1.0.0", false), "/definition/toolRefs"), []);
  });

  it("edits the turn limit where the draft already spells it, else at Foundry's canonical spelling", () => {
    assert.equal(turnLimitPath(twoPhases()), "/definition/metadata/mode_policies/harness/max_turns_default");
    const camel = setAt(twoPhases(), "/definition/metadata/modePolicies", { harness: { maxTurnsDefault: 4 } });
    assert.equal(turnLimitPath(camel), "/definition/metadata/modePolicies/harness/maxTurnsDefault");
  });
});

describe("drafts from Foundry", () => {
  it("starts a new agent with no id and no context policy, for Foundry to name what is missing", () => {
    const request = newAgentRequest("air-primary");
    assert.equal(getAt(request, "/definition/id"), "");
    assert.equal(getAt(request, "/definition/defaultModelRef"), "air-primary");
    assert.equal(getAt(request, "/definition/metadata/contextPolicy"), undefined);
    // The recorded answer for exactly this request: Foundry names each missing setting at its element.
    const answer = recordedBody<{ issues: { code: string; path: string }[] }>("slice3:secured.validate.newAgent");
    assert.deepEqual(answer.issues.map(issue => issue.path).sort(),
      ["/definition/id", "/definition/metadata/contextPolicy", "/prompts/main"].sort());
  });

  it("derives a draft from a recorded source with the version cleared and everything else kept", () => {
    const source = recordedBody<FoundryAgentSource>("slice3:secured.agentSource.created");
    const draft = draftFromSource(source);
    assert.equal(draft.sourceRef, "answerer@1.0.0");
    assert.equal(getAt(draft.request, "/definition/version"), "");
    assert.equal(getAt(draft.request, "/definition/id"), "answerer");
    assert.deepEqual(draft.request.prompts, source.prompts);
    assert.equal(getAt(draft.request, "/definition/metadata/foundryCreated"), undefined, "Foundry's reserved metadata is not in a source");
  });
});

describe("issue placement", () => {
  const targets = ["/definition", "/definition/phases/0", "/definition/phases/0/dependencies", "/tools/0/endpoint", "/prompts/a~1b"];

  it("places an issue on the field with the longest matching pointer, segment by segment", () => {
    assert.equal(issueTarget("/definition/phases/0/dependencies/1", targets), "/definition/phases/0/dependencies");
    assert.equal(issueTarget("/definition/phases/0/modelRef", targets), "/definition/phases/0");
    assert.equal(issueTarget("/definition/phases/01", targets), "/definition", "segments match whole, not as text prefixes");
    assert.equal(issueTarget("/tools/0/endpoint", targets), "/tools/0/endpoint");
    assert.equal(issueTarget("/prompts/a~1b", targets), "/prompts/a~1b");
    assert.equal(issueTarget("/tools/1/name", targets), null, "unclaimed issues belong to the draft as a whole");
    assert.equal(issueTarget("not a pointer", targets), null);
  });

  it("groups the recorded issues by field and marks the elements holding them", () => {
    const answer = recordedBody<{ issues: { code: string; path: string; message: string }[] }>("slice3:secured.validate.issues");
    const placed = placeIssues(answer.issues, ["/definition/phases/0/dependencies", "/tools/0/endpoint", "/prompts/answer", "/definition/inputPolicyRefs"]);
    assert.deepEqual([...placed.keys()].sort(), ["/definition/inputPolicyRefs", "/definition/phases/0/dependencies", "/prompts/answer", "/tools/0/endpoint"]);
    assert.ok(hasIssueUnder(answer.issues, "/definition/phases/0"));
    assert.ok(!hasIssueUnder(answer.issues, "/definition/phases/1"));
  });
});

describe("the draft store", () => {
  it("keeps one draft per tenant and source, restores it, and removes it", () => {
    const storage = memoryStorage();
    const store = createDraftStore(storage, "tenant-air", () => new Date("2026-12-09T10:00:00Z"));
    const draft = { sourceRef: "answerer@1.0.0", request: twoPhases() };
    store.keep(draft);
    assert.deepEqual([...storage.entries.keys()], [draftKey("tenant-air", "answerer@1.0.0")]);
    assert.equal(draftKey("tenant-air", null), "unfurl.foundry.draft:tenant-air:new");
    const kept = createDraftStore(storage, "tenant-air").load("answerer@1.0.0");
    assert.deepEqual(kept?.draft, draft);
    assert.equal(kept?.updatedAt.toISOString(), "2026-12-09T10:00:00.000Z");
    assert.equal(createDraftStore(storage, "other-tenant").load("answerer@1.0.0"), undefined, "another tenant's drafts are not seen");
    assert.equal(store.load(null), undefined);
    store.discard("answerer@1.0.0");
    assert.equal(storage.entries.size, 0);
  });

  it("settles a save by removing the kept draft only when it is the draft that was saved", () => {
    const storage = memoryStorage();
    const store = createDraftStore(storage, "tenant-air");
    const saved = { sourceRef: "answerer@1.0.0", request: twoPhases() };
    store.keep(saved);
    store.settle(saved);
    assert.equal(storage.entries.size, 0, "the saved draft is removed");

    const newer = { sourceRef: "answerer@1.0.0", request: setAt(twoPhases(), "/definition/version", "1.1.0") };
    store.keep(newer);
    store.settle(saved);
    assert.deepEqual(store.load("answerer@1.0.0")?.draft, newer, "a newer draft stays");

    store.settle({ sourceRef: null, request: twoPhases() });
    assert.equal(storage.entries.size, 1, "settling a source with nothing kept changes nothing");
  });

  it("removes a stored value that is not a draft rather than half-restoring it", () => {
    const storage = memoryStorage();
    storage.setItem(draftKey("tenant-air", null), "{\"request\":{}}");
    assert.equal(createDraftStore(storage, "tenant-air").load(null), undefined);
    assert.equal(storage.entries.size, 0);
  });
});
