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
  servesCompositionViews,
  type FoundryAgentRequest,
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

/** Lookup helper: one recorded answer by name (`slice3:` for the slice-3 recordings). */
function recorded(name: string): Recorded & { readonly request: { readonly body?: unknown } } {
  const entry = name.startsWith("slice3:") ? SLICE3[name.slice("slice3:".length)] : RECORDED[name];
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

describe("route table", () => {
  it("matches Foundry's served OpenAPI (slice 3): every method, path and permission", () => {
    const openapi = recorded("slice3:secured.openapi").body as { paths: Record<string, Record<string, { "x-dcp-permission"?: string }>> };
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
