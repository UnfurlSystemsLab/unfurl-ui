import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import type { FoundryAgentRequest } from "@unfurl/foundry-client";
import { editorTargets } from "./AgentEditor.js";
import { draftKey } from "./draftStore.js";
import { VALIDATE_DEBOUNCE_MS } from "./hooks.js";
import { READ_ONLY_REASON } from "./screens/AgentEditorScreen.js";
import {
  TENANT,
  memoryStorage,
  recorded,
  recordedBody,
  recordedRunId,
  renderAt,
  replayClient,
  replayFoundry,
  settle,
  textOf,
  type RecordedDeployment,
  type ReplayAnswer
} from "./testSupport.js";

/** The text of one rendered subtree, joined as `textOf` joins the whole tree. */
function textIn(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(child => typeof child === "string" ? child : ` ${textIn(child)} `).join("").replace(/\s+/g, " ");
}

/** The rendered field (or group) that edits one JSON Pointer. */
function field(view: ReactTestRenderer, path: string): ReactTestInstance {
  const found = view.root.findAll(node => typeof node.type === "string" && node.props["data-pointer"] === path);
  assert.equal(found.length, 1, `one field edits ${path}`);
  return found[0]!;
}

/** Every pointer the rendered editor has a field for. */
function renderedPointers(view: ReactTestRenderer): string[] {
  return view.root.findAll(node => typeof node.type === "string" && typeof node.props["data-pointer"] === "string")
    .map(node => String(node.props["data-pointer"]));
}

/** A button by its visible text. */
function button(view: ReactTestRenderer, text: string): ReactTestInstance {
  const found = view.root.findAll(node => node.type === "button" && textIn(node).trim() === text);
  assert.equal(found.length, 1, `one button "${text}"`);
  return found[0]!;
}

/** Waits out the validation debounce and lets the answer render. */
async function afterValidation(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, VALIDATE_DEBOUNCE_MS + 50)); });
  await settle();
}

/** A recorded answer as a replay override. */
function answer(name: string): ReplayAnswer {
  const entry = recorded(name);
  return { status: entry.status, body: entry.body };
}

/** An answer held back until the test releases it, so a request stays in flight meanwhile. */
function heldAnswer(held: ReplayAnswer): { readonly answer: ReplayAnswer; readonly release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  return {
    answer: async index => { await gate; return typeof held === "function" ? held(index) : held; },
    release
  };
}

/** A recorded request body: the draft that was sent. */
function sentDraft(name: string): FoundryAgentRequest {
  return structuredClone(recorded(name).request.body) as FoundryAgentRequest;
}

/** Draft storage holding `request` as the kept draft for a new agent, as an earlier visit in this tab would have left it. */
function keptNewDraft(request: FoundryAgentRequest) {
  const storage = memoryStorage();
  storage.setItem(draftKey(TENANT, null), JSON.stringify({ sourceRef: null, request, updatedAt: "2026-12-09T10:00:00.000Z" }));
  return storage;
}

/** Renders a path against one slice-3 deployment, with overrides and draft storage. */
async function open(deployment: RecordedDeployment, path: string, overrides: Readonly<Record<string, ReplayAnswer>> = {}, drafts = memoryStorage()) {
  const replay = replayFoundry(deployment, overrides);
  const view = await renderAt(path, replayClient(deployment, replay), drafts);
  return { view, replay, drafts };
}

const VALIDATE = "POST /management/agents/validate";
const CREATE = "POST /management/agents";

describe("agent editor: validation as you edit (recorded from Foundry slice 3)", () => {
  for (const path of ["secured", "open"] as const) {
    it(`starts a new agent and shows each issue Foundry names on its field, and lists them all (${path})`, async () => {
      const { view, replay } = await open(`slice3:${path}`, "/configurator/agents/new");
      await afterValidation();
      const sent = replay.sent.find(request => request.init?.method === "POST" && request.url.endsWith("/management/agents/validate"));
      assert.deepEqual(JSON.parse(String(sent?.init?.body)), recorded(`slice3:${path}.validate.newAgent`).request.body,
        "the editor's new agent is exactly the request recorded");
      assert.equal(sent?.init?.headers?.["X-Unfurl-Tenant"], path === "open" ? TENANT : undefined);
      assert.match(textIn(field(view, "/definition/id")), /definition id is required \(ID_REQUIRED\)/);
      assert.match(textIn(field(view, "/prompts/main")), /prompt main is blank \(PROMPT_BLANK\)/);
      assert.match(textIn(field(view, "/definition/metadata/contextPolicy")), /CONTEXT_POLICY_INVALID/);
      const issues = view.root.find(node => node.props["aria-label"] === "Issues");
      assert.match(textIn(issues), /\/definition\/id/);
      assert.match(textIn(issues), /\/prompts\/main/);
      assert.match(textOf(view), /Foundry found 3 issues\./);
      assert.equal(button(view, "Save").props.disabled, true);
      await act(async () => { view.unmount(); });
    });
  }

  it("lands each recorded issue on the phase, tool, prompt and input-policy element it names", async () => {
    const { view } = await open("slice3:secured", "/configurator/agents/new", { [VALIDATE]: answer("slice3:secured.validate.issues") },
      keptNewDraft(sentDraft("slice3:secured.validate.issues")));
    await afterValidation();
    assert.match(textOf(view), /Restored the draft kept in this browser tab/);
    assert.match(textIn(field(view, "/definition/phases/0/dependencies")), /depends on unknown phase 'ghost'/);
    assert.match(textIn(field(view, "/tools/0/endpoint")), /TOOL_ENDPOINT_NOT_ALLOWED/);
    assert.match(textIn(field(view, "/prompts/answer")), /PROMPT_BLANK/);
    assert.match(textIn(field(view, "/definition/inputPolicyRefs")), /INPUT_POLICY_UNBOUND/);
    assert.match(textIn(field(view, "/definition/inputPolicyRefs")), /This Foundry does not list input policies/);
    assert.match(textIn(field(view, "/definition/phases/0")), /has issues/);
    await act(async () => { view.unmount(); });
  });

  it("redraws the picture from a valid answer's view and allows saving", async () => {
    const { view } = await open("slice3:secured", "/configurator/agents/new", { [VALIDATE]: answer("slice3:secured.validate.valid") },
      keptNewDraft(sentDraft("slice3:secured.validate.valid")));
    await afterValidation();
    assert.match(textOf(view), /Foundry accepts this draft\./);
    assert.match(textOf(view), /Loop of phase answer/);
    assert.match(textOf(view), /Issues None\./);
    assert.equal(button(view, "Save").props.disabled, false);
    await act(async () => { view.unmount(); });
  });

  it("sends each edit, after the debounce, and drops an answer for an older draft", async () => {
    let calls = 0;
    const { view, drafts } = await open("slice3:secured", "/configurator/agents/new", {
      [VALIDATE]: () => { calls += 1; return answer("slice3:secured.validate.newAgent") as { status: number; body: unknown }; }
    });
    await afterValidation();
    assert.equal(calls, 1);
    const input = field(view, "/definition/id").findByType("input");
    await act(async () => { input.props.onChange({ target: { value: "a" } }); });
    await act(async () => { field(view, "/definition/id").findByType("input").props.onChange({ target: { value: "answerer" } }); });
    assert.match(textOf(view), /Checking…/);
    await afterValidation();
    assert.equal(calls, 2, "two quick edits are one validation");
    const kept = JSON.parse(drafts.getItem(draftKey(TENANT, null)) ?? "null") as { request: FoundryAgentRequest } | null;
    assert.equal(kept?.request.definition.id, "answerer", "every edit is kept in the draft store");
    await act(async () => { view.unmount(); });
  });
});

describe("agent editor: save and run", () => {
  it("keeps the draft on a save conflict and asks for a new version", async () => {
    const drafts = keptNewDraft(sentDraft("slice3:secured.create.conflict"));
    const { view } = await open("slice3:secured", "/configurator/agents/new",
      { [VALIDATE]: answer("slice3:secured.validate.valid"), [CREATE]: answer("slice3:secured.create.conflict") }, drafts);
    await afterValidation();
    await act(async () => { button(view, "Save").props.onClick(); });
    await settle();
    assert.match(textOf(view), /Foundry refused the save \(AGENT_VERSION_EXISTS\); the draft is kept\. Enter a new version and save again/);
    assert.match(textIn(field(view, "/definition/version")), /already exists; give the draft a new version/);
    assert.ok(drafts.getItem(draftKey(TENANT, null)), "the draft is still kept");
    assert.match(textOf(view), /New agent/, "the editor is still open");
    await act(async () => { view.unmount(); });
  });

  it("saves, removes the kept draft and opens the saved version", async () => {
    const drafts = keptNewDraft(sentDraft("slice3:secured.create"));
    const { view, replay } = await open("slice3:secured", "/configurator/agents/new",
      { [VALIDATE]: answer("slice3:secured.validate.valid"), [CREATE]: answer("slice3:secured.create") }, drafts);
    await afterValidation();
    await act(async () => { button(view, "Save").props.onClick(); });
    await settle();
    const create = replay.sent.find(request => request.init?.method === "POST" && request.url.endsWith("/management/agents"));
    assert.deepEqual(JSON.parse(String(create?.init?.body)), recorded("slice3:secured.create").request.body);
    assert.equal(drafts.getItem(draftKey(TENANT, null)), null);
    assert.match(textOf(view), /Agent answerer@1\.0\.0/);
    assert.match(textOf(view), /Edit as a new version/);
    await act(async () => { view.unmount(); });
  });

  it("freezes the draft while a save is in flight, so an edit made then is neither taken nor lost", async () => {
    const kept = sentDraft("slice3:secured.create");
    const drafts = keptNewDraft(kept);
    const held = heldAnswer(answer("slice3:secured.create"));
    const { view } = await open("slice3:secured", "/configurator/agents/new",
      { [VALIDATE]: answer("slice3:secured.validate.valid"), [CREATE]: held.answer }, drafts);
    await afterValidation();
    await act(async () => { button(view, "Save").props.onClick(); });
    await settle();

    assert.match(textOf(view), /Saving…/);
    assert.equal(view.root.find(node => node.props.className === "foundry-editor-fields").props.disabled, true, "every field is disabled");
    assert.equal(view.root.find(node => node.type === "textarea" && textIn(node.parent!).includes("Run input")).props.disabled, true);
    assert.equal(button(view, "Save").props.disabled, true);
    // The guarantee behind the disabled fields: a change that still arrives is refused, and nothing is kept for it.
    await act(async () => { field(view, "/definition/version").findByType("input").props.onChange({ target: { value: "9.9.9" } }); });
    assert.equal(field(view, "/definition/version").findByType("input").props.value, "1.0.0");
    assert.deepEqual(JSON.parse(drafts.getItem(draftKey(TENANT, null))!).request, kept);

    held.release();
    await settle();
    assert.match(textOf(view), /Agent answerer@1\.0\.0/);
    assert.equal(drafts.getItem(draftKey(TENANT, null)), null, "the saved draft is removed");
    await act(async () => { view.unmount(); });
  });

  it("keeps a newer draft that another editor kept while the save was in flight", async () => {
    const drafts = keptNewDraft(sentDraft("slice3:secured.create"));
    const held = heldAnswer(answer("slice3:secured.create"));
    const first = await open("slice3:secured", "/configurator/agents/new",
      { [VALIDATE]: answer("slice3:secured.validate.valid"), [CREATE]: held.answer }, drafts);
    await afterValidation();
    await act(async () => { button(first.view, "Save").props.onClick(); });
    await settle();
    // The author leaves during the save and opens the same draft again, then edits it.
    await act(async () => { first.view.unmount(); });
    const second = await open("slice3:secured", "/configurator/agents/new", {}, drafts);
    assert.match(textOf(second.view), /Restored the draft kept in this browser tab/);
    await act(async () => { field(second.view, "/definition/version").findByType("input").props.onChange({ target: { value: "1.1.0" } }); });

    held.release();
    await settle();
    const kept = JSON.parse(drafts.getItem(draftKey(TENANT, null)) ?? "null") as { request: FoundryAgentRequest } | null;
    assert.equal(kept?.request.definition.version, "1.1.0", "the first save did not remove the newer draft");
    assert.match(textOf(second.view), /New agent/, "the left editor did not navigate");
    await act(async () => { second.view.unmount(); });
  });

  it("runs: saves, starts the saved version with the run input, and opens its run", async () => {
    const drafts = keptNewDraft(sentDraft("slice3:secured.create"));
    const { view, replay } = await open("slice3:secured", "/configurator/agents/new",
      { [VALIDATE]: answer("slice3:secured.validate.valid"), [CREATE]: answer("slice3:secured.create") }, drafts);
    await afterValidation();
    const input = view.root.find(node => node.type === "textarea" && textIn(node.parent!).includes("Run input"));
    await act(async () => { input.props.onChange({ target: { value: "{\"userMessage\": \"hello\"}" } }); });
    await act(async () => { button(view, "Save and run").props.onClick(); });
    await settle(8);
    const start = replay.sent.find(request => request.url.endsWith("/management/agents/start"));
    assert.deepEqual(JSON.parse(String(start?.init?.body)), { agentRef: "answerer@1.0.0", input: { userMessage: "hello" } });
    assert.match(textOf(view), new RegExp(recordedRunId("slice3:secured.agentRun.created")));
    await act(async () => { view.unmount(); });
  });

  it("refuses a run input that is not a JSON object, before saving", async () => {
    const { view, replay } = await open("slice3:secured", "/configurator/agents/new", { [VALIDATE]: answer("slice3:secured.validate.valid") },
      keptNewDraft(sentDraft("slice3:secured.validate.valid")));
    await afterValidation();
    const input = view.root.find(node => node.type === "textarea" && textIn(node.parent!).includes("Run input"));
    await act(async () => { input.props.onChange({ target: { value: "[1]" } }); });
    await act(async () => { button(view, "Save and run").props.onClick(); });
    assert.match(textOf(view), /The run input must be a JSON object\./);
    assert.ok(!replay.sent.some(request => request.init?.method === "POST" && request.url.endsWith("/management/agents")));
    await act(async () => { view.unmount(); });
  });
});

describe("agent editor: read-only reasons and sources", () => {
  it("says agents are read-only when the profile has no agent definition store, and offers no editing", async () => {
    for (const path of ["/configurator", "/configurator/agents/air-agent%401.0.0", "/configurator/agents/new"]) {
      const { view } = await open("slice3:readonly", path);
      assert.match(textOf(view), new RegExp(READ_ONLY_REASON.replace(/\./g, "\\.")), path);
      assert.ok(!/New agent Agents|Save as new|Edit as a new version/.test(textOf(view)), path);
      assert.equal(view.root.findAll(node => node.props["data-pointer"] === "/definition/id").length, 0, path);
      await act(async () => { view.unmount(); });
    }
  });

  it("offers Save as new for a deployment agent, and Edit as a new version for a created one", async () => {
    const deployment = await open("slice3:secured", "/configurator/agents/air-agent%401.0.0");
    assert.match(textOf(deployment.view), /Save as new \(a deployment agent is read-only/);
    await act(async () => { deployment.view.unmount(); });
    const created = await open("slice3:open", "/configurator/agents/answerer%401.0.0");
    assert.match(textOf(created.view), /Edit as a new version/);
    await act(async () => { created.view.unmount(); });
    const home = await open("slice3:secured", "/configurator");
    assert.ok(home.view.root.findAll(node => textIn(node).trim() === "New agent" && node.props.to === "/configurator/agents/new").length > 0);
    await act(async () => { home.view.unmount(); });
  });

  it("derives Save as new from the deployment agent's source, and shows Foundry's refusal of its identity on the version", async () => {
    const { view, replay } = await open("slice3:secured", "/configurator/agents/air-agent%401.0.0/edit",
      { [VALIDATE]: answer("slice3:secured.validate.deploymentIdentity") });
    await afterValidation();
    assert.match(textOf(view), /Derived from deployment agent air-agent@1\.0\.0/);
    const sent = replay.sent.find(request => request.url.endsWith("/management/agents/validate"));
    const draft = JSON.parse(String(sent?.init?.body)) as FoundryAgentRequest;
    const source = recordedBody<{ definition: Record<string, unknown> }>("slice3:secured.agentSource.deployment");
    assert.deepEqual(draft.definition, { ...source.definition, version: "" }, "the source is kept, the version cleared");
    assert.match(textIn(field(view, "/definition/version")), /AGENT_DEPLOYED/);
    await act(async () => { view.unmount(); });
  });

  it("restores a kept draft after a remount, and discarding it returns to the source", async () => {
    const drafts = memoryStorage();
    const first = await open("slice3:open", "/configurator/agents/answerer%401.0.0/edit", {}, drafts);
    await act(async () => { field(first.view, "/definition/version").findByType("input").props.onChange({ target: { value: "1.1.0" } }); });
    await act(async () => { first.view.unmount(); });
    assert.ok(drafts.getItem(draftKey(TENANT, "answerer@1.0.0")));

    const second = await open("slice3:open", "/configurator/agents/answerer%401.0.0/edit", {}, drafts);
    assert.match(textOf(second.view), /Restored the draft kept in this browser tab/);
    assert.equal(field(second.view, "/definition/version").findByType("input").props.value, "1.1.0");
    await act(async () => { button(second.view, "Discard the draft").props.onClick(); });
    await settle();
    assert.equal(field(second.view, "/definition/version").findByType("input").props.value, "");
    assert.ok(!/Restored the draft/.test(textOf(second.view)));
    assert.equal(drafts.getItem(draftKey(TENANT, "answerer@1.0.0")), null);
    await act(async () => { second.view.unmount(); });
  });
});

describe("agent editor: issue targets", () => {
  it("renders a field for exactly the pointers editorTargets names, so placement and rendering never drift", async () => {
    const request = sentDraft("slice3:secured.validate.issues");
    const withEverything: FoundryAgentRequest = {
      ...request,
      definition: { ...request.definition, toolRefs: ["lookup"],
        phases: [...(request.definition.phases as unknown[]), { id: "review", promptTemplateRef: "answer", allowedToolRefs: [], dependencies: [], maxToolIterations: 1 }],
        edges: [{ from: "answer", to: "review", when: { expression: "$.ok" } }, { from: "gone", to: "answer", when: null }] }
    };
    const { view } = await open("slice3:secured", "/configurator/agents/new", { [VALIDATE]: answer("slice3:secured.validate.issues") },
      keptNewDraft(withEverything));
    await afterValidation();
    assert.deepEqual(new Set(renderedPointers(view)), new Set(editorTargets(withEverything, 0)));
    await act(async () => { view.unmount(); });
  });
});
