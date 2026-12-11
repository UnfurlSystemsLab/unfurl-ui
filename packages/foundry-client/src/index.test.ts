import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { FetchLike } from "@unfurl/http-transport";
import {
  FOUNDRY_OPERATIONS,
  FoundryApiError,
  createFoundryClient,
  foundryErrorMessage,
  instantToDate,
  isEventHistory,
  isTerminalRunStatus,
  parseExactRef,
  permissionsUnderneath,
  servesAgentAuthoring,
  servesCompositionAuthoring,
  servesCompositionListing,
  servesCompositionViews,
  servesWaits,
  type FoundryAgentRequest,
  type FoundryCompositionRequest,
  type FoundryHistory,
  type FoundryProfile
} from "./index.js";

/** One answer recorded from a real Foundry built from Phase 10 slice 1 (see fixtures/foundry-slice1-recorded.json). */
type Recorded = {
  readonly request: { readonly method: string; readonly path: string; readonly identity: "bearer" | "headers" | "none" };
  readonly status: number;
  readonly statusText: string;
  readonly body: unknown;
};

const RECORDED = JSON.parse(readFileSync(new URL("../fixtures/foundry-slice1-recorded.json", import.meta.url), "utf8")) as Record<string, Recorded>;

/**
 * The answers recorded from Foundry built from Phase 10 slice 3 (fixtures/foundry-slice3-recorded.json), with the request
 * bodies that were sent; looked up as `slice3:<name>`, since their names repeat slice 1's.
 */
const SLICE3 = JSON.parse(readFileSync(new URL("../fixtures/foundry-slice3-recorded.json", import.meta.url), "utf8")) as Record<string, Recorded & {
  readonly request: { readonly body?: unknown };
}>;

/**
 * The answers recorded from Foundry built from Phase 10 slice 4 (fixtures/foundry-slice4-recorded.json): composition editing,
 * starting and routing on both identity paths, and a profile without the composition store; looked up as `slice4:<name>`.
 */
const SLICE4 = JSON.parse(readFileSync(new URL("../fixtures/foundry-slice4-recorded.json", import.meta.url), "utf8")) as Record<string, Recorded & {
  readonly request: { readonly body?: unknown };
}>;

/**
 * The answers recorded for wave 2 (fixtures/foundry-slice2-recorded.json, LLD 13.6): waits and every decision on its route,
 * and histories from stored events, from Foundry built from slice 2 with the EVENTS history's run; secured and open bind a
 * run-event store, plain binds none. Looked up as `slice2:<name>`.
 */
const SLICE2 = JSON.parse(readFileSync(new URL("../fixtures/foundry-slice2-recorded.json", import.meta.url), "utf8")) as Record<string, Recorded & {
  readonly request: { readonly body?: unknown };
}>;

/** Lookup helper: one recorded answer by name (`slice3:`, `slice4:` and `slice2:` for those slices' recordings). */
function recorded(name: string): Recorded & { readonly request: { readonly body?: unknown } } {
  const entry = name.startsWith("slice3:") ? SLICE3[name.slice("slice3:".length)]
    : name.startsWith("slice4:") ? SLICE4[name.slice("slice4:".length)]
      : name.startsWith("slice2:") ? SLICE2[name.slice("slice2:".length)] : RECORDED[name];
  assert.ok(entry, `recorded fixture ${name}`);
  return entry;
}

/** Test double: a fetch that answers with one recorded answer and keeps what the client sent. */
function replay(name: string) {
  const sent: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const answer = recorded(name);
  const fetch: FetchLike = async (url, init) => {
    sent.push({ url, init });
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, statusText: answer.statusText, json: async () => answer.body };
  };
  return { fetch, sent };
}

/** The recorded run ids, taken from the recorded paths. */
function runIdOf(name: string): string {
  return recorded(name).request.path.split("/")[4]!.split("?")[0]!;
}

describe("createFoundryClient, identity in the contract", () => {
  it("sends a fresh bearer token and no caller headers, and decodes each recorded answer", async () => {
    const cases: [string, (client: ReturnType<typeof createFoundryClient>) => Promise<unknown>][] = [
      ["secured.profile", client => client.profile()],
      ["secured.agents", client => client.listAgents()],
      ["secured.agentView", client => client.agentView("air-agent@1.0.0")],
      ["secured.compositionView", client => client.compositionView("air-review@1.0.0")],
      ["secured.agentRun", client => client.agentRun(runIdOf("secured.agentRun"))],
      ["secured.agentHistory", client => client.agentHistory(runIdOf("secured.agentHistory"), { limit: 200 })],
      ["secured.compositionHistory", client => client.compositionHistory(runIdOf("secured.compositionHistory"), { limit: 200 })]
    ];
    for (const [name, invoke] of cases) {
      const { fetch, sent } = replay(name);
      const client = createFoundryClient({ baseUrl: "https://foundry.test/", fetch, getAccessToken: async () => "token-1", tenantId: "tenant-air", userId: "operator" });
      assert.deepEqual(await invoke(client), recorded(name).body, name);
      assert.equal(sent[0]?.url, `https://foundry.test${recorded(name).request.path}`, name);
      assert.equal(sent[0]?.init?.method, recorded(name).request.method, name);
      assert.equal(sent[0]?.init?.headers?.Authorization, "Bearer token-1", name);
      assert.equal(sent[0]?.init?.headers?.["X-Unfurl-Tenant"], undefined, name);
      assert.equal(client.identity, true);
    }
  });

  it("types a refusal with Foundry's code and the permission the route needs", async () => {
    const forbidden = createFoundryClient({ baseUrl: "https://foundry.test", fetch: replay("secured.forbidden").fetch,
      getAccessToken: async () => "t", tenantId: "tenant-air", userId: "operator" });
    await assert.rejects(forbidden.profile(), (error: unknown) => {
      assert.ok(error instanceof FoundryApiError);
      assert.equal(error.status, 403);
      assert.equal(error.code, "FORBIDDEN");
      assert.equal(error.permission, "foundry.profile.read");
      assert.equal(error.operation, "profile");
      assert.ok(error.denied);
      assert.equal(foundryErrorMessage(error), "Not permitted: this needs the foundry.profile.read permission: operation is not permitted");
      return true;
    });

    const unauthenticated = createFoundryClient({ baseUrl: "https://foundry.test", fetch: replay("secured.unauthenticated").fetch,
      getAccessToken: async () => "t", tenantId: "tenant-air", userId: "operator" });
    await assert.rejects(unauthenticated.listAgents(), (error: unknown) =>
      error instanceof FoundryApiError && error.status === 401 && /needs the foundry.agent.discover permission/.test(foundryErrorMessage(error)));

    for (const [name, invoke, code] of [
      ["secured.unknownAgent", (client: ReturnType<typeof createFoundryClient>) => client.agentView("nobody@1.0.0"), "NOT_FOUND"],
      ["secured.unknownRun", (client: ReturnType<typeof createFoundryClient>) => client.agentHistory("no-such-run", { limit: 10 }), "NOT_FOUND"],
      ["secured.badCursor", (client: ReturnType<typeof createFoundryClient>) => client.agentHistory("r", { limit: 10, after: "bogus" }), "INVALID_REQUEST"]
    ] as const) {
      const client = createFoundryClient({ baseUrl: "https://foundry.test", fetch: replay(name).fetch, getAccessToken: async () => "t",
        tenantId: "tenant-air", userId: "operator" });
      await assert.rejects(invoke(client), (error: unknown) => error instanceof FoundryApiError && error.code === code && !error.denied, name);
    }
  });
});

describe("createFoundryClient, identity not in the contract", () => {
  it("names the caller in headers on every call and sends no token", async () => {
    for (const name of ["open.profile", "open.agents", "open.agentView", "open.compositionView", "open.agentRun", "open.agentHistory", "open.compositionHistory"]) {
      const { fetch, sent } = replay(name);
      const client = createFoundryClient({ baseUrl: "https://foundry.test", fetch, tenantId: "tenant-air", userId: "operator" });
      const runId = name.includes("Run") || name.includes("History") ? runIdOf(name) : "";
      const answer = await ({
        "open.profile": () => client.profile(), "open.agents": () => client.listAgents(),
        "open.agentView": () => client.agentView("air-agent@1.0.0"), "open.compositionView": () => client.compositionView("air-review@1.0.0"),
        "open.agentRun": () => client.agentRun(runId), "open.agentHistory": () => client.agentHistory(runId, { limit: 200 }),
        "open.compositionHistory": () => client.compositionHistory(runId, { limit: 200 })
      } as Record<string, () => Promise<unknown>>)[name]!();
      assert.deepEqual(answer, recorded(name).body, name);
      assert.equal(sent[0]?.url, `https://foundry.test${recorded(name).request.path}`, name);
      assert.deepEqual(sent[0]?.init?.headers, { "Content-Type": "application/json", "X-Unfurl-Tenant": "tenant-air", "X-Unfurl-User": "operator" }, name);
      assert.equal(client.identity, false);
    }
  });

  it("refuses to build without a tenant and user, which Foundry would refuse with TENANT_REQUIRED", async () => {
    assert.throws(() => createFoundryClient({ baseUrl: "https://foundry.test", tenantId: " ", userId: "u" }), /tenant and user/);
    assert.equal((recorded("open.tenantRequired").body as { code: string }).code, "TENANT_REQUIRED");
  });
});

describe("agent editing (wave 3)", () => {
  /** A client over one recorded slice-3 answer, on the recording's identity path. */
  function client3(name: string) {
    const replayed = replay(`slice3:${name}`);
    const secured = name.startsWith("secured.");
    return { ...replayed, client: createFoundryClient({ baseUrl: "https://foundry.test", fetch: replayed.fetch, tenantId: "tenant-air", userId: "operator",
      ...(secured ? { getAccessToken: async () => "token-1" } : {}) }) };
  }

  it("sends each editing call's method, path and body, and decodes the recorded answers, on both identity paths", async () => {
    for (const path of ["secured", "open"] as const) {
      const cases: [string, (client: ReturnType<typeof createFoundryClient>) => Promise<unknown>][] = [
        [`${path}.agentSource.created`, client => client.agentSource("answerer@1.0.0")],
        [`${path}.agentSource.deployment`, client => client.agentSource("air-agent@1.0.0")],
        [`${path}.validate.valid`, client => client.validateAgent(recorded(`slice3:${path}.validate.valid`).request.body as FoundryAgentRequest)],
        [`${path}.validate.issues`, client => client.validateAgent(recorded(`slice3:${path}.validate.issues`).request.body as FoundryAgentRequest)],
        [`${path}.create`, client => client.createAgent(recorded(`slice3:${path}.create`).request.body as FoundryAgentRequest)],
        [`${path}.agentStart.created`, client => client.startAgent("answerer@1.0.0", { userMessage: "hello" })],
        [`${path}.providers`, client => client.providers()],
        [`${path}.tools`, client => client.tools()]
      ];
      for (const [name, invoke] of cases) {
        const { client, sent } = client3(name);
        const expected = recorded(`slice3:${name}`);
        assert.deepEqual(await invoke(client), expected.body, name);
        assert.equal(sent[0]?.url, `https://foundry.test${expected.request.path}`, name);
        assert.equal(sent[0]?.init?.method, expected.request.method, name);
        if (expected.request.body !== undefined) assert.deepEqual(JSON.parse(String(sent[0]?.init?.body)), expected.request.body, name);
        assert.equal(sent[0]?.init?.headers?.["X-Unfurl-Tenant"], path === "open" ? "tenant-air" : undefined, name);
      }
    }
    const valid = recorded("slice3:secured.validate.valid").body as { valid: boolean; view: { source: string } };
    assert.equal(valid.valid, true);
    assert.equal(valid.view.source, "draft");
  });

  it("carries a refused save's issues, each at its element", async () => {
    for (const [name, status, code] of [["secured.create.invalid", 400, "INVALID_REQUEST"], ["secured.create.conflict", 409, "AGENT_VERSION_EXISTS"],
      ["open.create.conflict", 409, "AGENT_VERSION_EXISTS"]] as const) {
      const { client } = client3(name);
      await assert.rejects(client.createAgent(recorded(`slice3:${name}`).request.body as FoundryAgentRequest), (error: unknown) => {
        assert.ok(error instanceof FoundryApiError);
        assert.equal(error.status, status, name);
        assert.equal(error.code, code, name);
        assert.deepEqual(error.issues, (recorded(`slice3:${name}`).body as { issues: unknown }).issues, name);
        assert.equal(error.permission, "foundry.agent.create");
        return true;
      });
    }
    const conflict = recorded("slice3:secured.create.conflict").body as { issues: { path: string }[] };
    assert.deepEqual(conflict.issues.map(issue => issue.path), ["/definition/version"]);
    const forbidden = client3("secured.validate.forbidden");
    await assert.rejects(forbidden.client.validateAgent(recorded("slice3:secured.validate.forbidden").request.body as FoundryAgentRequest),
      (error: unknown) => error instanceof FoundryApiError && error.status === 403 && error.issues.length === 0
        && foundryErrorMessage(error).includes("foundry.agent.create"));
  });

  it("knows whether a profile serves agent authoring, from its routes", () => {
    assert.ok(servesAgentAuthoring(recorded("slice3:secured.profile").body as FoundryProfile));
    assert.ok(servesAgentAuthoring(recorded("slice3:open.profile").body as FoundryProfile));
    assert.ok(!servesAgentAuthoring(recorded("slice3:readonly.profile").body as FoundryProfile));
    assert.equal(recorded("slice3:readonly.agentSource").status, 404);
  });

  it("refuses to start without an agent reference, before sending", async () => {
    const { client, sent } = client3("secured.agentStart.created");
    await assert.rejects(client.startAgent(" ", {}), /agentRef is required/);
    assert.equal(sent.length, 0);
  });
});

describe("composition editing (wave 4)", () => {
  /** A client over one recorded slice-4 answer, on the recording's identity path. */
  function client4(name: string) {
    const replayed = replay(`slice4:${name}`);
    const secured = name.startsWith("secured.");
    return { ...replayed, client: createFoundryClient({ baseUrl: "https://foundry.test", fetch: replayed.fetch, tenantId: "tenant-air", userId: "operator",
      ...(secured ? { getAccessToken: async () => "token-1" } : {}) }) };
  }
  /** The request body a recording sent, as a composition create request. */
  const sentRequest = (name: string) => recorded(`slice4:${name}`).request.body as FoundryCompositionRequest;

  it("sends each composition call's method, path and body, and decodes the recorded answers, on both identity paths", async () => {
    for (const path of ["secured", "open"] as const) {
      const cases: [string, (client: ReturnType<typeof createFoundryClient>) => Promise<unknown>][] = [
        [`${path}.compositions.created`, client => client.listCompositions()],
        [`${path}.compositionSource.deployment`, client => client.compositionSource("air-review@1.0.0")],
        [`${path}.compositionSource.created`, client => client.compositionSource("triage@1.0.0")],
        [`${path}.validate.namedRouter`, client => client.validateComposition(sentRequest(`${path}.validate.namedRouter`))],
        [`${path}.validate.valid`, client => client.validateComposition(sentRequest(`${path}.validate.valid`))],
        [`${path}.create`, client => client.createComposition(sentRequest(`${path}.create`))],
        [`${path}.start.routed`, client => client.startComposition("triage@1.0.0", { userMessage: "hello" })],
        [`${path}.start.unroutable`, client => client.startComposition("triage@1.1.0", { userMessage: "hello" })]
      ];
      for (const [name, invoke] of cases) {
        const { client, sent } = client4(name);
        const expected = recorded(`slice4:${name}`);
        assert.deepEqual(await invoke(client), expected.body, name);
        assert.equal(sent[0]?.url, `https://foundry.test${expected.request.path}`, name);
        assert.equal(sent[0]?.init?.method, expected.request.method, name);
        if (expected.request.body !== undefined) assert.deepEqual(JSON.parse(String(sent[0]?.init?.body)), expected.request.body, name);
        assert.equal(sent[0]?.init?.headers?.["X-Unfurl-Tenant"], path === "open" ? "tenant-air" : undefined, name);
      }
    }
    const valid = recorded("slice4:secured.validate.valid").body as { valid: boolean; view: { source: string; pattern: string } };
    assert.equal(valid.valid, true);
    assert.deepEqual([valid.view.source, valid.view.pattern], ["draft", "ROUTER"]);
  });

  it("names the trusted caller in the start's body only without identity, as Foundry requires on each path", async () => {
    const secured = client4("secured.start.routed");
    await secured.client.startComposition("triage@1.0.0", { userMessage: "hello" });
    assert.equal(JSON.parse(String(secured.sent[0]?.init?.body)).context, undefined);
    const open = client4("open.start.routed");
    await open.client.startComposition("triage@1.0.0", { userMessage: "hello" });
    assert.deepEqual(JSON.parse(String(open.sent[0]?.init?.body)).context, { tenantId: "tenant-air", userId: "operator" });
    // What Foundry answers otherwise: a supplied context refused with identity, a missing one refused without it.
    assert.equal(recorded("slice4:secured.start.contextSupplied").status, 400);
    assert.match(String((recorded("slice4:secured.start.contextSupplied").body as { error: string }).error), /must not be supplied/);
    assert.equal((recorded("slice4:open.start.noContext").body as { code: string }).code, "INVALID_REQUEST");
  });

  it("carries a refused save's issues, each at its element, and a refused start's permission", async () => {
    for (const [name, status, code] of [["secured.create.invalid", 400, "INVALID_REQUEST"], ["open.create.invalid", 400, "INVALID_REQUEST"],
      ["secured.create.conflict", 409, "COMPOSITION_VERSION_EXISTS"], ["open.create.conflict", 409, "COMPOSITION_VERSION_EXISTS"]] as const) {
      const { client } = client4(name);
      await assert.rejects(client.createComposition(sentRequest(name)), (error: unknown) => {
        assert.ok(error instanceof FoundryApiError);
        assert.equal(error.status, status, name);
        assert.equal(error.code, code, name);
        assert.deepEqual(error.issues, (recorded(`slice4:${name}`).body as { issues: unknown }).issues, name);
        assert.equal(error.permission, "foundry.composition.create");
        return true;
      });
    }
    const invalid = recorded("slice4:secured.create.invalid").body as { issues: { code: string; path: string }[] };
    assert.deepEqual(invalid.issues.map(issue => `${issue.code}@${issue.path}`), ["CONDITION_INVALID@/definition/edges/0/when",
      "ROUTING_INVALID@/definition/routing/onNoRoute", "ROUTING_INVALID@/definition/routing/maxBranches",
      "COMPOSITION_AGENT_UNRESOLVED@/definition/tasks/1/target/agentRef"]);
    const forbidden = client4("secured.start.forbidden");
    await assert.rejects(forbidden.client.startComposition("triage@1.0.0", { userMessage: "hello" }),
      (error: unknown) => error instanceof FoundryApiError && error.status === 403 && foundryErrorMessage(error).includes("foundry.composition.start"));
  });

  it("knows whether a profile lists compositions and serves their authoring, from its routes", () => {
    for (const name of ["slice4:secured.profile", "slice4:open.profile"]) {
      assert.ok(servesCompositionListing(recorded(name).body as FoundryProfile), name);
      assert.ok(servesCompositionAuthoring(recorded(name).body as FoundryProfile), name);
    }
    const readonly = recorded("slice4:readonly.profile").body as FoundryProfile;
    assert.ok(servesCompositionListing(readonly));
    assert.ok(!servesCompositionAuthoring(readonly));
    assert.equal(recorded("slice4:readonly.compositionSource").status, 404);
    assert.equal(recorded("slice4:readonly.validate").status, 405);
    // A slice-1 Foundry serves composition views without their listing.
    assert.ok(!servesCompositionListing(recorded("secured.profile").body as FoundryProfile));
  });

  it("refuses to start without a composition reference, before sending", async () => {
    const { client, sent } = client4("secured.start.routed");
    await assert.rejects(client.startComposition(" ", {}), /compositionRef is required/);
    assert.equal(sent.length, 0);
  });
});

describe("durable views (wave 2)", () => {
  /** A client over one recorded slice-2 answer, on the recording's identity path. */
  function client2(name: string) {
    const replayed = replay(`slice2:${name}`);
    const secured = name.startsWith("secured.");
    return { ...replayed, client: createFoundryClient({ baseUrl: "https://foundry.test", fetch: replayed.fetch, tenantId: "tenant-air", userId: "operator",
      ...(secured ? { getAccessToken: async () => "token-2" } : {}) }) };
  }
  /** The request body a recording sent. */
  const sentBody = (name: string) => recorded(`slice2:${name}`).request.body as Record<string, string> & { readonly signal: Record<string, unknown> };
  type Call = [string, (client: ReturnType<typeof createFoundryClient>, body: ReturnType<typeof sentBody>) => Promise<unknown>];

  /** Every call made the way the recording made it: same method, path and body, and the recorded answer decoded as is. */
  async function checkCalls(cases: readonly Call[]) {
    for (const [name, invoke] of cases) {
      const { client, sent } = client2(name);
      const expected = recorded(`slice2:${name}`);
      assert.deepEqual(await invoke(client, sentBody(name)), expected.body, name);
      assert.equal(decodeURIComponent(sent[0]!.url), `https://foundry.test${expected.request.path}`, name);
      assert.equal(sent[0]?.init?.method, expected.request.method, name);
      if (expected.request.body !== undefined) assert.deepEqual(JSON.parse(String(sent[0]?.init?.body)), expected.request.body, name);
      assert.equal(sent[0]?.init?.headers?.["X-Unfurl-Tenant"], name.startsWith("open.") ? "tenant-air" : undefined, name);
    }
  }

  it("reads waits and approvals, and sends each decision to its route with its body, on both identity paths", async () => {
    for (const path of ["secured", "open"] as const) {
      await checkCalls([
        [`${path}.waits.pending`, client => client.waits({ limit: 50 })],
        [`${path}.waits.approvalOnly`, client => client.waits({ limit: 50, kind: ["APPROVAL"] })],
        [`${path}.waits.harnessResolved`, client => client.waits({ limit: 50, kind: ["CLARIFICATION", "ESCALATION"] })],
        [`${path}.approvals.pending`, client => client.approvals({ status: "PENDING", limit: 500 })],
        [`${path}.approvals.approved`, client => client.approvals({ status: "APPROVED", limit: 500 })],
        [`${path}.resolveApproval.approve`, (client, body) => client.resolveApproval(body.approvalId!, "APPROVE")],
        [`${path}.resolveApproval.deny`, (client, body) => client.resolveApproval(body.approvalId!, "DENY")],
        [`${path}.resolveApproval.harnessChild`, (client, body) => client.resolveApproval(body.approvalId!, "APPROVE")],
        [`${path}.resolveApproval.harnessChildDeny`, (client, body) => client.resolveApproval(body.approvalId!, "DENY")],
        [`${path}.cancelAgent`, (client, body) => client.cancelAgent(body.runId!)],
        [`${path}.cancelHarness`, (client, body) => client.cancelHarness(body.runId!)],
        [`${path}.resumeHarness.clarification`, (client, body) => client.resumeHarness(body.runId!, body.signal)],
        [`${path}.resumeHarness.escalation`, (client, body) => client.resumeHarness(body.runId!, body.signal)],
        [`${path}.resumeComposition.retry`, (client, body) => client.resolveCompositionWait(body.runId!, body.waitRef!, "RETRY")],
        [`${path}.resumeComposition.fail`, (client, body) => client.resolveCompositionWait(body.runId!, body.waitRef!, "FAIL")],
        [`${path}.resumeComposition.abandon`, (client, body) => client.resolveCompositionWait(body.runId!, body.waitRef!, "FAIL")],
        // Continuing a tool call, granting a harness's own approval, a child's RESUME and a RETAKE that takes the activation
        // over: without identity no permission is checked, continuations included (Foundry slice 5).
        [`${path}.continueAgentTool`, (client, body) => client.continueAgentTool({ runId: body.runId!, phaseId: body.phaseId!,
          toolCallId: body.toolCallId!, approvalId: body.approvalId! })],
        [`${path}.continueHarnessTool`, (client, body) => client.continueHarnessTool(body.harnessRunId!, { runId: body.runId!,
          phaseId: body.phaseId!, toolCallId: body.toolCallId!, approvalId: body.approvalId! })],
        [`${path}.approveHarness`, (client, body) => client.approveHarness(body.runId!, body.waitRef!)],
        [`${path}.resumeHarness.approval`, (client, body) => client.resumeHarness(body.runId!, body.signal)],
        [`${path}.resumeComposition.resume`, (client, body) => client.resolveCompositionWait(body.runId!, body.waitRef!, "RESUME")],
        [`${path}.resumeComposition.retake`, (client, body) => client.resolveCompositionWait(body.runId!, body.waitRef!, "RETAKE")]
      ]);
      // The harness grant's token is in its answer only, and the resume that follows sends it.
      const grant = recorded(`slice2:${path}.approveHarness`).body as { approvalToken: string };
      assert.match(grant.approvalToken, /^[0-9a-f]{64}$/, path);
      assert.equal(sentBody(`${path}.resumeHarness.approval`).signal.approvalToken, grant.approvalToken, path);
    }
  });

  it("names the trusted caller in a composition decision's body only without identity", async () => {
    assert.equal(sentBody("secured.resumeComposition.retry").context, undefined);
    assert.deepEqual(sentBody("open.resumeComposition.retry").context, { tenantId: "tenant-air", userId: "operator" });
  });

  it("types each refused decision with Foundry's code, reason and the route's permission", async () => {
    const cases = [
      ["resolveApproval.stale", 409, "CONFLICT", "foundry.approval.resolve", (client: ReturnType<typeof createFoundryClient>, body: ReturnType<typeof sentBody>) =>
        client.resolveApproval(body.approvalId!, "APPROVE")],
      ["resumeComposition.invalid", 400, "WAIT_DECISION_INVALID", "foundry.composition.resume", (client: ReturnType<typeof createFoundryClient>, body: ReturnType<typeof sentBody>) =>
        client.resolveCompositionWait(body.runId!, body.waitRef!, "RETAKE")],
      ["resumeComposition.stale", 409, "WAIT_ALREADY_RESOLVED", "foundry.composition.resume", (client: ReturnType<typeof createFoundryClient>, body: ReturnType<typeof sentBody>) =>
        client.resolveCompositionWait(body.runId!, body.waitRef!, "FAIL")],
      ["resumeComposition.fenceUnavailable", 409, "FENCE_UNAVAILABLE", "foundry.composition.resume", (client: ReturnType<typeof createFoundryClient>, body: ReturnType<typeof sentBody>) =>
        client.resolveCompositionWait(body.runId!, body.waitRef!, "RETAKE")]
    ] as const;
    for (const path of ["secured", "open"] as const) {
      for (const [suffix, status, code, permission, invoke] of cases) {
        const name = `${path}.${suffix}`;
        const { client } = client2(name);
        await assert.rejects(invoke(client, sentBody(name)), (error: unknown) => {
          assert.ok(error instanceof FoundryApiError, name);
          assert.equal(error.status, status, name);
          assert.equal(error.code, code, name);
          assert.equal(error.reason, (recorded(`slice2:${name}`).body as { error: string }).error, name);
          assert.equal(error.permission, permission, name);
          return true;
        });
      }
    }
  });

  it("decodes histories by source: every completeness state recorded from stored events, and checkpoints without the store", async () => {
    const expectations = [
      ["secured.agentHistory.waiting", "OPEN", []],
      ["secured.agentHistory.completed", "COMPLETE", []],
      ["secured.compositionHistory.recovered", "OPEN", ["RECOVERY"]],
      ["secured.compositionHistory.abandoned", "INCOMPLETE", ["RECOVERY"]],
      ["open.compositionHistory.failedByDecision", "COMPLETE", []]
    ] as const;
    for (const [name, completeness, reasons] of expectations) {
      const composition = name.includes("composition");
      const { client } = client2(name);
      const history: FoundryHistory<{ readonly runId: string }> = composition
        ? await client.compositionHistory(runIdOf(`slice2:${name}`), { limit: 200 })
        : await client.agentHistory(runIdOf(`slice2:${name}`), { limit: 200 });
      assert.ok(isEventHistory(history), name);
      assert.equal(history.completeness, completeness, name);
      assert.deepEqual(history.details.map(detail => detail.reason), reasons, name);
      assert.ok(history.run !== null && history.run.runId === runIdOf(`slice2:${name}`), `${name}: the run is on the page`);
      assert.ok(history.events.length > 0 && history.events.every(event => typeof event.type === "string" && typeof event.epoch === "number"), name);
    }
    const { client } = client2("plain.agentHistory");
    const checkpoint = await client.agentHistory(runIdOf("slice2:plain.agentHistory"), { limit: 200 });
    assert.ok(!isEventHistory(checkpoint));
    assert.equal(checkpoint.completeness, null);
    assert.ok(checkpoint.timeline.length > 0);
  });

  it("names the permissions Foundry checks underneath a route, and only for the routes that have them", () => {
    assert.deepEqual(permissionsUnderneath("/management/harness/continue-tool"), ["foundry.agent.resume"]);
    for (const route of ["/management/agents/continue-tool", "/management/harness/resume", "/compositions/resume", "/nowhere"]) {
      assert.deepEqual(permissionsUnderneath(route), [], route);
    }
    // A refusal of the harness continuation (derived: Foundry's 403 envelope, which says only "operation is not permitted").
    const denied = new FoundryApiError("POST /management/harness/continue-tool: 403", 403, { error: "operation is not permitted", code: "FORBIDDEN" },
      "continueHarnessTool", FOUNDRY_OPERATIONS.continueHarnessTool.permission);
    assert.deepEqual(denied.underneath, ["foundry.agent.resume"]);
    assert.equal(foundryErrorMessage(denied),
      "Not permitted: this needs the foundry.harness.resume permission, and foundry.agent.resume, which Foundry also checks: operation is not permitted");
  });

  it("knows whether a profile serves the waits list, from its routes", () => {
    for (const name of ["slice2:secured.profile", "slice2:open.profile", "slice2:plain.profile"]) {
      assert.ok(servesWaits(recorded(name).body as FoundryProfile), name);
    }
    // A slice-1 Foundry lists no waits.
    assert.ok(!servesWaits(recorded("secured.profile").body as FoundryProfile));
  });
});

describe("route table", () => {
  it("matches Foundry's served OpenAPI (slice 2 with the EVENTS history's run): every method, path and permission", () => {
    const openapi = recorded("slice2:secured.openapi").body as { paths: Record<string, Record<string, { "x-dcp-permission"?: string }>> };
    for (const [name, operation] of Object.entries(FOUNDRY_OPERATIONS)) {
      const documented = openapi.paths[operation.path]?.[operation.method.toLowerCase()];
      assert.ok(documented, `${name}: ${operation.method} ${operation.path} is served`);
      assert.equal(documented["x-dcp-permission"], operation.permission, name);
    }
  });

  it("refuses a page Foundry would refuse, and a blank path parameter, before sending", async () => {
    const { fetch, sent } = replay("secured.agentHistory");
    const client = createFoundryClient({ baseUrl: "https://foundry.test", fetch, tenantId: "t", userId: "u" });
    await assert.rejects(client.agentHistory("r", { limit: 0 }), /limit must be/);
    await assert.rejects(client.agentHistory("r", { limit: 501 }), /limit must be/);
    await assert.rejects(client.agentView(" "), /agentRef is required/);
    assert.equal(sent.length, 0);
  });
});

describe("helpers", () => {
  it("reads Foundry's epoch-second instants and ISO strings", () => {
    const run = recorded("secured.agentRun").body as { createdAt: number };
    assert.equal(typeof run.createdAt, "number");
    // Date keeps whole milliseconds: the fraction below a millisecond is dropped.
    assert.equal(instantToDate(run.createdAt)!.getTime(), Math.trunc(run.createdAt * 1000));
    assert.equal(instantToDate("2026-12-08T10:00:00Z")!.toISOString(), "2026-12-08T10:00:00.000Z");
    assert.equal(instantToDate(null), null);
    assert.throws(() => instantToDate("yesterday"), /not a Foundry instant/);
  });

  it("knows terminal statuses, composition serving and exact references", () => {
    assert.ok(isTerminalRunStatus("COMPLETED") && isTerminalRunStatus("FAILED") && isTerminalRunStatus("CANCELLED"));
    assert.ok(!isTerminalRunStatus("RUNNING") && !isTerminalRunStatus("WAITING") && !isTerminalRunStatus("PENDING"));
    assert.ok(servesCompositionViews(recorded("secured.profile").body as FoundryProfile));
    const withoutCompositions = { ...(recorded("secured.profile").body as FoundryProfile), routes: ["GET /management/agents"] };
    assert.ok(!servesCompositionViews(withoutCompositions));
    assert.deepEqual(parseExactRef("air-agent@1.0.0"), { id: "air-agent", version: "1.0.0" });
    for (const bad of ["air-agent", "@1", "x@", "a@b@c"]) assert.throws(() => parseExactRef(bad), /exact id@version/, bad);
  });
});
