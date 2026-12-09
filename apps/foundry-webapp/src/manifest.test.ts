import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assertValidComponentWebappManifest } from "@unfurl/component-manifest";
import { FOUNDRY_OPERATIONS } from "@unfurl/foundry-client";
import { foundryWebappManifest } from "./manifest.js";
import { resolveStandaloneConfig, standaloneClient } from "./standalone.js";
import { recorded } from "./testSupport.js";

describe("the webapp manifest", () => {
  it("is a valid component webapp manifest", () => {
    assert.doesNotThrow(() => assertValidComponentWebappManifest(foundryWebappManifest));
  });

  it("asks for exactly the permission the real Foundry enforces on the first screen's route", () => {
    const openapi = recorded("secured.openapi").body as { paths: Record<string, Record<string, { "x-dcp-permission"?: string }>> };
    const enforced = openapi.paths[FOUNDRY_OPERATIONS.listAgents.path]?.get?.["x-dcp-permission"];
    assert.equal(enforced, "foundry.agent.discover");
    assert.deepEqual(foundryWebappManifest.webapp.permissions, [enforced]);
  });
});

describe("the standalone configuration", () => {
  const base = { mode: "standalone", componentBaseUrl: "/foundry", themeId: "unfurl-light", tenantId: "tenant-air", userId: "operator" };

  it("accepts identity in the contract with a token source, and identity absent without one", () => {
    const withIdentity = resolveStandaloneConfig({ ...base, authMode: "oidc", getAccessToken: async () => "t" });
    assert.ok(withIdentity.ok);
    assert.equal(withIdentity.ok && standaloneClient(withIdentity.config).identity, true);
    const without = resolveStandaloneConfig({ ...base, authMode: "none" });
    assert.ok(without.ok);
    assert.equal(without.ok && standaloneClient(without.config).identity, false);
  });

  it("refuses identity in the contract without a token source, never downgrading it", () => {
    const resolution = resolveStandaloneConfig({ ...base, authMode: "oidc" });
    assert.equal(resolution.ok, false);
    assert.match(!resolution.ok ? resolution.reason : "", /no getAccessToken: Foundry is not started without it/);
  });

  it("refuses a mode outside the contract's two, a missing field, and no configuration", () => {
    const reasons = [
      resolveStandaloneConfig({ ...base, authMode: "dev" }),
      resolveStandaloneConfig({ ...base, authMode: "none", tenantId: " " }),
      resolveStandaloneConfig({ ...base, mode: "hosted", authMode: "none" }),
      resolveStandaloneConfig(undefined)
    ].map(resolution => (resolution.ok ? "accepted" : resolution.reason));
    assert.match(reasons[0]!, /authMode must be "oidc" .* or "none" .*, not "dev"/);
    assert.equal(reasons[1], "The configuration needs tenantId.");
    assert.equal(reasons[2], "The configuration's mode must be \"standalone\".");
    assert.match(reasons[3]!, /must set window\.unfurlFoundry/);
  });
});
