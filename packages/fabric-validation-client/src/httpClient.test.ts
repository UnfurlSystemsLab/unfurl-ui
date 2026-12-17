import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { studioApiExampleSession, DEFAULT_STUDIO_REQUEST_TIMEOUT_MS, StudioApiError, createHttpStudioFabricClient, createMockStudioApiFetch, isDeploymentSecretKey, type FetchLike } from "./index.js";

describe("HTTP Studio Fabric client", () => {
  /** Upload keeps binary bytes in the authenticated body and returns an immutable reference for environment binding. */
  it("uploads runtime ZIP bytes with tenant scope and bounds empty inputs", async () => {
    let sent: unknown;
    const client = createHttpStudioFabricClient({ baseUrl: "http://fabric.test", fetch: async (url, init) => {
      assert.equal(String(url), "http://fabric.test/studio/tenants/tenant/deployment-runtime-inputs");
      assert.equal(new Headers(init?.headers).get("X-Unfurl-Tenant"), "tenant");
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ reference: "sha256:" + "a".repeat(64) }));
    } });
    assert.equal((await client.uploadDeploymentRuntimeInput!({ tenantId: "tenant", archive: new Blob(["zip-bytes"]) })).reference, "sha256:" + "a".repeat(64));
    assert.deepEqual(sent, { archiveBase64: btoa("zip-bytes") });
    await assert.rejects(client.uploadDeploymentRuntimeInput!({ tenantId: "tenant", archive: new Blob([]) }), /1..16 MiB/);
  });

  it("sends deployment commands with exact scope, policy and idempotency identity", async () => {
    const calls: { url: string; body: unknown }[] = [];
    const client = createHttpStudioFabricClient({ baseUrl: "http://fabric.test", fetch: async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response("{}", { status: 202, headers: { "Content-Type": "application/json" } });
    } });
    const scope = { tenantId: "tenant", assemblyId: "assembly", sessionId: "session" };
    await client.deploySession!({ ...scope, environment: "dev", operationId: "operation", contractHash: "contract", environmentHash: "environment" });
    assert.equal(calls[0]!.url, "http://fabric.test/studio/tenants/tenant/assemblies/assembly/sessions/session/deployments");
    assert.deepEqual(calls[0]!.body, { environment: "dev", operationId: "operation", contractHash: "contract", environmentHash: "environment" });
  });
  it("provisions deployment secrets only in a write body and reads availability metadata only", async () => {
    const calls: { url: string; method: string; tenant: string | null; body: unknown }[] = [];
    const client = createHttpStudioFabricClient({ baseUrl: "http://fabric.test", fetch: async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET", tenant: new Headers(init?.headers).get("X-Unfurl-Tenant"),
        body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify({ revision: "opaque-revision", configuredNames: ["CREDENTIAL_KEY"] }), { headers: { "Content-Type": "application/json" } });
    } });
    const scope = { tenantId: "a", environment: "local" };
    const status = await client.getDeploymentSecrets!(scope);
    assert.deepEqual(status, { revision: "opaque-revision", configuredNames: ["CREDENTIAL_KEY"] });
    await client.saveDeploymentSecret!({ ...scope, name: "CREDENTIAL_KEY", expectedRevision: "", value: "synthetic-private-value" });
    await client.removeDeploymentSecret!({ ...scope, name: "CREDENTIAL_KEY", expectedRevision: "opaque-revision" });
    assert.deepEqual(calls.map(call => call.method), ["GET", "PUT", "DELETE"]);
    assert.ok(calls.every(call => call.tenant === "a" && !call.url.includes("synthetic-private-value")));
    assert.deepEqual(calls[1]!.body, { expectedRevision: "", value: "synthetic-private-value" });
    assert.equal(calls[2]!.url, "http://fabric.test/studio/tenants/a/deployment-environments/local/secrets/CREDENTIAL_KEY?expectedRevision=opaque-revision");
    // A secret:// reference contains "/": it travels in the PUT body and the DELETE query, never the path.
    await client.saveDeploymentSecret!({ ...scope, name: "secret://a/providers/gemini", expectedRevision: "r1", value: "synthetic-private-value" });
    await client.removeDeploymentSecret!({ ...scope, name: "secret://a/providers/gemini", expectedRevision: "r2" });
    assert.equal(calls[3]!.url, "http://fabric.test/studio/tenants/a/deployment-environments/local/secrets");
    assert.deepEqual(calls[3]!.body, { reference: "secret://a/providers/gemini", expectedRevision: "r1", value: "synthetic-private-value" });
    assert.equal(calls[4]!.url, "http://fabric.test/studio/tenants/a/deployment-environments/local/secrets?reference=secret%3A%2F%2Fa%2Fproviders%2Fgemini&expectedRevision=r2");
    assert.ok(isDeploymentSecretKey("secret://a/providers/gemini") && isDeploymentSecretKey("CREDENTIAL_KEY"));
    assert.ok(!isDeploymentSecretKey("secret://a") && !isDeploymentSecretKey("secret://a/../x") && !isDeploymentSecretKey("plain value"));
    const fixture = createHttpStudioFabricClient({ baseUrl: "http://fixture.test", fetch: createMockStudioApiFetch() });
    await assert.rejects(fixture.getDeploymentSecrets!(scope), (failure: unknown) => {
      assert.ok(failure instanceof StudioApiError); assert.match(JSON.stringify(failure.body), /fixture mode/); return true;
    });
  });
  it("keeps signing generation and public fingerprint approval tenant-scoped and separate", async () => {
    const calls: { path: string; method: string; body: unknown; tenant: string | null }[] = [];
    const status = { configured: true, source: "TENANT", fingerprint: "a".repeat(64), publicKeyPem: "PUBLIC", trusted: false };
    const client = createHttpStudioFabricClient({ baseUrl: "http://fabric.test", defaultTenantId: "other", fetch: async (input, init) => {
      calls.push({ path: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined,
        tenant: new Headers(init?.headers).get("X-Unfurl-Tenant") });
      return new Response(JSON.stringify(status), { headers: { "Content-Type": "application/json" } });
    } });
    assert.deepEqual(await client.getSigningKey!({ tenantId: "tenant-a" }), status);
    await client.generateSigningKey!({ tenantId: "tenant-a" });
    await client.trustSigningKey!({ tenantId: "tenant-a", fingerprint: status.fingerprint });
    assert.deepEqual(calls, [
      { path: "http://fabric.test/studio/tenants/tenant-a/signing-key", method: "GET", body: undefined, tenant: "tenant-a" },
      { path: "http://fabric.test/studio/tenants/tenant-a/signing-key", method: "POST", body: {}, tenant: "tenant-a" },
      { path: "http://fabric.test/studio/tenants/tenant-a/signing-key/trust", method: "POST", body: { fingerprint: status.fingerprint }, tenant: "tenant-a" }
    ]);
    const fixture = createHttpStudioFabricClient({ baseUrl: "http://fixture.test", fetch: createMockStudioApiFetch() });
    await assert.rejects(fixture.generateSigningKey!({ tenantId: "tenant-a" }), (error: unknown) => {
      assert.ok(error instanceof StudioApiError);
      assert.match(JSON.stringify(error.body), /fixture mode/);
      return true;
    });
  });
  it("forks explicitly configured release fixtures into a fresh scoped session", async () => {
    const release = { id: "foundry", uri: "urn:test:foundry", version: "1.0.0", family: "foundry-only", profile: "default" };
    const client = createHttpStudioFabricClient({ baseUrl: "http://fixture.test", fetch: createMockStudioApiFetch({
      publishedAssemblies: [release], publishedAssemblyForks: { foundry: { session: studioApiExampleSession,
        origin: { uri: release.uri, version: release.version, definitionYaml: "fixture source", needsYaml: "fixture needs" } } }
    }) });
    const request = { tenantId: "tenant-local", assemblyId: "extended", releaseId: "foundry", displayName: "Extended" };
    assert.deepEqual(await client.listPublishedAssemblies!({ tenantId: request.tenantId }), [release]);
    const fork = await client.forkPublishedAssembly!(request);
    assert.equal(fork.session.assemblyId, "extended");
    assert.deepEqual(fork.session.compileRecords, []);
    assert.equal((await client.loadReleaseOrigin!(request)).uri, release.uri);
    await assert.rejects(client.forkPublishedAssembly!(request), (error: unknown) => {
      assert.ok(error instanceof StudioApiError);
      assert.match(JSON.stringify(error.body), /ASSEMBLY_EXISTS/);
      return true;
    });
  });

  it("serves release fixture routes explicitly without claiming live verification", async () => {
    const client = createHttpStudioFabricClient({ baseUrl: "http://fixture.test", fetch: createMockStudioApiFetch() });
    assert.deepEqual(await client.listPublishedAssemblies!({ tenantId: "tenant-local" }), []);
    assert.deepEqual(await client.loadReleaseOrigin!({ tenantId: "tenant-local", assemblyId: "new" }), {});
    await assert.rejects(client.forkPublishedAssembly!({ tenantId: "tenant-local", assemblyId: "new", releaseId: "unknown", displayName: "New" }), (error: unknown) => {
      assert.ok(error instanceof StudioApiError);
      assert.match(JSON.stringify(error.body), /RELEASE_UNKNOWN/);
      return true;
    });
  });

  it("scopes published release listing and fork requests without exposing repository paths", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({ baseUrl: "http://fabric.local", fetch: fakeFetch(calls, {}) });
    await client.listPublishedAssemblies!({ tenantId: "tenant a" });
    await client.forkPublishedAssembly!({ tenantId: "tenant a", assemblyId: "new draft", releaseId: "foundry", displayName: "Extended" });
    await client.loadReleaseOrigin!({ tenantId: "tenant a", assemblyId: "new draft" });
    assert.deepEqual(calls.map(call => call.input), [
      "http://fabric.local/studio/tenants/tenant%20a/published-assemblies",
      "http://fabric.local/studio/tenants/tenant%20a/assemblies/new%20draft/fork-release",
      "http://fabric.local/studio/tenants/tenant%20a/assemblies/new%20draft/fork-release"
    ]);
    assert.deepEqual(JSON.parse(calls[1]!.body!), { releaseId: "foundry", displayName: "Extended" });
  });

  it("keeps the default timeout aligned with Foundry-backed authoring turns", () => {
    assert.equal(DEFAULT_STUDIO_REQUEST_TIMEOUT_MS, 120_000);
  });

  it("lists catalog visuals from the Studio catalog endpoint", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local/",
      fetch: fakeFetch(calls, { catalogHash: "sha256:catalog", entries: [] })
    });

    const response = await client.listCatalogVisuals();

    assert.equal(response.catalogHash, "sha256:catalog");
    assert.deepEqual(calls, [
      {
        input: "http://fabric.local/studio/tenants/tenant-local/catalog",
        method: "GET",
        body: undefined
      }
    ]);
  });

  it("uses configured tenant and assembly defaults for scoped endpoints", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch(calls, {
        session: session({ sessionId: "studio-session-123", sceneRevision: 0 })
      })
    });

    await client.listCatalogVisuals();
    await client.createDraftComposition({ baseCatalogHash: "sha256:catalog" });

    assert.equal(calls[0]?.input, "http://fabric.local/studio/tenants/tenant-payments/catalog");
    assert.equal(calls[1]?.input, "http://fabric.local/studio/tenants/tenant-payments/assemblies/assembly-checkout/sessions");
    assert.deepEqual(JSON.parse(calls[1]?.body ?? "{}"), {
      tenantId: "tenant-payments",
      assemblyId: "assembly-checkout",
      baseCatalogHash: "sha256:catalog"
    });
  });

  it("sends Studio identity and tenant membership headers when configured", async () => {
    const calls: HeaderFetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      userId: "user-1",
      tenantMemberships: ["tenant-payments", "tenant-risk"],
      fetch: async (input, init) => {
        calls.push({ input, headers: init?.headers });
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          json: async () => ({ catalogHash: "sha256:catalog", entries: [] })
        };
      }
    });

    await client.listCatalogVisuals();

    assert.equal(calls[0]?.input, "http://fabric.local/studio/tenants/tenant-payments/catalog");
    assert.deepEqual(calls[0]?.headers, {
      "Content-Type": "application/json",
      "X-Unfurl-Tenant": "tenant-payments",
      "X-Unfurl-User": "user-1",
      "X-Unfurl-Tenant-Memberships": "tenant-payments,tenant-risk"
    });
  });

  it("admits component artifacts through the tenant catalog admission endpoint", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, {
        tenantId: "tenant-local",
        assemblyId: "assembly-demo",
        status: "VERIFIED",
        results: [{
          fileName: "payment.yaml",
          status: "VERIFIED",
          catalogEntryId: "uploaded:payment.yaml",
          claimHash: "sha256:claim-payment",
          warnings: [],
          diagnostics: []
        }],
        catalog: { catalogHash: "sha256:catalog", entries: [] },
        claimBundleArtifact: {
          artifactId: "adm-123",
          mediaType: "application/zip",
          sha256: "sha256:bundle",
          url: "/studio/tenants/tenant-local/catalog/admissions/adm-123/claims.zip?sha256=sha256:bundle"
        }
      })
    });

    const response = await client.admitCatalogArtifacts?.({
      assemblyId: "assembly-demo",
      artifacts: [
        { fileName: "payment.jar", artifactBase64: "UEsDBA==" }
      ]
    });

    assert.equal(response?.status, "VERIFIED");
    assert.equal(response?.claimBundleArtifact?.mediaType, "application/zip");
    assert.deepEqual(response?.results[0]?.diagnostics, []);
    assert.equal(calls[0]?.input, "http://fabric.local/studio/tenants/tenant-local/catalog/admissions");
    assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), {
      tenantId: "tenant-local",
      assemblyId: "assembly-demo",
      artifacts: [
        { fileName: "payment.jar", artifactBase64: "UEsDBA==" }
      ]
    });
  });

  it("removes catalog entries through the tenant catalog endpoint", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, {
        tenantId: "tenant-local",
        catalogEntryId: "com.unfurl:storage-s3:1.2.0",
        status: "REMOVED",
        catalog: { catalogHash: "sha256:catalog-after-remove", entries: [] }
      })
    });

    const response = await client.removeCatalogEntry?.({
      catalogEntryId: "com.unfurl:storage-s3:1.2.0"
    });

    assert.equal(response?.status, "REMOVED");
    assert.equal(calls[0]?.input, "http://fabric.local/studio/tenants/tenant-local/catalog/com.unfurl%3Astorage-s3%3A1.2.0");
    assert.equal(calls[0]?.method, "DELETE");
    assert.equal(calls[0]?.body, undefined);
  });

  it("saves and loads catalog snapshots through tenant endpoints", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, { tenantId: "tenant-local", catalogHash: "sha256:snapshot", entries: [] })
    });
    const snapshot = await client.saveCatalogSnapshot?.();

    await client.loadCatalogSnapshot?.({ snapshot: snapshot ?? { tenantId: "tenant-local", catalogHash: "sha256:snapshot", entries: [] } });

    assert.equal(calls[0]?.input, "http://fabric.local/studio/tenants/tenant-local/catalog/snapshot");
    assert.equal(calls[0]?.method, "GET");
    assert.equal(calls[1]?.input, "http://fabric.local/studio/tenants/tenant-local/catalog/snapshot");
    assert.equal(calls[1]?.method, "POST");
    assert.deepEqual(JSON.parse(calls[1]?.body ?? "{}"), {
      tenantId: "tenant-local",
      catalogHash: "sha256:snapshot",
      entries: []
    });
  });

  it("extracts needs through the tenant assembly endpoint", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, {
        tenantId: "tenant-local",
        assemblyId: "assembly-demo",
        needsId: "assembly-demo-extracted-needs",
        targetApplicationName: "Checkout Platform",
        suggestedNeedsYaml: "requiredCapabilities: []",
        defaultDeploymentTarget: "kubernetes-prod",
        warnings: []
      })
    });

    const response = await client.extractNeeds?.({
      assemblyId: "assembly-demo",
      targetApplicationName: "Checkout Platform",
      fileNames: ["workflow.yaml"],
      defaultDeploymentTarget: "kubernetes-prod"
    });

    assert.equal(response?.needsId, "assembly-demo-extracted-needs");
    assert.equal(calls[0]?.input, "http://fabric.local/studio/tenants/tenant-local/assemblies/assembly-demo/needs/extract");
    assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), {
      tenantId: "tenant-local",
      assemblyId: "assembly-demo",
      targetApplicationName: "Checkout Platform",
      fileNames: ["workflow.yaml"],
      defaultDeploymentTarget: "kubernetes-prod"
    });
  });

  it("lists creates and saves tenant assemblies", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, {
        status: "SAVED",
        assembly: {
          tenantId: "tenant-local",
          assemblyId: "assembly-demo",
          targetApplicationName: "Checkout Platform",
          defaultDeploymentTarget: "kubernetes-prod",
          needsId: "needs-checkout",
          deploymentShape: "CONTAINERIZED_SERVICE",
          currentCandidateId: "cand-abc123",
          sceneRevision: 8
        },
        warnings: []
      })
    });

    await client.saveDraft?.({
      assemblyId: "assembly-demo",
      targetApplicationName: "Checkout Platform",
      needsId: "needs-checkout",
      deploymentTarget: "kubernetes-prod",
      deploymentShape: "CONTAINERIZED_SERVICE",
      currentCandidateId: "cand-abc123",
      sceneRevision: 8
    });

    assert.equal(calls[0]?.input, "http://fabric.local/studio/tenants/tenant-local/assemblies/assembly-demo/drafts/save");
    assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), {
      tenantId: "tenant-local",
      assemblyId: "assembly-demo",
      targetApplicationName: "Checkout Platform",
      needsId: "needs-checkout",
      deploymentTarget: "kubernetes-prod",
      deploymentShape: "CONTAINERIZED_SERVICE",
      currentCandidateId: "cand-abc123",
      sceneRevision: 8
    });
  });

  it("loads and saves tenant assembly layout state", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, {
        tenantId: "tenant-local",
        assemblyId: "assembly-demo",
        semanticZoomLevel: "CHILD_DCP",
        selectedSurface: "payment",
        camera: { distance: 5.5 },
        annotations: ["inspect payment replacement"],
        activeViewpoint: "FLOW",
        activeOverlays: ["SECURITY"],
        renderer: "THREE_D",
        layout: "EXPLODED"
      })
    });

    await client.loadLayoutState?.();
    const saved = await client.saveLayoutState?.({
      semanticZoomLevel: "CHILD_DCP",
      selectedSurface: "payment",
      camera: { distance: 5.5 },
      annotations: ["inspect payment replacement"],
      activeViewpoint: "FLOW",
      activeOverlays: ["SECURITY"],
      renderer: "THREE_D",
      layout: "EXPLODED"
    });

    assert.equal(saved?.selectedSurface, "payment");
    assert.equal(calls[0]?.input, "http://fabric.local/studio/tenants/tenant-local/assemblies/assembly-demo/layout");
    assert.equal(calls[0]?.method, "GET");
    assert.equal(calls[1]?.input, "http://fabric.local/studio/tenants/tenant-local/assemblies/assembly-demo/layout");
    assert.equal(calls[1]?.method, "POST");
    assert.deepEqual(JSON.parse(calls[1]?.body ?? "{}"), {
      tenantId: "tenant-local",
      assemblyId: "assembly-demo",
      semanticZoomLevel: "CHILD_DCP",
      selectedSurface: "payment",
      camera: { distance: 5.5 },
      annotations: ["inspect payment replacement"],
      activeViewpoint: "FLOW",
      activeOverlays: ["SECURITY"],
      renderer: "THREE_D",
      layout: "EXPLODED"
    });
  });

  it("saves and loads assembly snapshots through tenant assembly endpoints", async () => {
    const calls: FetchCall[] = [];
    const snapshot = {
      tenantId: "tenant-local",
      assemblyId: "assembly-demo",
      assembly: {
        tenantId: "tenant-local",
        assemblyId: "assembly-demo",
        targetApplicationName: "Checkout Platform",
        defaultDeploymentTarget: "kubernetes-prod",
        needsId: "",
        deploymentShape: "CONTAINERIZED_SERVICE",
        currentCandidateId: "cand-abc123",
        sceneRevision: 4
      },
      layout: {
        tenantId: "tenant-local",
        assemblyId: "assembly-demo",
        activeView: "Assembly",
        semanticZoomLevel: "ASSEMBLY_DCP",
        selectedSurface: "validation",
        camera: {},
        annotations: []
      },
      sessions: []
    };
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, snapshot)
    });

    await client.saveAssemblySnapshot?.();
    await client.loadAssemblySnapshot?.({ snapshot });

    assert.equal(calls[0]?.input, "http://fabric.local/studio/tenants/tenant-local/assemblies/assembly-demo/snapshot");
    assert.equal(calls[0]?.method, "GET");
    assert.equal(calls[1]?.input, "http://fabric.local/studio/tenants/tenant-local/assemblies/assembly-demo/snapshot");
    assert.equal(calls[1]?.method, "POST");
    assert.deepEqual(JSON.parse(calls[1]?.body ?? "{}"), snapshot);
  });

  it("loads the dynamic DCP projection for a tenant assembly", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch(calls, {
        tenantId: "tenant-payments",
        assemblyId: "assembly-checkout",
        compositionMode: "DYNAMIC",
        rootNodeId: "company:payments",
        focusNodeId: "assembly:checkout",
        nodes: [],
        edges: [],
        warnings: []
      })
    });

    const response = await client.loadDynamicDcpProjection?.();

    assert.equal(response?.compositionMode, "DYNAMIC");
    assert.deepEqual(calls, [
      {
        input: "http://fabric.local/studio/tenants/tenant-payments/assemblies/assembly-checkout/dynamic-dcp",
        method: "GET",
        body: undefined
      }
    ]);
  });

  it("asks Fabric for a contract diff, sending the policy as JSON for Fabric to hash", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch(calls, { available: false, historical: false, diagnosticArtifacts: [] })
    });
    const policy = { preferredShapes: ["CONTAINERIZED_SERVICE" as const], disallowedShapes: [], requireIsolationForCapabilityPatterns: [], runtime: {} };

    await client.loadContractDiff?.({ sessionId: "s 1", baseRevision: 2, revision: 4, deploymentPolicy: policy });
    await client.loadContractDiff?.({ sessionId: "s1", baseRevision: 0 });

    const first = new URL(calls[0]!.input);
    assert.equal(first.pathname, "/studio/tenants/tenant-payments/assemblies/assembly-checkout/sessions/s%201/contract-diff");
    assert.equal(first.searchParams.get("baseRevision"), "2");
    assert.equal(first.searchParams.get("revision"), "4");
    assert.deepEqual(JSON.parse(first.searchParams.get("deploymentPolicy")!), policy);
    assert.equal(calls[0]!.method, "GET");
    const second = new URL(calls[1]!.input);
    assert.equal(second.searchParams.get("baseRevision"), "0", "revision 0 is a revision, not an absent one");
    assert.equal(second.searchParams.has("revision"), false);
    assert.equal(second.searchParams.has("deploymentPolicy"), false);
  });

  it("asks Fabric for the emit plan of an environment and manages environments with revision checks", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch(calls, { environment: "local", available: false, artifacts: [], requiredSecrets: [], runtimeBindings: [], diagnosticArtifacts: [] })
    });

    await client.loadEmitPlan?.({ sessionId: "s1", environment: "local" });
    const plan = new URL(calls[0]!.input);
    assert.equal(plan.pathname, "/studio/tenants/tenant-payments/assemblies/assembly-checkout/sessions/s1/emit-plan");
    assert.equal(plan.searchParams.get("environment"), "local");

    await client.saveEnvironment?.({ name: "local", expectedRevision: 2, target: { kind: "local-compose", options: {}, credentialRefs: [] },
      bindings: { serviceBaseUrls: {}, componentConfig: [], disabledBindings: [] } });
    assert.equal(new URL(calls[1]!.input).pathname, "/studio/tenants/tenant-payments/deployment-environments/local");
    assert.equal(calls[1]!.method, "PUT");
    assert.equal(JSON.parse(String(calls[1]!.body)).expectedRevision, 2);
  });

  it("keeps Fabric's error body on a refusal and reads a 204 as no body", async () => {
    const mock = createMockStudioApiFetch({ environments: [] });
    const client = createHttpStudioFabricClient({ baseUrl: "http://fabric.local", fetch: mock });
    const saved = await client.saveEnvironment!({ name: "local", expectedRevision: 0, target: { kind: "local-compose", options: {}, credentialRefs: [] },
      bindings: { serviceBaseUrls: {}, componentConfig: [], disabledBindings: [] } });
    assert.equal(saved.revision, 1);
    await assert.rejects(client.saveEnvironment!({ name: "local", expectedRevision: 0, target: saved.target, bindings: saved.bindings }),
      (error: unknown) => error instanceof StudioApiError && error.status === 409
        && (error.body as { currentRevision: number }).currentRevision === 1);
    assert.equal(await client.deleteEnvironment!({ name: "local", expectedRevision: 1 }), undefined);
    assert.deepEqual(await client.listEnvironments!({}), []);
  });

  it("asks Fabric for one overlay's annotations for a view, with the policy as JSON", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch(calls, { overlay: "compliance", available: false, annotations: [], findings: [], staleSources: [], diagnostics: [], diagnosticArtifacts: [] })
    });
    const policy = { preferredShapes: [], disallowedShapes: [], requireIsolationForCapabilityPatterns: [], runtime: {} };

    await client.loadOverlay?.({ sessionId: "s1", overlay: "compliance", view: "data", deploymentPolicy: policy });

    const url = new URL(calls[0]!.input);
    assert.equal(url.pathname, "/studio/tenants/tenant-payments/assemblies/assembly-checkout/overlays/compliance");
    assert.equal(url.searchParams.get("view"), "data");
    assert.equal(url.searchParams.get("sessionId"), "s1");
    assert.deepEqual(JSON.parse(url.searchParams.get("deploymentPolicy")!), policy);
  });

  it("asks Fabric for one view's typed data, with the session and the policy as JSON", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch(calls, { view: "runtime", diagnostics: [], diagnosticArtifacts: [] })
    });
    const policy = { preferredShapes: [], disallowedShapes: [], requireIsolationForCapabilityPatterns: [], runtime: {} };

    await client.loadView?.({ sessionId: "s 1", view: "runtime", deploymentPolicy: policy });

    const url = new URL(calls[0]!.input);
    assert.equal(url.pathname, "/studio/tenants/tenant-payments/assemblies/assembly-checkout/views/runtime");
    assert.equal(url.searchParams.get("sessionId"), "s 1");
    assert.deepEqual(JSON.parse(url.searchParams.get("deploymentPolicy")!), policy);
    assert.equal(calls[0]!.method, "GET");
  });

  it("asks Fabric to verify a compile with the request in the body", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch(calls, { available: false, historical: false, diagnosticArtifacts: [] })
    });

    await client.verifyContract?.({ sessionId: "s1", contractHash: "a".repeat(64) });

    assert.equal(calls[0]!.input, "http://fabric.local/studio/tenants/tenant-payments/assemblies/assembly-checkout/sessions/s1/verify");
    assert.equal(calls[0]!.method, "POST");
    assert.deepEqual(JSON.parse(String(calls[0]!.body)), { contractHash: "a".repeat(64) });
  });

  it("lists a selected catalog file version through the Studio catalog endpoint", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local/",
      fetch: fakeFetch(calls, { catalogHash: "sha256:catalog", entries: [] })
    });

    await client.listCatalogVisuals({ catalogFileId: "file-catalog-2" });

    assert.equal(
      calls[0]?.input,
      "http://fabric.local/studio/tenants/tenant-local/catalog?catalogFileId=file-catalog-2"
    );
  });

  it("lists tenant files and historical sessions from Studio registry endpoints", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local/",
      fetch: fakeFetch(calls, [])
    });

    await client.listStudioFiles?.({ fileType: "CATALOG", sessionId: "studio-session-123" });
    await client.listSessionHistory?.({ assemblyId: "assembly-demo" });

    assert.equal(
      calls[0]?.input,
      "http://fabric.local/studio/tenants/tenant-local/files?fileType=CATALOG&sessionId=studio-session-123"
    );
    assert.equal(
      calls[1]?.input,
      "http://fabric.local/studio/tenants/tenant-local/sessions?assemblyId=assembly-demo"
    );
  });

  it("loads the draft-scoped dynamic DCP projection when a session id is supplied", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch(calls, {
        tenantId: "tenant-payments",
        assemblyId: "assembly-checkout",
        compositionMode: "DYNAMIC",
        rootNodeId: "company:payments",
        focusNodeId: "assembly:checkout",
        nodes: [],
        edges: [],
        warnings: []
      })
    });

    await client.loadDynamicDcpProjection?.({ sessionId: "studio-session/a b" });

    assert.deepEqual(calls, [
      {
        input: "http://fabric.local/studio/tenants/tenant-payments/assemblies/assembly-checkout/dynamic-dcp?sessionId=studio-session%2Fa%20b",
        method: "GET",
        body: undefined
      }
    ]);
  });

  it("loads replacement candidates for a selected dynamic DCP node", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch(calls, {
        tenantId: "tenant-payments",
        assemblyId: "assembly-checkout",
        componentNodeId: "component.validation-service",
        candidates: [
          {
            catalogEntryId: "com.unfurl:customer-policy-validator:1.2.0",
            label: "Customer Policy Validator",
            owner: "risk-team",
            shape: "CONTAINER",
            status: "ALLOWED",
            reason: "compatible"
          }
        ],
        warnings: []
      })
    });

    const response = await client.loadReplacementCandidates?.({
      componentNodeId: "component.validation-service"
    });

    assert.equal(response?.candidates[0]?.catalogEntryId, "com.unfurl:customer-policy-validator:1.2.0");
    assert.deepEqual(calls, [
      {
        input: "http://fabric.local/studio/tenants/tenant-payments/assemblies/assembly-checkout/dynamic-dcp/replacements?componentNodeId=component.validation-service",
        method: "GET",
        body: undefined
      }
    ]);
  });

  it("loads a read-only composition view by posting contract and profile paths", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, {
        view: {
          contractId: "contract-1",
          candidateId: "cand-1",
          components: [],
          ports: [],
          substrate: [],
          warnings: []
        }
      })
    });

    const response = await client.loadCompositionView({
      contractPath: "./contract.yaml",
      substrateProfilePath: "./profile.yaml"
    });

    assert.equal(response.view.contractId, "contract-1");
    assert.deepEqual(calls, [
      {
        input: "http://fabric.local/studio/composition-view",
        method: "POST",
        body: JSON.stringify({
          contractPath: "./contract.yaml",
          substrateProfilePath: "./profile.yaml"
        })
      }
    ]);
  });

  it("applies a validated intent through the intents endpoint", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, {
        status: "VALID",
        newRevision: 8,
        updatedCandidateId: "cand-abc123",
        requiredSubstratePorts: ["secrets.provider"],
        warnings: []
      })
    });

    const response = await client.applyIntent({
      tenantId: "tenant-payments",
      assemblyId: "assembly-checkout",
      sessionId: "studio-session-123",
      baseRevision: 7,
      type: "CONNECT",
      fromPort: "storage-s3.storage.put",
      toPort: "workflow.storage.required"
    });

    assert.equal(response.status, "VALID");
    assert.deepEqual(calls, [
      {
        input: "http://fabric.local/studio/tenants/tenant-payments/assemblies/assembly-checkout/sessions/studio-session-123/intents",
        method: "POST",
        body: JSON.stringify({
          tenantId: "tenant-payments",
          assemblyId: "assembly-checkout",
          sessionId: "studio-session-123",
          baseRevision: 7,
          type: "CONNECT",
          fromPort: "storage-s3.storage.put",
          toPort: "workflow.storage.required"
        })
      }
    ]);
  });

  it("creates draft sessions with catalog needs and trust policy context", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, {
        session: session({ sessionId: "studio-session-123", sceneRevision: 0 })
      })
    });

    const response = await client.createDraftComposition({
      baseCatalogHash: "sha256:catalog",
      needsId: "needs-docs",
      trustPolicyId: "trust-prod",
      initialCandidateId: "cand-abc123"
    });

    assert.equal(response.session.sessionId, "studio-session-123");
    assert.equal(calls[0]?.input, "http://fabric.local/studio/tenants/tenant-local/assemblies/assembly-demo/sessions");
    assert.equal(calls[0]?.method, "POST");
    assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), {
      tenantId: "tenant-local",
      assemblyId: "assembly-demo",
      baseCatalogHash: "sha256:catalog",
      needsId: "needs-docs",
      trustPolicyId: "trust-prod",
      initialCandidateId: "cand-abc123"
    });
  });

  it("loads a draft session by encoded session id", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, session({ sessionId: "studio session/123", sceneRevision: 4 }))
    });

    const response = await client.getDraftSession("studio session/123");

    assert.equal(response.sceneRevision, 4);
    assert.deepEqual(calls, [
      {
        input: "http://fabric.local/studio/tenants/tenant-local/assemblies/assembly-demo/sessions/studio%20session%2F123",
        method: "GET",
        body: undefined
      }
    ]);
  });

  it("sends collaborator heartbeat to the scoped session endpoint", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch(calls, session({ sessionId: "studio-session-123", sceneRevision: 4 }))
    });

    const response = await client.heartbeatCollaborator?.({
      sessionId: "studio-session-123",
      collaboratorId: "alice",
      displayName: "Alice",
      selectedSurface: "validation"
    });

    assert.equal(response?.sceneRevision, 4);
    assert.deepEqual(calls, [
      {
        input: "http://fabric.local/studio/tenants/tenant-payments/assemblies/assembly-checkout/sessions/studio-session-123/collaborators/heartbeat",
        method: "POST",
        body: JSON.stringify({
          collaboratorId: "alice",
          displayName: "Alice",
          selectedSurface: "validation"
        })
      }
    ]);
  });

  it("builds the server-sent events URL for a scoped draft session", () => {
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local/",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch([], {})
    });

    const url = client.sessionEventsUrl?.({
      sessionId: "studio session/123"
    });

    assert.equal(
      url,
      "http://fabric.local/studio/tenants/tenant-payments/assemblies/assembly-checkout/sessions/studio%20session%2F123/events"
    );
  });

  it("compiles a draft session through the compile endpoint", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, {
        status: "COMPILED",
        candidateId: "cand-abc123",
        contractArtifact: artifact("contract"),
        substrateProfileArtifact: artifact("profile"),
        warnings: []
      })
    });

    const response = await client.compileCandidate({
      sessionId: "studio-session-123",
      expectedRevision: 8,
      sign: false
    });

    assert.equal(response.status, "COMPILED");
    assert.equal(calls[0]?.input, "http://fabric.local/studio/tenants/tenant-local/assemblies/assembly-demo/sessions/studio-session-123/compile");
    assert.equal(calls[0]?.method, "POST");
    assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), {
      tenantId: "tenant-local",
      assemblyId: "assembly-demo",
      sessionId: "studio-session-123",
      expectedRevision: 8,
      sign: false
    });
  });

  it("resolves deployment through the deployment endpoint, with the client's tenant and assembly", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-a",
      defaultAssemblyId: "assembly-a",
      fetch: fakeFetch(calls, {
        status: "RESOLVED",
        candidateId: "cand-abc123",
        selections: [],
        warnings: []
      })
    });

    const response = await client.resolveDeployment?.({
      sessionId: "session-1",
      baseCatalogHash: "sha256:catalog",
      deploymentPolicy: {
        preferredShapes: ["IN_PROCESS_LIBRARY"],
        disallowedShapes: [],
        requireIsolationForCapabilityPatterns: [],
        runtime: {}
      }
    });

    assert.equal(response?.status, "RESOLVED");
    assert.deepEqual(calls, [
      {
        input: "http://fabric.local/studio/deployment/resolve",
        method: "POST",
        body: JSON.stringify({
          sessionId: "session-1",
          baseCatalogHash: "sha256:catalog",
          deploymentPolicy: {
            preferredShapes: ["IN_PROCESS_LIBRARY"],
            disallowedShapes: [],
            requireIsolationForCapabilityPatterns: [],
            runtime: {}
          },
          tenantId: "tenant-a",
          assemblyId: "assembly-a"
        })
      }
    ]);
  });

  it("resolves a draft session against the fixture API, which refuses a request without its scope as Fabric does", async () => {
    const fetch = createMockStudioApiFetch();
    const client = createHttpStudioFabricClient({ baseUrl: "http://fixture.unfurl.local", fetch });
    const resolved = await client.resolveDeployment!({ sessionId: "session-1" });
    assert.ok(resolved.status, "the client's scope makes the session request complete");

    const unscoped = await fetch("http://fixture.unfurl.local/studio/deployment/resolve",
      { method: "POST", headers: {}, body: JSON.stringify({ sessionId: "session-1" }) });
    assert.equal(unscoped.status, 400);
    assert.match(String((await unscoped.json() as { error: string }).error), /DEPLOYMENT_RESOLVE_INPUTS_INVALID.*missing: tenantId, assemblyId/);
  });

  it("converses with the server-side authoring endpoint without provider fields", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      defaultTenantId: "tenant-payments",
      defaultAssemblyId: "assembly-checkout",
      fetch: fakeFetch(calls, {
        kind: "clarify",
        assistantMessage: "Where should this run?",
        questions: [
          {
            id: "target",
            label: "Target",
            type: "SINGLE_SELECT",
            options: [{ label: "Customer Runtime Substrate", value: "customer-runtime-substrate" }]
          }
        ]
      })
    });

    const response = await client.converseAuthoring?.({
      sessionId: "studio-session-123",
      conversation: [],
      userMessage: "Build a docs chatbot"
    });

    assert.equal(response?.kind, "clarify");
    assert.equal(calls[0]?.input, "http://fabric.local/studio/authoring/converse");
    assert.equal(calls[0]?.method, "POST");
    assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), {
      tenantId: "tenant-payments",
      assemblyId: "assembly-checkout",
      sessionId: "studio-session-123",
      conversation: [],
      userMessage: "Build a docs chatbot"
    });
    assert.doesNotMatch(calls[0]?.body ?? "", /apiKey|providerKey|modelProvider/i);
  });

  it("loads visual assets by encoded Fabric asset id", async () => {
    const calls: FetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: fakeFetch(calls, {
        assetId: "asset/model glb",
        path: "META-INF/visual/component.glb",
        mediaType: "model/gltf-binary",
        sha256: "sha256:model",
        url: "http://fabric.local/studio/assets/asset%2Fmodel%20glb/content"
      })
    });

    const response = await client.getVisualAsset("asset/model glb");

    assert.equal(response.sha256, "sha256:model");
    assert.deepEqual(calls, [
      {
        input: "http://fabric.local/studio/tenants/tenant-local/assets/asset%2Fmodel%20glb",
        method: "GET",
        body: undefined
      }
    ]);
  });

  it("calls Studio tool gateway with route tool name and tenant headers", async () => {
    const calls: HeaderFetchCall[] = [];
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      userId: "author",
      fetch: async (input, init) => {
        calls.push({ input, headers: init?.headers });
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          json: async () => ({
            success: true,
            output: {
              status: "PASS",
              tool: "fabric.catalog-verify"
            }
          })
        };
      }
    });

    const result = await client.callStudioTool?.({
      callId: "call-1",
      toolName: "fabric.catalog-verify",
      arguments: {
        tenantId: "tenant-a",
        requiredCapabilities: ["workflow.execute"]
      }
    });

    assert.equal(result?.success, true);
    assert.equal(result?.output.status, "PASS");
    assert.deepEqual(calls, [
      {
        input: "http://fabric.local/studio/tools/fabric.catalog-verify",
        headers: {
          "Content-Type": "application/json",
          "X-Unfurl-Tenant": "tenant-a",
          "X-Unfurl-User": "author"
        }
      }
    ]);
  });

  it("reports non-success responses with method path and HTTP status", async () => {
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      fetch: async () => ({
        ok: false,
        status: 409,
        statusText: "Conflict",
        json: async () => ({})
      })
    });

    await assert.rejects(
      () => client.listCatalogVisuals(),
      /Fabric Studio API failed: GET \/studio\/tenants\/tenant-local\/catalog HTTP 409 Conflict/
    );
  });

  it("times out stalled Studio API calls", async () => {
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      requestTimeoutMs: 5,
      fetch: async () => new Promise<never>(() => {
        // Intentionally unresolved: verifies the client releases UI callers when a transport stalls.
      })
    });

    await assert.rejects(
      () => client.listCatalogVisuals(),
      /Fabric Studio API timed out after 5 ms/
    );
  });

  it("times out stalled Studio API response bodies", async () => {
    const client = createHttpStudioFabricClient({
      baseUrl: "http://fabric.local",
      requestTimeoutMs: 5,
      fetch: async () => ({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => new Promise<never>(() => {
          // Intentionally unresolved: verifies 2xx headers cannot leave the UI spinner stuck.
        })
      })
    });

    await assert.rejects(
      () => client.converseAuthoring!({
        tenantId: "tenant-local",
        assemblyId: "assembly-demo",
        conversation: [],
        userMessage: "Build an AgentFlow"
      }),
      /Fabric Studio API response body timed out after 5 ms/
    );
  });
});

type FetchCall = {
  readonly input: string;
  readonly method: string | undefined;
  readonly body: string | undefined;
};

type HeaderFetchCall = {
  readonly input: string;
  readonly headers: Record<string, string> | undefined;
};

function fakeFetch(calls: FetchCall[], json: unknown): FetchLike {
  return async (input, init) => {
    calls.push({
      input,
      method: init?.method,
      body: init?.body
    });
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => json
    };
  };
}

function session(overrides: { readonly sessionId: string; readonly sceneRevision: number }) {
  return {
    tenantId: "tenant-local",
    assemblyId: "assembly-demo",
    sessionId: overrides.sessionId,
    baseCatalogHash: "sha256:catalog",
    currentCandidateId: "cand-abc123",
    sceneRevision: overrides.sceneRevision,
    warnings: []
  };
}

function artifact(name: string) {
  return {
    artifactId: name,
    mediaType: "application/yaml",
    sha256: `sha256:${name}`,
    url: `http://fabric.local/studio/assets/${name}`
  };
}


/** Functional commands preserve scope/source/suite pins and cancellation identity in the real HTTP adapter. */
it("routes functional tests and cancellation to the selected environment", async () => {
  const calls: FetchCall[] = [];
  const client = createHttpStudioFabricClient({ baseUrl: "http://fabric.test", fetch: fakeFetch(calls, { id: "run" }) });
  const suite = { version: 1 as const, name: "checks", cases: [] };
  await client.runFunctionalTests!({ tenantId: "tenant", environment: "dev", sourceDeploymentId: "source", environmentHash: "env", operationId: "run", acknowledgeEffects: true, suite });
  await client.cancelFunctionalTests!({ tenantId: "tenant", environment: "dev", operationId: "run" });
  assert.match(calls[0]!.input, /tenants\/tenant\/deployment-environments\/dev\/functional-tests$/);
  assert.equal(JSON.parse(calls[0]!.body!).sourceDeploymentId, "source");
  assert.equal(JSON.parse(calls[0]!.body!).acknowledgeEffects, true);
  assert.match(calls[1]!.input, /functional-tests\/run\/cancel$/);
});

/**
 * Configuration export routes (LLD-fabric-studio-api, Authored configuration export): the start pins the deployment and
 * operation; references are path-encoded; the ZIP comes back as bytes with the tenant and identity headers, in both
 * identity paths, never as a plain link.
 */
it("routes configuration exports and downloads the ZIP with the tenant's identity headers", async () => {
  const reference = `sha256:${"a".repeat(64)}`;
  const zip = new Uint8Array([0x50, 0x4b, 3, 4]);
  for (const authenticated of [false, true]) {
    const seen: { url: string; method: string; body?: string | undefined; headers: Headers }[] = [];
    const client = createHttpStudioFabricClient({ baseUrl: "http://fabric.test",
      ...(authenticated ? { userId: "operator", tenantMemberships: ["tenant"], getAccessToken: async () => "access-token-1" } : {}),
      fetch: async (url, init) => {
        seen.push({ url: String(url), method: init?.method ?? "GET", body: init?.body, headers: new Headers(init?.headers) });
        return String(url).endsWith("/content") ? new Response(zip) : new Response(JSON.stringify(String(url).endsWith("configuration-exports") ? [] : { id: "op" }));
      } });
    await client.startConfigurationExport!({ tenantId: "tenant", environment: "dev", deploymentId: "deployment-1", operationId: "op" });
    assert.deepEqual(await client.listConfigurationExports!({ tenantId: "tenant" }), []);
    await client.configurationExport!({ tenantId: "tenant", reference });
    assert.deepEqual(await client.downloadConfigurationExport!({ tenantId: "tenant", reference }), zip);
    assert.equal(seen[0]!.method, "POST");
    assert.match(seen[0]!.url, /tenants\/tenant\/deployment-environments\/dev\/deployments\/deployment-1\/configuration-exports$/);
    assert.deepEqual(JSON.parse(seen[0]!.body!), { operationId: "op" });
    assert.match(seen[1]!.url, /tenants\/tenant\/configuration-exports$/);
    assert.match(seen[2]!.url, /configuration-exports\/sha256%3Aa{64}$/);
    assert.match(seen[3]!.url, /configuration-exports\/sha256%3Aa{64}\/content$/);
    for (const request of seen) {
      assert.equal(request.headers.get("X-Unfurl-Tenant"), "tenant");
      assert.equal(request.headers.get("X-Unfurl-User"), authenticated ? "operator" : null);
      assert.equal(request.headers.get("Authorization"), authenticated ? "Bearer access-token-1" : null);
    }
    assert.equal(seen[3]!.headers.get("Content-Type"), null);
  }
});

/** Every functional endpoint must preserve identity/membership just like deployment, in both authenticated and trusted-network use. */
it("authenticates all functional endpoints and explicit uncertainty recovery", async () => {
  for (const authenticated of [false, true]) {
    const seen: string[] = [];
    const client = createHttpStudioFabricClient({ baseUrl: "http://fabric.test",
      ...(authenticated ? { userId: "operator", tenantMemberships: ["tenant"] } : {}),
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("X-Unfurl-Tenant"), "tenant");
        if (authenticated) {
          assert.equal(headers.get("X-Unfurl-User"), "operator");
          assert.equal(headers.get("X-Unfurl-Tenant-Memberships"), "tenant");
        }
        seen.push(String(url)); return new Response(JSON.stringify({ id: "run" }));
      } });
    await client.functionalTestCapabilities!({ tenantId: "tenant", environment: "dev" });
    await client.runFunctionalTests!({ tenantId: "tenant", environment: "dev", sourceDeploymentId: "source", environmentHash: "hash", operationId: "run", acknowledgeEffects: true, suite: { version: 1, name: "test", cases: [] } });
    await client.cancelFunctionalTests!({ tenantId: "tenant", environment: "dev", operationId: "run" });
    await client.reconcileDeployment!({ tenantId: "tenant", environment: "dev", operationId: "run", acknowledgeEffects: true, reason: "inspected" });
    assert.equal(seen.length, 4);
  }
});
