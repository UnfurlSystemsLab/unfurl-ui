# unfurl-ui

Studio's Substrate & Topology inspector includes **Deploy to environment** beside the current emit
plan. It selects the installed execution adapter using the saved environment's target kind; users
do not add deployment machinery to the application catalog. The button is available only when
the selected execution host reports prerequisites available. Embedded execution in a containerized
Fabric without Docker or kubectl access reports unavailable; saving an environment does not install tools.
Deployment history is polled and retained by Fabric. Successful apply does not establish workload
health. Kubernetes execution requires explicit `context` (or endpoint) and `namespace` target
options. Authenticated shared-workspace workers can execute outside the Studio container.
Arbitrary remote file delivery, health/log views, stop/remove/rollback and performance tests remain
subsequent lifecycle phases in `unfurl-deployment/docs/design.md`.

For the existing local Docker Studio stack, build the current Fabric package and
`unfurl-fabric-studio:local` image, then enable the dedicated worker:

```powershell
.\scripts\Start-DeploymentWorker.ps1 -Tenants tenant-local
```

This preserves the existing Studio state volume and Java settings, builds `Dockerfile.worker`,
and waits for authenticated worker readiness. Only the worker gets Docker access; it mounts the
operation subdirectory and a separate credential volume, without Studio signing keys or encrypted
secret storage. Its control port is not published. Set `UNFURL_DOCKER_GID` if the daemon socket uses
a group other than 0. The default opt-in profile supports `local-compose` only; Kubernetes requires
an operator-configured worker with kubectl and authorized cluster credentials.

Successful installation records non-secret platform settings in `.startup/deployment-worker.json`.
Normal startup reuses its image tags, named volume, tenant allowlist and Compose override, so a
restart cannot silently remove worker registration. This file is an explicit platform installation
record, not application composition metadata. Removing it disables this startup integration.

In **Manage environments**, set **Execution worker ID** to `local-docker`, save, refresh the emit
plan, provision its requested secrets and use **Deploy to environment**. This starts the selected
assembly only when you click Deploy; enabling the worker does not start an application. The worker
uses a separate stable tenant/environment Compose project. `Stop.ps1` stops control-plane containers
including the worker; deployed assembly resources remain until explicitly managed separately.

Use `unfurl-ui` when you need the browser experience for Unfurl: the host shell,
Fabric Studio, shared UI contracts, visual scene model, theming, and rendering
packages. It is the frontend workspace that lets operators inspect, author, and
validate governed compositions without making the visual scene the source of
truth.

## License And Community Model

`unfurl-ui` is published under the [Apache License 2.0](LICENSE). Contributions
are accepted under the same license unless explicitly stated otherwise.

Unfurl Studio's community UI surface is intended to stay open so contributors
can improve the host shell, visual composition experience, shared UI contracts,
themes, and rendering packages. Enterprise-only modules, hosted services,
managed deployments, support, and commercial integrations may be offered under
separate commercial terms outside this community repository.

`unfurl-ui` is the coordinated frontend workspace for Unfurl. It is the frontend analogue of the multi-module `unfurl-substrate` repo: one coherent layer with multiple narrow apps and packages that release together.

The workspace starts with the host shell and Fabric Studio scaffolding from:

- `docs/HLD-D-fabric-ui-host-shell.md`
- `docs/LLD-unfurl-studio-visual-composition.md`
- `docs/SECURITY.md`
- `docs/RELIABILITY.md`

## Workspace Model

The runnable shell and Studio isolation fixes are described in
[Host deployment and authentication](docs/HOST-RUNTIME.md) and the
[remediation build specification](docs/REPO-host-runtime-gap-remediation-build-spec.md).
Production builds require explicit deployment-owned host configuration.

Proposed runtime UI work is defined separately from current implementation:

- [Reusable chat and settings HLD](docs/HLD-reusable-runtime-experiences.md)
- [Feature contribution and client contracts LLD](docs/LLD-reusable-runtime-experiences.md)
- [Delivery and acceptance plan](docs/REPO-reusable-runtime-experiences-build-spec.md)

```text
unfurl-ui/
  apps/
    host-shell/
    fabric-studio-webapp/
    foundry-webapp/

  packages/
    ui-contracts/
    event-bus/
    component-manifest/
    visual-manifest/
    fabric-scene-model/
    http-transport/
    foundry-client/
    fabric-validation-client/
    theme-engine/
    three-renderer/
    graph-layout/
    design-system/
```

## Apps

| App | Purpose |
|---|---|
| `host-shell` | single-spa host shell frame: routing, navigation, auth/tenant context, import maps, theme mediation, event bus, and mounted app lifecycle. |
| `fabric-studio-webapp` | Unfurl Studio: visual governed composition surface for catalog entries, contracts, substrate profiles, validation intents, and advisor interaction. |
| `foundry-webapp` | Foundry's Configurator and Console ([LLD](docs/LLD-foundry-configurator-and-console.md)): agents, their phase graphs and loops, compositions on a canvas, and runs drawn from checkpoints. Mounted by the host shell or served standalone beside Foundry. Read-only in wave 1. |

## Packages

| Package | Purpose |
|---|---|
| `ui-contracts` | Shared host/app contracts such as `UnfurlMicroAppProps`, event bus types, compatibility ranges, and route metadata. |
| `event-bus` | Host-mediated in-memory event bus implementation for local shell/webapp communication. |
| `component-manifest` | Webapp manifest types and validation helpers. |
| `visual-manifest` | `unfurl-visual.yaml` projection types and visual integrity records. |
| `fabric-scene-model` | Studio scene graph, draft session, view state, and composition state types. |
| `http-transport` | The one HTTP transport the typed clients share: fetch port, per-request bearer token from the host, request timeout, JSON requests and the typed `HttpApiError` (no React). |
| `foundry-client` | The typed Foundry client: management, view and history routes, each with the permission Foundry enforces, and `FoundryApiError` (built on `http-transport`, no React). |
| `fabric-validation-client` | Studio-to-Fabric intent and validation API contracts, and its HTTP client built on `http-transport`. |
| `theme-engine` | Theme manifests, token resolution, component-adaptive policy, and Fabric Studio visual tokens. |
| `three-renderer` | Renderer-facing contracts for generated shapes, GLB assets, ports, pipes, and substrate base plate. |
| `graph-layout` | 2D graph and layout helpers for accessibility and large-catalog workflows, and the Foundry flow layouts (loop shape version 1, `GRAPH` and `SINGLE` patterns). |
| `design-system` | Shared UI primitives and design-token names. |

## Boundary Rules

- The host shell owns frame, routing, permissions, theme mediation, import maps, and app lifecycle.
- Component webapps own capability-specific experiences.
- Fabric Studio is a mounted webapp, not a replacement for the host shell.
- Visual manifests render DCP-declared facts; they do not define compatibility.
- Studio emits operator intents. Fabric validates them. Contracts come from Fabric compiler output.
- Studio deployment choices produce a `DeploymentPolicy` draft. Fabric still resolves the signed `BindingPlan`.
- Packages must not import app code.
- Shared packages should avoid provider SDKs, backend implementation details, or runtime-only assumptions.

## Deployment Planner

Unfurl Studio includes a deployment planner surface for choosing how selected components should physically run before compile/export.

Supported choices:

| Shape | UI Meaning |
|---|---|
| `IN_PROCESS_LIBRARY` | Prefer local embedded components. |
| `MODULAR_MONOLITH_MODULE` | Prefer one process with module boundaries. |
| `STANDALONE_JAVA_APP` | Prefer separate JVM processes. |
| `SPRING_BOOT_SERVICE` | Prefer Spring Boot services. |
| `REMOTE_MICROSERVICE` | Prefer remote service bindings. |
| `CONTAINERIZED_SERVICE` | Prefer platform-managed containers. |
| `MANAGED_EXTERNAL_ADAPTER` | Prefer customer-managed external systems through adapters. |

The Studio component lets operators:

- order `preferredShapes`
- mark `disallowedShapes`
- require isolation for capability patterns such as `ai.*`
- declare runtime facilities such as Java version, Spring Boot, Kubernetes, service mesh, and maximum service count
- pass the resulting policy draft to Fabric during `createDraftComposition`, `resolveDeployment`, or `compileCandidate`

The UI does not serialize its scene graph into a contract. Deployment selections are operator intent and policy input; Fabric resolves the final `BindingPlan`, embeds it in the compiled contract, and signs it with the rest of the contract.

## Build

Install dependencies:

```bash
npm install
```

Type-check the workspace:

```bash
npm run typecheck
```

Clean generated build artifacts:

```bash
npm run clean
```

## Launch Studio

Start the Studio workbench with fixture data for manual UI testing:

```powershell
npm run launch:studio
```

The launcher opens:

```text
http://127.0.0.1:5173/components/fabric-studio/workspace
```

Run the production bundle preview instead:

```powershell
.\scripts\launch-studio.ps1 -Mode preview
```

`npm run dev:studio` runs in live mode against a running Fabric Studio backend. Dev requests are origin-relative (`/studio/...`) and go through the Vite `/studio` proxy (see `apps/host-shell/vite.config.ts`), which forwards to the backend on `:7878` — so you do **not** need to set `VITE_STUDIO_API_BASE_URL`, and a down backend shows a readable proxy error instead of the browser's opaque "Failed to fetch":

```powershell
npm run dev:studio
```

VS Code live debug compounds use `scripts/wait-studio-backend.ps1` to wait for
`http://127.0.0.1:7878/health` before opening the browser. If that wait times
out, start `Studio: backend (:7878)` / `Studio: authoring backend (:7878)` or
switch to fixture mode instead of continuing into Vite proxy errors.

Set `VITE_STUDIO_API_BASE_URL` only to target a backend on a different origin (bypasses the proxy; relies on the backend's dev CORS). For offline mock data with no backend, use fixture mode:

```powershell
npm run dev:studio:fixture
```

Useful options:

```powershell
.\scripts\launch-studio.ps1 -Mode fixture -Port 5174
.\scripts\launch-studio.ps1 -Mode preview -NoOpen
.\scripts\launch-studio.ps1 -Mode preview -NoBuild
```

In dev and preview modes the launcher can also start the Lab service containers first (the same startup
`Startup.ps1` uses, `scripts/Start-DependentServices.ps1`), choosing where their images come from:

```powershell
# Build Fabric Studio, Foundry and Flow from the local checkouts and run them; never pulls.
.\scripts\launch-studio.ps1 -Mode dev -LocalImages
# Run the local images built last time, without rebuilding them.
.\scripts\launch-studio.ps1 -Mode dev -LocalImages -SkipImageBuild
# Run the registry images already on this machine; never pulls, and fails on a missing image.
.\scripts\launch-studio.ps1 -Mode dev -NoPull
# Pull the registry images, then run them.
.\scripts\launch-studio.ps1 -Mode dev -WithServices
```

`-LocalImages` builds with `scripts/Publish-DependentImages.ps1 -Local`. It uses offline Maven against `~/.m2`, cleans
each service module first so a shaded jar never keeps stale classes, and tags the images `unfurl-fabric-studio:local`,
`unfurl-foundry:local` and `unfurl-flow:local`. Those names have no registry prefix, so they can never be confused with,
or replaced by, a pulled image. The stack then starts with `docker compose up --pull never --force-recreate`, so the
containers always run the image just built. Build the Maven prerequisites into `~/.m2` first (for example
`mvn -o clean install` in `unfurl-dcp`), because offline builds resolve dependencies from there.

### Startup With Lab Services

Use the root startup script when Studio should run against the real Lab service
containers instead of fixture data. On Windows, the batch wrapper is the
simplest entry point:

```bat
Startup.bat
```

PowerShell can call the implementation directly:

```powershell
.\Startup.ps1
```

By default, startup pulls these GitHub Container Registry images, starts them
with Docker Compose, waits for their health endpoints, then launches Studio in
live mode at `http://127.0.0.1:5173/components/fabric-studio/workspace`:

```text
ghcr.io/unfurlsystemslab/unfurl-fabric-studio:0.1.0-snapshot
ghcr.io/unfurlsystemslab/unfurl-foundry:0.1.0-snapshot
ghcr.io/unfurlsystemslab/unfurl-flow:0.1.0-snapshot
```

Validate only the dependency pull/start/health path without launching the UI:

```bat
Startup.bat -Mode dev -NoUi
```

Build the images from the local checkouts and run them instead of the registry images, which may be stale. This
never pulls:

```powershell
.\Startup.ps1 -Mode dev -LocalImages
.\Startup.ps1 -Mode dev -LocalImages -SkipImageBuild   # reuse the :local images built last time
```

Run the registry-named images already on this machine without pulling. A missing image fails instead of being
fetched:

```powershell
.\Startup.ps1 -Mode dev -NoPull -NoUi
```

Stop the Lab service containers:

```powershell
.\Stop.ps1
```

Batch and Bash wrappers are also available:

```bat
Stop.bat
```

```bash
./Stop.sh
```

The stop scripts also terminate local Unfurl UI Vite/Node processes on the
Studio ports (`5173`, `5174`, and preview `4173`) plus their child processes.
They do not stop unrelated Docker containers or arbitrary Node processes.

### Debug With VS Code

Open the `unfurl-ui` folder in VS Code and start the Lab stack before launching
the browser debugger:

```powershell
.\Startup.ps1
```

Then run one of the shared launch configurations:

```text
Unfurl UI: Studio (Edge, after Startup.ps1)
Unfurl UI: Studio (Chrome, after Startup.ps1)
```

The launch configuration does not start Docker, Fabric, Foundry, Flow, or Vite.
Its preflight task only verifies that `Startup.ps1` already made
`http://127.0.0.1:7878/health`, `http://127.0.0.1:7979/health`,
`http://127.0.0.1:8080/health`, and the Studio UI route on `:5173` reachable.
If any check fails, restart with `.\Startup.ps1` before debugging.

Use `-RemoveVolumes` only when you want to delete the local state volumes created by
Docker Compose: Fabric Studio's (`unfurl-fabric-state`) and Foundry's (`unfurl-foundry-state`, its agent, composition
and run state). Foundry runs its development profile (`profiles/foundry-runtime-profile.yaml`, authentication
disabled), because this stack has no identity provider; its deployment is mounted read-only one concern at a time, as
its image requires, and only that profile's `.foundry/` state folder is writable.

```powershell
.\Stop.ps1 -RemoveVolumes
```

Foundry credentials remain outside source. Put local values such as
`UNFURL_FOUNDRY_CREDENTIAL_KEY`, `GEMINI_API_KEY`, and
`UNFURL_FOUNDRY_MODEL_PROVIDER=spring-ai-google-genai` in
`../.debug/foundry.env`, or export them in the shell before startup. The script
copies the Foundry deployment metadata into `.startup/foundry-deployment` and
rewrites Fabric tool endpoints for the Docker network; `.startup/` is ignored.

Build and push the dependent images to the Lab registry:

```powershell
.\scripts\Publish-DependentImages.ps1 -Push
```

For a local push, Docker must be logged into GHCR with a token that has
`write:packages`, `read:packages`, and access to `UnfurlSystemsLab`:

```powershell
$env:GHCR_USER = gh api user --jq .login
$env:GHCR_TOKEN = "<classic PAT with repo, read:packages, write:packages>"
$env:GHCR_TOKEN | docker login ghcr.io -u $env:GHCR_USER --password-stdin
.\scripts\Publish-DependentImages.ps1 -Push
```

The same image publish path is available in GitHub Actions as the manual
`Manual Publish Lab Docker Images` workflow. It uses the org `CI_REPO_TOKEN` to
check out private Lab repos, read Maven packages, and push GHCR images.

Or publish first and then start:

```powershell
.\Startup.ps1 -PublishImages
```

Bash is also available on machines with Docker and PowerShell installed:

```bash
./Startup.sh --mode dev
```

### Demo fallbacks

By default the workspace shows real backend data or an honest empty/error state. When an
endpoint returns nothing it does **not** invent content — no generated catalog, no sample
assembly, no local demo replacement options. To re-enable that demo content for offline UI
development, demos, or screenshots without a live backend:

```powershell
$env:VITE_STUDIO_DEMO_FALLBACKS = "true"
npm run dev:studio
```

### Extend a published assembly

The Catalog pane includes **Published assemblies**. Select an operator-approved release, enter a new assembly id,
then choose **Create editable draft**. Fabric verifies and imports its pinned components and source; add Flow or other
catalog components, then compile and sign the new composition. Existing published releases are unchanged. Runtime
agent/workflow configuration is not copied. Operators configure the tenant-scoped release locators and trust keys as
explained in `../unfurl-fabric/docs/examples/foundry-assemblies/README.md`, "Extend a published flavour in Studio".
# Deployment secret setup

After an emit preview succeeds, open **Substrate & Topology → Configure deployment secrets** below its secret requests.
Enter the existing `UNFURL_FOUNDRY_CREDENTIAL_KEY` in its password field and click **Save value**. Status changes to
**Configured — value hidden**; the value cannot be read back. Remove value explicitly erases that scoped setting.
Settings are tenant/environment scoped, encrypted in Fabric's state volume, and excluded from snapshots and exports.
Fixture mode cannot provision secrets. This provisions the next apply; it does not restart an existing service.

UI deployment resolves only the requested scoped secrets on Fabric and hands the worker a private
operation-local env file, removed after dispatch. The worker never mounts the encrypted secret store.
For operators using the existing CLI instead, the explicit scope is:

```powershell
fabric apply --plan <emitted-directory> --target <target.yaml> --studio-tenant tenant-local --studio-environment unfurlfoundryonly --studio-state-path <studio-state.json>
```

`fabric deploy` accepts the same flags for a single target. Secret flags are supported for local Compose only and
cannot be combined with `target.options.secretsFile`. The worker passes only manifest-requested values to Compose in
a protected temporary env file and removes it after apply; a dry-run checks availability without creating that file.
Back up `studio-deployment-secrets/` beside the state file, including its master key. The supplied Compose state volume
already covers this directory. Rebuild Fabric and UI after updating; rebuild the deploy-emitter dependency first.

# Signing from Studio

In **Compile & Sign**, use the **Signing key** card to **Generate signing key** on Fabric, then review its public
fingerprint and choose **Trust this public key** to approve verification and emit. Finally tick **Request signed
compile** and click **Compile & Validate**. You can download the public key; the private key stays on Fabric.
Generation is durable and idempotent, scoped to the tenant, and requires a state-backed Fabric server. Keys persist
under `studio-signing/` beside the state file (inside the existing state volume with the supplied Docker Compose).
Back up that directory securely. Operator-configured keys take precedence and remain read-only in Studio. If the
operator has configured a trust directory, they must approve the downloaded public key there. Fixture mode cannot
provision real keys. Deploying these changes requires rebuilding both Fabric and UI images.


### Kubernetes lifecycle in Studio

Kubernetes environments now expose Deploy, Validate, Inspect, Stop, Resume and Remove through the
installed worker's capabilities. Stop and Remove require confirmation. Actions use the retained signed
deployment source and do not require a fresh compile. Platform operators install the Kubernetes
worker, namespace-scoped credentials and reachable execution network first; tenant users select it
in Manage environments. See [setup and real-cluster evidence](../unfurl-deployment/docs/LLD-deployment-lifecycle.md#verified-kubernetes-setup-and-evidence-2026-12-02).
Rollback and application-log export are not exposed. Local kind verification does not establish
managed-cloud, performance or concurrency readiness.


### Functional testing from Studio

In **Substrate & Topology**, choose an environment and use **Functional tests** below deployment.
Select its current successful deployment, add HTTP/API cases with expected status and optional
JSON-pointer/header assertions, review the request-effects acknowledgment and click **Run functional
tests**. You can edit/import the declarative JSON suite, inspect per-case results and request cancellation.
Results are pinned to that deployed contract and workload, separate from health checks. Performance and
concurrency testing are not implied. Platform operators first bind allowed service routes and test-principal
references on the execution worker; older deployments need a fresh observed apply.
See [functional-testing setup](../unfurl-deployment/docs/LLD-deployment-lifecycle.md#d-ft-operator-setup-and-user-sequence).

In Manage environments, enter the runtime input option (for example `foundryDeploymentRootPath`), then select **Runtime configuration folder**. Studio automatically packages the folder contents and uploads them through Fabric; save the environment to retain the returned input reference. Select only non-secret configuration. Existing ZIP upload remains available.

## Foundry Configurator and Console

The `foundry-webapp` reads a running Foundry ([LLD §9](docs/LLD-foundry-configurator-and-console.md#9-wave-1-the-read-only-configurator-and-console)).
For a step-by-step walk-through of how Foundry and this webapp were added to Unfurl UI, to follow when adding the next
component's UI, see [Example: adding Foundry and its UI](docs/examples/adding-foundry-and-its-ui.md).
In development both dev servers proxy `/foundry` to the Foundry named by `UNFURL_FOUNDRY_URL` (default
`http://127.0.0.1:7979`), removing the prefix.

Hosted, in the host shell's local development runtime (no authenticated identity, so requests name the tenant and user
in headers, as a Foundry without identity in its contract expects):

```powershell
$env:UNFURL_FOUNDRY_URL = 'http://127.0.0.1:7979'
$env:VITE_STUDIO_TENANT_ID = '<tenant>'
npm run dev:studio
# then open http://127.0.0.1:5173/components/foundry
```

Standalone, the page reads `window.unfurlFoundry` (`FoundryStandaloneConfig`) from the `foundry-config.js` the deployment
serves at the page's base path. `authMode` follows the signed contract: `oidc` with a `getAccessToken` when identity is in
it, `none` when it is not; anything else, or `oidc` without a token source, is refused. The base path is fixed when the
page is built (`/` by default); the configuration, the assets and the routes all resolve from it, so deep links and
refreshes work. The production page is written to `apps/foundry-webapp/build/standalone`:

```powershell
npm run dev -w @unfurl/foundry-webapp
npm run build -w @unfurl/foundry-webapp                      # served at /
npx -w @unfurl/foundry-webapp vite build --base /ops/foundry/   # served under a prefix
```

The browser gate exercises both mounts and both identity paths against two real Foundry servers; its settings are
listed in the header of `scripts/verify-foundry-webapp.mjs`:

```powershell
npm run typecheck
npm run test:browser:foundry
```
