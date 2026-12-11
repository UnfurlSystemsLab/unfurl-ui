import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { act, type ReactTestRenderer } from "react-test-renderer";
import type { FoundryCompositionRequest, FoundryCompositionSource } from "@unfurl/foundry-client";
import { compositionTargets } from "./CompositionEditor.js";
import { BASE_PATTERNS, newCompositionRequest } from "./compositionDraft.js";
import { COMPOSITION_DRAFTS, draftSlotKey, newCompositionSlot } from "./draftStore.js";
import { runPath } from "./paths.js";
import { COMPOSITION_READ_ONLY_REASON, patternNotOfferedReason } from "./screens/CompositionEditorScreen.js";
import {
  TENANT,
  afterValidation,
  answer,
  button,
  field,
  memoryStorage,
  openAt,
  recorded,
  recordedBody,
  renderedPointers,
  settle,
  textIn,
  textOf,
  type Replay
} from "./testSupport.js";

/** One replayed answer: a status and a body. */
type ReplayedAnswer = { readonly status: number; readonly body: unknown };

const VALIDATE = "POST /management/compositions/validate";
const CREATE = "POST /management/compositions";
const NEW_ROUTER = "/configurator/compositions/new?pattern=ROUTER";

/** A recorded request body: the composition draft that was sent. */
function sentDraft(name: string): FoundryCompositionRequest {
  return structuredClone(recorded(name).request.body) as FoundryCompositionRequest;
}

/** Draft storage holding `request` as a kept draft in its slot, as an earlier visit in this tab would have left it. */
function keptDraft(request: FoundryCompositionRequest, sourceRef: string | null = null) {
  const storage = memoryStorage();
  const slot = sourceRef ?? newCompositionSlot(String(request.definition.pattern));
  storage.setItem(draftSlotKey(COMPOSITION_DRAFTS, TENANT, slot), JSON.stringify({ sourceRef, request, updatedAt: "2026-12-10T10:00:00.000Z" }));
  return storage;
}

/** Changes a text field's value, as typing does. */
async function type(view: ReactTestRenderer, path: string, value: string): Promise<void> {
  await act(async () => { field(view, path).findByType("input").props.onChange({ target: { value } }); });
}

/** Chooses a select field's value. */
async function choose(view: ReactTestRenderer, path: string, value: string): Promise<void> {
  await act(async () => { field(view, path).findByType("select").props.onChange({ target: { value } }); });
}

/** Submits a form found by the label text of its input. */
async function submitWith(view: ReactTestRenderer, label: string, value: string): Promise<void> {
  const form = view.root.find(node => node.type === "form" && textIn(node).includes(label));
  await act(async () => { form.findByType("input").props.onChange({ target: { value } }); });
  await act(async () => { view.root.find(node => node.type === "form" && textIn(node).includes(label)).props.onSubmit({ preventDefault: () => undefined }); });
}

/** A task's button in the task list, which selects it. */
function taskButton(view: ReactTestRenderer, taskId: string) {
  return field(view, "/definition/tasks").find(node => node.type === "button" && textIn(node).trim() === taskId);
}

/** The labels of a select field's options. */
function optionsOf(view: ReactTestRenderer, path: string): string[] {
  return field(view, path).findAllByType("option").map(option => textIn(option).trim());
}

describe("composition editor: validation as you edit (recorded from Foundry slice 4)", () => {
  for (const path of ["secured", "open"] as const) {
    it(`starts a new router and shows Foundry's issues on the routing fields, the branch condition and the id (${path})`, async () => {
      const { view, replay } = await openAt(`slice4:${path}`, NEW_ROUTER);
      await afterValidation();
      const sent = replay.sent.find(request => request.init?.method === "POST" && request.url.endsWith("/management/compositions/validate"));
      assert.deepEqual(JSON.parse(String(sent?.init?.body)), recorded(`slice4:${path}.validate.newRouter`).request.body,
        "the editor's new router is exactly the request recorded");
      assert.equal(sent?.init?.headers?.["X-Unfurl-Tenant"], path === "open" ? TENANT : undefined);
      assert.match(textIn(field(view, "/definition/routing/onNoRoute")), /onNoRoute is required: FAIL or the id of a fallback branch task \(ROUTING_INVALID\)/);
      assert.match(textIn(field(view, "/definition/routing/maxBranches")), /maxBranches must be at least 1 \(ROUTING_INVALID\)/);
      assert.match(textIn(field(view, "/definition/edges/0/when")), /a ROUTER branch needs a condition/);
      assert.match(textIn(field(view, "/definition/edges")), /needs at least one conditional branch/);
      assert.match(textIn(field(view, "/definition/id")), /COMPOSITION_ID_INVALID/);
      assert.equal(field(view, "/definition/routing/onNoRoute").findByType("select").props.value, "", "onNoRoute is not chosen for the author");
      assert.deepEqual(optionsOf(view, "/definition/routing/onNoRoute"), ["(choose)", "FAIL: the run fails", "branch-1: the fallback branch runs"]);
      assert.match(textOf(view), /Foundry found 5 issues\./);
      assert.equal(button(view, "Save").props.disabled, true);
      await act(async () => { view.unmount(); });
    });
  }

  it("lands each recorded issue on the condition, the routing fields and the agent of the task it names", async () => {
    const { view } = await openAt("slice4:secured", NEW_ROUTER, { [VALIDATE]: answer("slice4:secured.validate.issues") },
      keptDraft(sentDraft("slice4:secured.validate.issues")));
    await afterValidation();
    assert.match(textOf(view), /Restored the draft kept in this browser tab/);
    assert.match(textIn(field(view, "/definition/edges/0/when")), /outside the condition vocabulary \(references, literals, == and !=\) \(CONDITION_INVALID\)/);
    assert.match(textIn(field(view, "/definition/routing/onNoRoute")), /onNoRoute names no branch task: nowhere/);
    assert.deepEqual(optionsOf(view, "/definition/routing/onNoRoute")[1], "nowhere (not listed)", "a value the draft holds is shown, not changed");
    assert.match(textIn(field(view, "/definition/routing/maxBranches")), /between 1 and the 2 conditional branches/);
    // The agent issue names task 1, which is not selected: it stands on that task in the list until the task is opened.
    assert.match(textIn(field(view, "/definition/tasks/1")), /has issues.*neither a deployment agent nor a created agent/);
    await act(async () => { taskButton(view, "accept").props.onClick(); });
    assert.match(textIn(field(view, "/definition/tasks/1/target/agentRef")), /COMPOSITION_AGENT_UNRESOLVED/);
    await act(async () => { view.unmount(); });
  });

  it("builds the recorded valid router from the new one field by field, until Foundry accepts it and the canvas is drawn", async () => {
    const valid = sentDraft("slice4:secured.validate.valid");
    let accepted = 0;
    // Foundry's recorded answers: the valid one for exactly the recorded valid draft, the named router's issues otherwise.
    const sentTo: { replay?: Replay } = {};
    const { view, replay } = await openAt("slice4:secured", NEW_ROUTER, {
      [VALIDATE]: index => {
        const body: unknown = JSON.parse(String(sentTo.replay!.sent.filter(request => request.url.endsWith("/validate"))[index]?.init?.body));
        if (!isDeepStrictEqual(body, valid)) return answer("slice4:secured.validate.namedRouter") as ReplayedAnswer;
        accepted += 1;
        return answer("slice4:secured.validate.valid") as ReplayedAnswer;
      }
    });
    sentTo.replay = replay;
    await afterValidation();
    await type(view, "/definition/id", "triage");
    await act(async () => { taskButton(view, "branch-1").props.onClick(); });
    await submitWith(view, "Task id", "accept");
    await submitWith(view, "New task id", "escalate");
    await type(view, "/definition/edges/0/when", "tasks.classify.output.assistantMessage == 'air-gapped'");
    await type(view, "/definition/edges/1/when", "tasks.classify.output.assistantMessage != 'air-gapped'");
    await type(view, "/definition/routing/maxBranches", "1");
    await choose(view, "/definition/routing/onNoRoute", "FAIL");
    await afterValidation();
    assert.equal(accepted, 1, "the draft the editor built is exactly the one Foundry accepted");
    assert.match(textOf(view), /Foundry accepts this draft\./);
    assert.match(textOf(view), /Canvas of triage@1\.0\.0/);
    assert.equal(button(view, "Save").props.disabled, false);
    await act(async () => { view.unmount(); });
  });

  it("makes a chosen fallback's edge lose its condition, and says the fallback runs only when no branch matched", async () => {
    const { view } = await openAt("slice4:secured", NEW_ROUTER, { [VALIDATE]: answer("slice4:secured.validate.valid") },
      keptDraft(sentDraft("slice4:secured.validate.valid")));
    await choose(view, "/definition/routing/onNoRoute", "escalate");
    assert.match(textIn(field(view, "/definition/edges/1")), /Branch escalate is the fallback: it runs only when no branch matched/);
    assert.equal(view.root.findAll(node => node.props["data-pointer"] === "/definition/edges/1/when" && node.type === "input").length, 0);
    await choose(view, "/definition/routing/onNoRoute", "FAIL");
    assert.equal(field(view, "/definition/edges/1/when").findByType("input").props.value, "", "the former fallback asks for a condition again");
    await act(async () => { view.unmount(); });
  });
});

describe("composition editor: save and run", () => {
  it("keeps the draft on a save conflict and asks for a new version", async () => {
    const drafts = keptDraft(sentDraft("slice4:open.create.conflict"));
    const { view } = await openAt("slice4:open", NEW_ROUTER,
      { [VALIDATE]: answer("slice4:open.validate.valid"), [CREATE]: answer("slice4:open.create.conflict") }, drafts);
    await afterValidation();
    await act(async () => { button(view, "Save").props.onClick(); });
    await settle();
    assert.match(textOf(view), /Foundry refused the save \(COMPOSITION_VERSION_EXISTS\); the draft is kept\. Enter a new version and save again/);
    assert.match(textIn(field(view, "/definition/version")), /COMPOSITION_VERSION_EXISTS/);
    assert.ok(drafts.getItem(draftSlotKey(COMPOSITION_DRAFTS, TENANT, "new:ROUTER")), "the draft is still kept");
    await act(async () => { view.unmount(); });
  });

  it("saves, removes the kept draft and opens the saved version with its edit action", async () => {
    const drafts = keptDraft(sentDraft("slice4:secured.create"));
    const { view, replay } = await openAt("slice4:secured", NEW_ROUTER,
      { [VALIDATE]: answer("slice4:secured.validate.valid"), [CREATE]: answer("slice4:secured.create") }, drafts);
    await afterValidation();
    await act(async () => { button(view, "Save").props.onClick(); });
    await settle();
    const create = replay.sent.find(request => request.init?.method === "POST" && request.url.endsWith("/management/compositions"));
    assert.deepEqual(JSON.parse(String(create?.init?.body)), recorded("slice4:secured.create").request.body);
    assert.equal(drafts.getItem(draftSlotKey(COMPOSITION_DRAFTS, TENANT, "new:ROUTER")), null);
    assert.match(textOf(view), /Composition triage@1\.0\.0/);
    assert.match(textOf(view), /Edit as a new version/);
    await act(async () => { view.unmount(); });
  });

  for (const path of ["secured", "open"] as const) {
    it(`runs: saves, starts with the right caller, and opens the run with the router's outcome (${path})`, async () => {
      const drafts = keptDraft(sentDraft(`slice4:${path}.create`));
      const { view, replay } = await openAt(`slice4:${path}`, NEW_ROUTER,
        { [VALIDATE]: answer(`slice4:${path}.validate.valid`), [CREATE]: answer(`slice4:${path}.create`) }, drafts);
      await afterValidation();
      const input = view.root.find(node => node.type === "textarea" && textIn(node.parent!).includes("Run input"));
      await act(async () => { input.props.onChange({ target: { value: "{\"userMessage\": \"hello\"}" } }); });
      await act(async () => { button(view, "Save and run").props.onClick(); });
      await settle(10);
      const start = replay.sent.find(request => request.url.endsWith("/compositions/start"));
      assert.deepEqual(JSON.parse(String(start?.init?.body)), recorded(`slice4:${path}.start.routed`).request.body);
      const runId = (recorded(`slice4:${path}.start.routed`).body as { runId: string }).runId;
      assert.match(textOf(view), new RegExp(`Composition run ${runId}`));
      assert.match(textIn(view.root.find(node => node.props["aria-label"] === "Routing")), /Chosen: accept\..*accept branch .* COMPLETED chosen .*escalate branch .* SKIPPED not chosen/);
      await act(async () => { view.unmount(); });
    });
  }

  it("shows a refused start with its permission while the saved version stays saved", async () => {
    const drafts = keptDraft(sentDraft("slice4:secured.create"));
    const { view } = await openAt("slice4:secured", NEW_ROUTER, { [VALIDATE]: answer("slice4:secured.validate.valid"),
      [CREATE]: answer("slice4:secured.create"), "POST /compositions/start": answer("slice4:secured.start.forbidden") }, drafts);
    await afterValidation();
    await act(async () => { button(view, "Save and run").props.onClick(); });
    await settle(8);
    assert.match(textOf(view), /Saved as triage@1\.0\.0 ?\./);
    assert.match(textOf(view), /The run could not be started.*foundry\.composition\.start/);
    await act(async () => { view.unmount(); });
  });
});

describe("composition editor: read-only reasons, patterns and sources", () => {
  it("says compositions are read-only without the composition definition store, and offers no editing", async () => {
    for (const path of ["/configurator", "/configurator/compositions/air-review%401.0.0", NEW_ROUTER]) {
      const { view } = await openAt("slice4:readonly", path);
      assert.match(textOf(view), new RegExp(COMPOSITION_READ_ONLY_REASON.replace(/\./g, "\\.")), path);
      assert.ok(!/New ROUTER composition|Save as new|Edit as a new version/.test(textOf(view)), path);
      assert.equal(view.root.findAll(node => node.props["data-pointer"] === "/definition/id").length, 0, path);
      await act(async () => { view.unmount(); });
    }
  });

  it("lists the tenant's compositions with source and pattern, and offers each pattern this Foundry runs", async () => {
    const { view } = await openAt("slice4:secured", "/configurator", { "GET /management/compositions": answer("slice4:secured.compositions.created") });
    const section = textIn(view.root.find(node => node.props["aria-label"] === "Compositions"));
    assert.match(section, /New GRAPH composition New SINGLE composition New ROUTER composition/);
    assert.match(section, /air-review@1\.0\.0 deployment GRAPH/);
    assert.match(section, /triage@1\.0\.0 created ROUTER/);
    await act(async () => { view.unmount(); });
  });

  it("does not edit SUPERVISOR on a Foundry before slice 5, and offers the patterns it runs", async () => {
    const { view } = await openAt("slice4:secured", "/configurator/compositions/new?pattern=SUPERVISOR");
    assert.match(textOf(view), new RegExp(patternNotOfferedReason("SUPERVISOR", BASE_PATTERNS).replace(/[.()]/g, "\\$&")));
    assert.ok(view.root.findAll(node => node.props.to === "/configurator/compositions/new?pattern=ROUTER").length > 0);
    assert.equal(view.root.findAll(node => node.props["data-pointer"] === "/definition/id").length, 0);
    await act(async () => { view.unmount(); });
  });

  it("offers Save as new for a deployment composition and Edit as a new version for a created one", async () => {
    const deployment = await openAt("slice4:secured", "/configurator/compositions/air-review%401.0.0");
    assert.match(textOf(deployment.view), /Save as new/);
    await act(async () => { deployment.view.unmount(); });
    const created = await openAt("slice4:open", "/configurator/compositions/triage%401.0.0");
    assert.match(textOf(created.view), /Edit as a new version/);
    await act(async () => { created.view.unmount(); });
  });

  it("derives Save as new from the deployment composition's source, and shows Foundry's refusal of its identity on the version", async () => {
    const { view, replay } = await openAt("slice4:secured", "/configurator/compositions/air-review%401.0.0/edit",
      { [VALIDATE]: answer("slice4:secured.validate.deploymentIdentity") });
    await afterValidation();
    assert.match(textOf(view), /Derived from deployment composition air-review@1\.0\.0/);
    const sent = replay.sent.find(request => request.url.endsWith("/management/compositions/validate"));
    const source = recordedBody<FoundryCompositionSource>("slice4:secured.compositionSource.deployment");
    assert.deepEqual(JSON.parse(String(sent?.init?.body)), { definition: { ...source.definition, version: "" } }, "the source is kept, the version cleared");
    assert.match(textIn(field(view, "/definition/version")), /COMPOSITION_DEPLOYED/);
    await act(async () => { view.unmount(); });
  });

  it("restores a new router's kept draft at its own pattern only, and discarding it starts afresh", async () => {
    const kept = sentDraft("slice4:secured.validate.valid");
    const drafts = keptDraft(kept);
    const graph = await openAt("slice4:secured", "/configurator/compositions/new?pattern=GRAPH", {}, drafts);
    assert.ok(!/Restored the draft/.test(textOf(graph.view)), "a new graph is a separate draft");
    await act(async () => { graph.view.unmount(); });
    const router = await openAt("slice4:secured", NEW_ROUTER, {}, drafts);
    assert.match(textOf(router.view), /Restored the draft kept in this browser tab/);
    assert.equal(field(router.view, "/definition/id").findByType("input").props.value, "triage");
    await act(async () => { button(router.view, "Discard the draft").props.onClick(); });
    await settle();
    assert.equal(field(router.view, "/definition/id").findByType("input").props.value, "");
    assert.equal(drafts.getItem(draftSlotKey(COMPOSITION_DRAFTS, TENANT, "new:ROUTER")), null);
    await act(async () => { router.view.unmount(); });
  });
});

describe("composition editor: issue targets", () => {
  for (const [pattern, request] of [
    ["ROUTER", (() => {
      const triage = sentDraft("slice4:secured.validate.valid");
      return { definition: { ...triage.definition, edges: [(triage.definition.edges as unknown[])[0], { from: "classify", to: "escalate", when: null }],
        routing: { maxBranches: 1, onNoRoute: "escalate" } } };
    })()],
    ["GRAPH", { definition: { ...newCompositionRequest("GRAPH", "air-agent@1.0.0").definition, id: "flow",
      tasks: [...(newCompositionRequest("GRAPH", "air-agent@1.0.0").definition.tasks as unknown[]),
        { id: "second", target: { type: "agent", agentRef: "air-agent@1.0.0" }, objectiveTemplate: "Check.", contextProjection: {} }],
      edges: [{ from: "main", to: "second", when: { expression: "input.go" } }] } }],
    ["SINGLE", newCompositionRequest("SINGLE", "air-agent@1.0.0")]
  ] as const) {
    it(`renders a field for exactly the pointers compositionTargets names (${pattern})`, async () => {
      const { view } = await openAt("slice4:secured", `/configurator/compositions/new?pattern=${pattern}`,
        { [VALIDATE]: answer("slice4:secured.validate.namedRouter") }, keptDraft(request as FoundryCompositionRequest));
      await afterValidation();
      assert.deepEqual(new Set(renderedPointers(view)), new Set(compositionTargets(request as FoundryCompositionRequest, 0)));
      await act(async () => { view.unmount(); });
    });
  }
});

describe("Console: router outcomes (recorded from Foundry slice 4)", () => {
  for (const path of ["secured", "open"] as const) {
    it(`says a run failed because no branch matched, with Foundry's message (${path})`, async () => {
      const runId = (recorded(`slice4:${path}.start.unroutable`).body as { runId: string }).runId;
      const { view } = await openAt(`slice4:${path}`, runPath("composition", runId));
      const routing = textIn(view.root.find(node => node.props["aria-label"] === "Routing"));
      assert.match(routing, /No branch matched, and onNoRoute is FAIL: the run failed\./);
      assert.match(routing, /Foundry: No route matched the classifier's result/);
      assert.match(routing, /accept branch .* SKIPPED not chosen/);
      await act(async () => { view.unmount(); });
    });

    it(`says the fallback ran when no branch matched (${path})`, async () => {
      const runId = (recorded(`slice4:${path}.start.fallback`).body as { runId: string }).runId;
      const { view } = await openAt(`slice4:${path}`, runPath("composition", runId));
      const routing = textIn(view.root.find(node => node.props["aria-label"] === "Routing"));
      assert.match(routing, /No branch matched; the fallback escalate ran\./);
      assert.match(routing, /escalate fallback runs only when no branch matched COMPLETED chosen/);
      assert.match(textOf(view), /no branch matched \(onNoRoute\)/, "the canvas labels the fallback's edge");
      await act(async () => { view.unmount(); });
    });
  }

  it("shows no routing panel for a composition that is not a router", async () => {
    const runId = recorded("secured.compositionHistory").request.path.split("/")[4]!.split("?")[0]!;
    const { view } = await openAt("secured", runPath("composition", runId));
    assert.match(textOf(view), /Composition run/);
    assert.equal(view.root.findAll(node => node.props["aria-label"] === "Routing").length, 0);
    await act(async () => { view.unmount(); });
  });
});
