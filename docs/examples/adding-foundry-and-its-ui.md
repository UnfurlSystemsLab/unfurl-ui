# Example: adding Foundry and its UI to Unfurl UI

This guide follows one real integration from start to finish: how Foundry, a backend component, got its
Configurator and Console webapp in Unfurl UI. Use it as the pattern when you add the next component's UI.

At the end, Foundry's webapp runs in two ways from the same code:

- **Hosted:** the host shell mounts it at `/components/foundry`, next to Studio, and it appears under **Operate** in
  the navigation.
- **Standalone:** a deployment serves it as its own page beside Foundry, with no host shell.

In both cases it reads and changes a real, running Foundry. It works whether or not identity is in Foundry's signed
contract.

The design behind each step is in [LLD-foundry-configurator-and-console](../LLD-foundry-configurator-and-console.md),
with the delivery plan in [REPO-foundry-configurator-and-console-build-spec](../REPO-foundry-configurator-and-console-build-spec.md).
The host side is in [HLD-D](../HLD-D-fabric-ui-host-shell.md) and [HOST-RUNTIME](../HOST-RUNTIME.md). This guide shows
how the pieces connect. Where it and those documents differ, the documents are right.

All commands are PowerShell, run from the `unfurl-ui` folder unless a step says otherwise.

## The pieces

| Piece | Where | What it is |
|---|---|---|
| Foundry | `unfurl-foundry`, deployed through `unfurl-fabric` | The backend: a signed composition, with or without identity |
| Design | `docs/LLD-foundry-configurator-and-console.md`, `docs/REPO-foundry-configurator-and-console-build-spec.md` | What the UI serves, in waves, and how it is tested |
| Typed client | `packages/foundry-client` | Foundry's routes, each with the permission Foundry enforces; no React |
| Webapp | `apps/foundry-webapp` | Manifest, single-spa lifecycle, screens, standalone page |
| Host registration | `apps/host-shell` | Registry entry, import map, permissions, base URL, loader, dev proxy |
| Tests | `*.test.ts(x)`, `packages/foundry-client/fixtures`, `scripts/verify-foundry-webapp.mjs` | Recorded answers from real Foundries, then a browser gate against live ones |

The dependency direction is fixed: the host shell depends on the webapp, the webapp on the client, and the client on
`@unfurl/http-transport`. The client never imports React, and the webapp never imports the host.

```text
host-shell ──► foundry-webapp ──► foundry-client ──► http-transport
    │                │
    └──► component-manifest, ui-contracts (shared contracts)
```

## 1. Start from a running backend

The UI is built against a real Foundry, so you need one first. Fabric composes, signs and exports it. Follow
[Build a Foundry assembly with Fabric](../../../unfurl-fabric/docs/examples/foundry-assemblies/README.md), section
"Start a Foundry-only package". It leaves Foundry answering on `http://127.0.0.1:7979`:

```powershell
Invoke-RestMethod http://127.0.0.1:7979/health/ready
```

Two facts about the backend shape the whole UI.

**The signed contract decides whether identity is in use.** The UI never chooses this, and no environment variable,
flag or profile switches it.

| | Identity in the contract (e.g. Keycloak) | Identity not in the contract |
|---|---|---|
| Foundry profile | secured | runtime (development) |
| Each request carries | `Authorization: Bearer <token>`, fetched fresh per request | `X-Unfurl-Tenant` and `X-Unfurl-User` headers |
| The UI shows | nothing extra | a banner saying the Foundry trusts the network |
| If the token source is missing | the webapp refuses to start; it never downgrades | not applicable |

Build and test both paths. Section 6 shows how the tests cover each one.

**Foundry publishes its permissions.** Foundry serves `/openapi.json`, and each route carries `x-dcp-permission`. The
UI takes every permission from there: the manifest's, and each client call's. It never invents one. A test checks this
against a recorded `/openapi.json` (section 6).

## 2. Write the design first

Before any code, Foundry's UI was specified in `docs/`:

- **The LLD**, [LLD-foundry-configurator-and-console](../LLD-foundry-configurator-and-console.md), covers what each
  screen shows, the client's operations, how errors and refusals read, and the tests for each wave.
- **The build spec** cuts the work into waves. Each wave needs a Foundry slice. For example, wave 1 is read-only and
  needs Foundry slice 1; wave 2 adds the waits screen and event histories and needs slice 2, plus slice 5 for its
  supervisor worker pieces; wave 3 adds agent editing and needs slice 3.

A wave that needs something Foundry does not have yet waits for that Foundry slice. It does not get a stub. When the
code needs something the LLD does not cover, add it to the LLD first, in the same change.

## 3. The typed client: `packages/foundry-client`

The client is an Adapter. It turns Foundry's HTTP routes into typed calls over the shared transport
(`@unfurl/http-transport`), and holds no UI state.

**One route table.** Every call is one entry in `FOUNDRY_OPERATIONS`, with its method, its path and the permission
Foundry enforces:

```ts
listAgents: { method: "GET", path: "/management/agents", permission: "foundry.agent.discover" },
```

A test reads the recorded `/openapi.json` and checks that every entry's path exists with exactly that permission. When
a Foundry route changes, the test fails until the table is fixed.

**Both identity paths in one Factory.** `createFoundryClient(options)` sees whether `getAccessToken` is present:

- With it (identity in the contract), every request carries a fresh bearer token, and no tenant or user header is sent.
- Without it (identity absent), every request sends `X-Unfurl-Tenant` and `X-Unfurl-User`. The client refuses to be
  created without a tenant and user. On runtime routes, the caller also goes in the body's `context`.

`client.identity` tells the screens which path they are on, for example to show the banner.

**Typed refusals.** A refused request raises `FoundryApiError`, which carries Foundry's code and the permission that
was refused, so screens can say which permission is missing rather than just "forbidden". Use it when a refusal needs
its own handling. For example:

- the agent editor keeps the draft when a save is refused as a conflict (`409`);
- the waits screen treats `WAIT_ALREADY_RESOLVED` as a decision someone else already made, not as a failure.

To add the client for a new component:

1. Create `packages/<component>-client` with its own `tsconfig.json`.
2. Add it to the root `tsconfig.json` references.
3. Build it on `http-transport`.

## 4. The webapp: `apps/foundry-webapp`

### The manifest

`src/manifest.ts` is the frontend projection of Foundry's claim. The host reads it before the webapp's code is loaded:

```ts
export const foundryWebappManifest = {
  component: { id: "foundry", name: "Foundry", version: "0.1.0-SNAPSHOT" },
  webapp: {
    type: "single-spa-application",
    name: "@unfurl/foundry-webapp",
    routePrefix: "/components/foundry",
    importMap: { key: "@unfurl/foundry-webapp" },
    navigation: { section: "Operate", title: "Foundry", icon: "cpu", order: 10 },
    permissions: ["foundry.agent.discover"]
  },
  compatibility: { hostShell: ">=1.0.0 <2.0.0", /* … */ componentContract: "foundry-management@1" }
} as const satisfies ComponentWebappManifest;
```

`permissions` is the permission on the first screen's route (`GET /management/agents`). The manifest test checks it
against the recorded OpenAPI, and checks the whole manifest with `assertValidComponentWebappManifest`.

### The package's two entry points

`package.json` exports two things:

- `"./manifest"`: only the manifest, so the host can register Foundry without loading its screens.
- `"."`: the lifecycle, the standalone entry, `FoundryApp` and the `FoundrySession` type.

### The lifecycle (hosted mode)

`src/lifecycle.tsx` exports single-spa's three functions. `mount` is an Adapter from the host's props to the webapp's
session:

```ts
export async function mount(props: FoundryMountProps) {
  const client = createFoundryClient({
    baseUrl: props.api.componentBaseUrl,      // the host's base URL for "foundry"
    tenantId: props.tenantId,
    userId: props.user.id,
    ...(props.localDevelopment ? {} : { getAccessToken: props.auth.getAccessToken })
  });
  // render <BrowserRouter basename={props.basePath ?? routePrefix}><FoundryApp session={…} /></BrowserRouter>
}
```

- Everything comes from the host: the base URL, the tenant, the user and the token source. The webapp reads no global
  configuration when it is hosted.
- When the host has no authenticated identity (`localDevelopment`), the webapp sends no token. That is the same as
  identity not being in the contract.
- `unmount` releases React and stops polling. Work Foundry has already accepted is not cancelled.
- The webapp imports its own styles (`foundry.css`), and every class starts with `foundry-`, so nothing leaks into the
  host or into Studio.

### The standalone page

The same `FoundryApp` also runs without a host:

- `index.html` loads `%BASE_URL%foundry-config.js` before the module.
- The deployment serves that file, and it sets `window.unfurlFoundry`:

```js
// Identity not in the contract
window.unfurlFoundry = { mode: "standalone", componentBaseUrl: "/foundry", authMode: "none",
  themeId: "unfurl-light", tenantId: "<tenant>", userId: "<user>" };

// Identity in the contract: the deployment's identity integration supplies the token source
window.unfurlFoundry = { mode: "standalone", componentBaseUrl: "/foundry", authMode: "oidc",
  themeId: "unfurl-light", tenantId: "<tenant>", userId: "<user>", getAccessToken: () => /* … */ };
```

`resolveStandaloneConfig` checks this before anything starts:

- `oidc` without `getAccessToken` is refused, never downgraded.
- Any `authMode` other than `oidc` or `none` is refused.
- The base URL, theme, tenant and user are required.

Never put a token itself in this file: `getAccessToken` fetches one each time it is called.

The base path is fixed at build time (Vite's `base`). The configuration, the assets and the routes all resolve from
it, so deep links and refreshes work under a prefix too.

## 5. Register the webapp with the host shell: `apps/host-shell`

Five small changes connect the webapp to the host.

1. **Dependency and build reference.** `apps/host-shell/package.json` depends on `@unfurl/foundry-webapp`, and
   `apps/host-shell/tsconfig.json` references `../foundry-webapp`.

2. **Registry, import map, permissions and base URL** in `src/hostRuntime.ts`. This example is the local development
   runtime; a production deployment supplies the same fields through `window.unfurlHost` (see
   [HOST-RUNTIME](../HOST-RUNTIME.md)).

   ```ts
   import { foundryWebappManifest } from "@unfurl/foundry-webapp/manifest";   // manifest only, loaded eagerly

   registry: { manifests: [studioManifest, foundryWebappManifest], importMap: { imports: {
     "@unfurl/fabric-studio-webapp": "bundled:studio",
     [foundryWebappManifest.webapp.importMap.key]: "bundled:foundry" } }, hostCompatibility },
   context: {
     user: { /* … */ permissions: ["studio.view", ...foundryWebappManifest.webapp.permissions] },
     api: { /* … */ componentBaseUrls: { "fabric-studio": apiBaseUrl, [foundryWebappManifest.component.id]: foundryBaseUrl } },
   }
   ```

   Take the key, the id and the permissions from the manifest instead of repeating them as strings, so the two
   cannot drift apart.

3. **Lazy loader** in `src/MicroAppHost.tsx`. `loadWebapp` maps the `bundled:` entry and the component id to a dynamic
   import, so Foundry's screens become their own chunk and load only when someone opens them:

   ```ts
   if (webapp.bundleUrl === "bundled:foundry" && webapp.componentId === "foundry") {
     return import("../../foundry-webapp/src/lifecycle.js");
   }
   ```

   A webapp from a remote URL needs no code here. It must be listed in the deployment's `approvedBundleUrls`, because
   an import map entry alone does not allow it to run.

4. **Development proxy** in `vite.config.ts`. `/foundry` goes to the Foundry named by `UNFURL_FOUNDRY_URL` (default
   `http://127.0.0.1:7979`), with the prefix removed. That is why `foundryBaseUrl` is `/foundry` in development:

   ```ts
   "/foundry": { target: foundryUrl, changeOrigin: true, rewrite: path => path.replace(/^\/foundry/, "") }
   ```

5. **Source aliases** in the same file, so the dev server compiles the workspace sources directly:
   - `@unfurl/foundry-client` points to `packages/foundry-client/src/index.ts`;
   - `@unfurl/foundry-webapp/manifest` points to `apps/foundry-webapp/src/manifest.ts`.

The webapp's own `vite.config.ts` has the same `/foundry` proxy for its standalone dev server (port 5174) and for
`vite preview`.

## 6. Run it

Start Foundry (section 1), then choose a mode.

**Hosted, in the host shell.** The local runtime has no authenticated identity, so it calls a Foundry that does not
have identity in its contract:

```powershell
$env:UNFURL_FOUNDRY_URL = 'http://127.0.0.1:7979'
$env:VITE_STUDIO_TENANT_ID = '<tenant>'
npm run dev:studio
# open http://127.0.0.1:5173/components/foundry
```

**Standalone.**

```powershell
npm run dev -w @unfurl/foundry-webapp                           # dev server on http://127.0.0.1:5174
npm run build -w @unfurl/foundry-webapp                         # production page, served at /
npx -w @unfurl/foundry-webapp vite build --base /ops/foundry/   # production page, served under a prefix
```

The production page is written to `apps/foundry-webapp/build/standalone`. Serve the `foundry-config.js` from section 4
beside it.

## 7. Test it

Two layers of tests cover the integration, and neither uses invented data.

**Replayed answers from real Foundries.**

- `packages/foundry-client/fixtures/foundry-slice*-recorded.json` hold requests and answers recorded from Foundry
  servers built from each slice. They cover both identity paths: the secured profile with signed tokens, and the
  runtime profile without identity.
- Tests replay them by method and path through `apps/foundry-webapp/src/testSupport.tsx` (`replayFoundry`, `openAt`,
  `recorded`). A request that nothing recorded answers fails the test.
- When a test needs a variant, such as a run still running or an unknown shape version, it derives it from a recorded
  answer and says so.
- Before committing, scan recordings for tokens (`Bearer `, JWTs, API keys) and local paths.
- The recording harness itself is not in this repository. Record against servers you start yourself, and never commit
  their secrets.

Run the suite from an upper-case `C:` working directory. A lower-case `c:` loads React twice.

```powershell
npm test
```

**The browser gate against live Foundries.** `scripts/verify-foundry-webapp.mjs` drives Chromium through both mounts
(hosted, and standalone as the production build at `/` and under `/ops/foundry/`) on both identity paths. Every request
reaches a real Foundry through the proxies. The gate checks:

- the screens and deep links;
- each request's credentials, and the banner;
- the hosted unmount;
- the standalone refusal of `oidc` without a token source;
- on the Foundries that keep run events, runs drawn from stored events, and the waits screen resolving a real approval
  wait and then a supervisor's worker wait.

Its settings are listed in the script's header and are all required:

- `UNFURL_FOUNDRY_SECURED_URL` and `UNFURL_FOUNDRY_SECURED_TOKEN`;
- `UNFURL_FOUNDRY_OPEN_URL` and `UNFURL_FOUNDRY_READONLY_URL`;
- `UNFURL_FOUNDRY_TENANT`, `UNFURL_FOUNDRY_AGENT`, `UNFURL_FOUNDRY_COMPOSITION` and `UNFURL_FOUNDRY_APPROVAL_AGENT`.

The secured and open Foundries must also bind definition stores and a run-event store; the read-only one binds none.
The header gives the details.

Keep the token in an environment variable only: don't write it to a file or print it.

```powershell
npm run typecheck
npm run test:browser:foundry
```

## Checklist for the next component

- [ ] The backend runs from a signed composition, and you know both of its identity paths.
- [ ] The LLD and build spec describe the UI and its waves, and each wave names the backend slice it needs.
- [ ] `packages/<component>-client`: one route table with permissions from the backend's OpenAPI, a Factory for both
      identity paths, and a typed error. It is in the root `tsconfig.json`.
- [ ] `apps/<component>-webapp`:
  - a manifest validated by `assertValidComponentWebappManifest`, with permissions checked against the OpenAPI;
  - a `./manifest` export;
  - a lifecycle that reads only host props;
  - prefixed CSS;
  - a standalone page that refuses an incomplete identity configuration.
- [ ] `apps/host-shell`:
  - the dependency and tsconfig reference;
  - a manifest in the registry and an import map entry;
  - permissions and `componentBaseUrls` taken from the manifest;
  - a lazy `bundled:` loader;
  - the Vite proxy and aliases.
- [ ] Tests replay recordings from real servers on both identity paths, and a browser gate runs both mounts against
      live servers.
- [ ] `README.md` gets the app's row and a short run section.
