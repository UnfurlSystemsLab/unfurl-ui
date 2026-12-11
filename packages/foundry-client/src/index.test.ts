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
  isTerminalRunStatus,
  parseExactRef,
  servesAgentAuthoring,
  servesCompositionAuthoring,
  servesCompositionListing,
  servesCompositionViews,
  servesSupervisors,
  isWorkerWait,
  type FoundryAgentRequest,
  type FoundryCompositionRequest,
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
 * The answers recorded from Foundry built from Phase 10 slice 5 (fixtures/foundry-slice5-recorded.json): supervisors, their
 * composition runs and worker waits on both identity paths, with a delegating provider stub; looked up as `slice5:<name>`.
 */
const SLICE5 = JSON.parse(readFileSync(new URL("../fixtures/foundry-slice5-recorded.json", import.meta.url), "utf8")) as Record<string, Recorded & {
  readonly request: { readonly body?: unknown };
}>;

/** Lookup helper: one recorded answer by name (`slice3:`, `slice4:` and `slice5:` for those slices' recordings). */
function recorded(name: string): Recorded & { readonly request: { readonly body?: unknown } } {
  const entry = name.startsWith("slice3:") ? SLICE3[name.slice("slice3:".length)]
    : name.startsWith("slice4:") ? SLICE4[name.slice("slice4:".length)]
    : name.startsWith("slice5:") ? SLICE5[name.slice("slice5:".length)] : RECORDED[name];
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

describe("supervisors (wave 5)", () => {
  /** A client over one recorded slice-5 answer, on the recording's identity path. */
  function client5(name: string) {
    const replayed = replay(`slice5:${name}`);
    return createFoundryClient({ baseUrl: "https://foundry.test", fetch: replayed.fetch, tenantId: "tenant-air", userId: "operator",
      ...(name.startsWith("secured.") ? { getAccessToken: async () => "token-1" } : {}) });
  }

  it("decodes a task's agent run, an agent tool's worker run and a worker wait, on both identity paths", async () => {
    for (const path of ["secured", "open"] as const) {
      const composition = await client5(`${path}.history.supervised`).compositionHistory(runIdOf(`slice5:${path}.history.supervised`), { limit: 200 });
      const task = composition.run.tasks[0]!;
      assert.equal(task.taskId, "supervise", path);
      assert.ok(task.childRunId && task.activationId?.startsWith(`${composition.run.runId}/a`), path);

      const supervisor = await client5(`${path}.agentHistory.supervisor`).agentHistory(task.childRunId, { limit: 200 });
      const calls = supervisor.timeline.filter(entry => entry.type === "CALL" && entry.delegation !== undefined);
      assert.equal(calls.length, 1, path);
      const delegation = calls[0]!.type === "CALL" ? calls[0]!.delegation! : undefined;
      assert.equal(delegation?.workerRef, "air-agent@1.0.0", path);
      assert.ok(delegation?.activationId.startsWith(`${task.childRunId}/act/`), path);

      const waiting = await client5(`${path}.agentRun.waitingSupervisor`).agentRun(runIdOf(`slice5:${path}.agentRun.waitingSupervisor`));
      const wait = waiting.phases[0]!.toolWait!;
      assert.ok(isWorkerWait(wait), path);
      assert.equal(wait.toolName, "agent:desk-checker@1.0.0", path);
      assert.equal(wait.approvalId, null, path);
      const worker = await client5(`${path}.agentRun.waitingWorker`).agentRun(wait.childRunId!);
      assert.equal(worker.phases[0]!.toolWait!.waitKind, "APPROVAL", path);
      assert.ok(!isWorkerWait(worker.phases[0]!.toolWait!), path);
    }
  });

  it("knows a Foundry runs supervisors from its continue-worker route (slice 5), and one before it does not", () => {
    for (const name of ["slice5:secured.profile", "slice5:open.profile"]) assert.ok(servesSupervisors(recorded(name).body as FoundryProfile), name);
    for (const name of ["slice4:secured.profile", "slice4:open.profile"]) assert.ok(!servesSupervisors(recorded(name).body as FoundryProfile), name);
  });

  it("reads a tool wait recorded before slice 5, which has no waitKind, as an approval", async () => {
    const run = recorded("secured.agentRun").body as { phases: { toolWait: unknown }[] };
    assert.ok(run.phases.every(phase => phase.toolWait === null || !isWorkerWait(phase.toolWait as never)));
    assert.ok(!isWorkerWait({ toolCallId: "c", approvalId: "a", toolName: "t" }));
  });
});

describe("route table", () => {
  it("matches Foundry's served OpenAPI (slices 4 and 5): every method, path and permission", () => {
    for (const recording of ["slice4:secured.openapi", "slice5:secured.openapi"]) {
      const openapi = recorded(recording).body as { paths: Record<string, Record<string, { "x-dcp-permission"?: string }>> };
      for (const [name, operation] of Object.entries(FOUNDRY_OPERATIONS)) {
        const documented = openapi.paths[operation.path]?.[operation.method.toLowerCase()];
        assert.ok(documented, `${recording} ${name}: ${operation.method} ${operation.path} is served`);
        assert.equal(documented["x-dcp-permission"], operation.permission, `${recording} ${name}`);
      }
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
