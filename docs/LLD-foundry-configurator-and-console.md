# LLD: Foundry Configurator and Console webapp

Status: **proposed design, for review**, except section 1.1 (`http-transport`, wave 0, implemented 2026-12-08) and
section 9 (wave 1, the read-only Configurator and Console, implemented 2026-12-09), section 10 (wave 3, agent
editing, implemented 2026-12-09), section 11 (wave 4, composition editing, implemented 2026-12-10), section 12 (wave 5,
supervisor, implemented 2026-12-10) and section 13 (wave 2, durable views, implemented 2026-12-11). The model, the
management routes and the decisions are in unfurl-foundry
[HLD-agent-configurator-and-console](../../unfurl-foundry/docs/HLD-agent-configurator-and-console.md) (called "the
HLD" below); this document is how the webapp is built on them.

Governing documents: [HLD-D](HLD-D-fabric-ui-host-shell.md) (single-spa host shell, webapp independence, hosted and
standalone modes, manifests), [HLD-reusable-runtime-experiences](HLD-reusable-runtime-experiences.md) and its
[LLD](LLD-reusable-runtime-experiences.md) (conversation and approval experiences).

## 1. Packages

| Package | Kind | Responsibility |
|---|---|---|
| `apps/foundry-webapp` | new app | the webapp: single-spa lifecycle, routes, Configurator and Console screens |
| `packages/foundry-client` | new, shared | the typed Foundry client that [HLD-reusable-runtime-experiences](HLD-reusable-runtime-experiences.md) already plans for conversations; this webapp adds the management, view, history and wait calls to it (Adapter: HTTP to typed calls; no React). Whichever lands first creates the package; there is one Foundry client, not two |
| `packages/http-transport` | new, extracted | the transport pieces `fabric-validation-client/src/httpClient.ts` already has (`FetchLike`, request timeout, bearer header from `getAccessToken`, error-envelope parsing into a typed error) moved out so both clients use one copy; `fabric-validation-client` re-exports what it exported before, so its callers do not change |
| `packages/graph-layout` | extended | adds the layouts in section 4 beside `gridLayout` |
| `packages/design-system`, `theme-engine`, `ui-contracts`, `component-manifest` | reused | tokens, theme, `UnfurlMicroAppProps`, the manifest |

### 1.1 `http-transport` (wave 0)

The one copy of the HTTP transport that every typed client in this workspace builds on. It knows nothing about any
service's routes or error vocabulary, and it imports no React. Each piece below moved out of
`fabric-validation-client/src/httpClient.ts` unchanged in behavior, so Fabric Studio's requests, headers, timeouts and
messages are byte-for-byte what they were.

| Export | Pattern | Contract |
|---|---|---|
| `FetchLike`, `FetchResponseLike` | Port | the minimal fetch shape a client needs (method, string headers, string body, abort signal; `ok`, `status`, `statusText`, `json()`, and the optional `arrayBuffer()` a binary download needs), so tests and hosts can supply their own |
| `AccessTokenProvider` | Port | the host's `getAccessToken`: called once per request, never cached or persisted |
| `createBearerFetch(fetch, getAccessToken?)` | Decorator | without a provider, the request goes out unchanged with no `Authorization` header (identity not in the contract). With one, each request gets a fresh `Authorization: Bearer <token>`; an empty token is refused before any request is sent, and a request aborted while the token was fetched is not sent |
| `createTimeoutFetch(fetch, timeoutMs, serviceName)` | Decorator | aborts and rejects after `timeoutMs`, for the response headers and again for the body (`json()`, or `arrayBuffer()` when the response has one). Messages: `<serviceName> timed out after <n> ms: <METHOD> <url>` and `<serviceName> response body timed out after <n> ms: <METHOD> <url>`. `undefined` disables it |
| `normalizeRequestTimeoutMs(value, defaultMs)` | Guard | absent gives `defaultMs`, `0` disables the guard, a negative or non-finite value is a configuration error, anything else is truncated to a whole millisecond of at least 1 |
| `normalizeBaseUrl(url)`, `queryString(values)` | helpers | a non-blank base URL without its trailing `/`; a query string from the non-blank values, or `""` |
| `HttpApiError` | typed error | a non-2xx answer: `status`, and `body`, the service's parsed JSON error envelope (`undefined` when there was none). Each client reads its own service's envelope from `body`, usually through a subclass (Fabric Studio's `StudioApiError`) |
| `createHttpTransport(options)` | Factory | composes the above in this order, so the token is fetched inside the timeout: `fetch` (or `globalThis.fetch`; required), the bearer decorator, the timeout decorator (`requestTimeoutMs`, else `defaultRequestTimeoutMs`), then the base URL. It returns `{ baseUrl, request, requestBytes }` |
| `HttpTransport.request<T>(method, path, body?, headers?)` | Adapter | one JSON request to `baseUrl + path` with `Content-Type: application/json` and the caller's headers. A body is sent as JSON when given. A non-2xx answer throws `options.createError(message, status, body)` (default: `HttpApiError`) with the message `<serviceName> failed: <METHOD> <path> HTTP <status> <statusText>`; a `204` resolves to `undefined` |
| `HttpTransport.requestBytes(path, headers?)` | Adapter | one `GET` of a binary body (a ZIP download), through the same decorators, so it carries the bearer token when the host supplies one and nothing when it does not (a plain link cannot). It sends no `Content-Type` and answers the body's bytes. A non-2xx answer throws exactly as `request` does; a fetch whose responses have no `arrayBuffer()` is refused with `<serviceName> cannot read binary responses` |

`fabric-validation-client` builds its client on `createHttpTransport` with `serviceName: "Fabric Studio API"`, a
default timeout of `DEFAULT_STUDIO_REQUEST_TIMEOUT_MS` and `StudioApiError` (now a subclass of `HttpApiError`) as its
error. It re-exports `FetchLike` and `FetchResponseLike`, so its callers' imports do not change. `foundry-client` (wave
1) builds on the same transport and reads Foundry's own error envelope from `HttpApiError.body`.

## 2. Mounting

- `foundry-webapp` exports `bootstrap`, `mount` and `unmount` exactly as `fabric-studio-webapp/src/lifecycle.tsx`
  does: a root per DOM element, an error boundary that keeps the shell alive, and only host-supplied context
  (`props.api.componentBaseUrl` as Foundry's base URL, `props.tenantId`, `props.auth.getAccessToken`, `props.user`).
- **Standalone** it is served next to Foundry in the assembly; **hosted** it is a host-shell webapp and can be mounted
  as a Studio view. Its manifest (HLD-D section 8) is a projection of Foundry's claim, as HLD-D 8A requires.
- **Identity, both paths** (HLD section 10). With identity in the contract the host supplies `getAccessToken`, and
  every request carries the bearer token; a `401` or `403` is shown with the permission the route needs. Without it,
  `getAccessToken` is absent, no header is sent, and a persistent banner says the deployment is unauthenticated on a
  trusted network. The webapp never chooses between these itself; it follows what the host supplies.

## 3. Routes

| Route | Screen |
|---|---|
| `/configurator` | orchestrations and agents of the tenant (`GET /management/compositions`, `GET /management/agents`) |
| `/configurator/compositions/new?pattern=` | a new orchestration from a pattern |
| `/configurator/compositions/:ref` | the canvas of one composition version (`.../view`), or its draft |
| `/configurator/agents/:ref` | the phase graph of one agent version, or straight to the loop for a single phase |
| `/configurator/agents/:ref/phases/:phaseId` | the loop of one phase |
| `/configurator/models`, `/configurator/budgets` | providers and model revisions; budgets (only when the profile serves them) |
| `/console/runs/agents/:runId`, `/console/runs/compositions/:runId` | a run on its loop or canvas |
| `/console/chat`, `/console/waits`, `/console/cost` | chat; every open wait (approvals, escalations, unknown outcomes, handoff limits); usage and budgets |

`:ref` is `id@version`, URL-encoded.

## 4. Rendering

- **One renderer, two uses.** `FlowPicture` (React, SVG, like Studio's `GraphPanel`) draws positioned nodes and
  edges. The Configurator passes settings summaries; the Console passes the same picture with a run overlay (active
  node, counters on back edges, failed or waiting markers).
- **The loop layout.** The HLD's view answers the stages and back edges with `loopShapeVersion`. `graph-layout` gains
  `loopLayout(shapeVersion, view)`: a fixed position table per known shape version (Strategy, one per version). An
  unknown version renders an explicit "This Foundry uses a loop shape this UI does not know (version N)" message and
  the stage list as a table, never a guessed drawing.
- **Pattern layouts.** `graph-layout` gains `patternLayout(pattern, view)`: `SINGLE` one node; `ROUTER` classifier on
  top, branches in a row, fallback marked; `SUPERVISOR` supervisor on top, workers below from its agent tools;
  `HANDOFF` participants in a ring with handoff edges and their finish edges to the output gate; `GRAPH` layered by
  dependency (longest-path layering). All end at the output gate and the response node.
- **Unavailable stages** (HLD 5.4) are drawn greyed with their reason as visible text, not hidden or tooltip-only.

## 5. Configurator

- **Draft store.** A draft is an unsaved agent or composition definition kept per tenant in the browser
  (`sessionStorage`), keyed by the version it was derived from. Saving posts it to the create route; the answer's
  `agentRef` or the composition reference replaces the draft. A `409 ..._VERSION_EXISTS` keeps the draft and asks for
  a new version string; nothing is overwritten.
- **Validation.** Every edit is sent, debounced, to the dry-run validate route; the answer's messages are shown on the
  stage, task or edge they name, and its view redraws the picture. The webapp holds no validation rules. If the
  validate route cannot be reached, saving is disabled with that reason.
- **Choices come from the server.** Model choices from the model registry, tools from `GET /management/tools`, agents
  for slots and agent tools from `GET /management/agents`, input policies from `GET /management/input-policies`.
  Which optional capabilities exist comes from `GET /management/profile` (served capabilities and bindings); a
  capability absent there is shown unavailable with its reason, per HLD section 10.
- **Stage panels.** One form per stage of HLD 5.1, editing exactly the fields that table names. Back-edge limits are
  edited on the edge itself.
- **Pattern editors.** Router: classifier slot, branch slots with their `when` conditions, `maxBranches`,
  `onNoRoute`. Supervisor: the supervisor slot; workers are edited as the supervisor agent's agent tools. Handoff:
  participant slots, handoff and finish edges, `maxHandoffs`, `onLimit` (no preselected value), the state schema,
  and the optional `extension` (offered only with `ESCALATE`), showing the resulting ceiling as the author edits.
  Graph: tasks and edges.
- **Read-only cases.** Deployment agents and compositions, and every editor when its store is not in the contract,
  open read-only with the reason; "Save as new" from a deployment agent creates a created agent of a new identity.
- **Run.** Saves the draft as a version, starts it, and opens it in the Console.

## 6. Console

- **Agent runs.** The checkpoint from `GET /management/agents/runs/{runId}`; live events from `GET
  /streams/agent-runs/{runId}` while the run is not terminal, the history route afterwards (HLD 4.3). A history
  answered with `source: CHECKPOINT` is drawn from the projection with a visible note that per-event detail is not kept
  in this assembly. `completeness` is always shown: `COMPLETE` quietly, `OPEN` as "run still in progress", and
  `INCOMPLETE` as a banner listing each affected epoch with its counted and stored numbers and the reason;
  `410 HISTORY_EXPIRED` is shown as such. Stored events are Foundry's stream projection (`RuntimeStreamEventType`), an
  allow-list: `PHASE_CHANGED` moves a phase, `TOOL_CHANGED` the tool stages (a call running, or waiting for approval),
  `WAITING` the waiting marker and `COST_CHANGED` the token totals. Model, validation, correction and guardrail events
  are not projected, so the Console marks no stage from them (13.5).
- **Composition runs.** The checkpoint from `POST /compositions/query`, refreshed with backoff while not terminal
  (there is no composition stream today), and the history route afterwards. A task opens its agent's run; a
  supervisor's agent-tool call opens the worker's run (from checkpoint histories in wave 5, 12.6; from the events
  `TASK_CHANGED` and `DELEGATION_CHANGED` in wave 2); handoffs advance the handoff counter.
- **Waits.** Listed from `GET /management/waits` (HLD 4.4); each item carries its allowed decisions, its resolution
  route and the permission it needs, and the Console offers exactly those decisions through that route. A tool
  approval's arguments are fetched from `GET /management/approvals` when the person opens it. Composition waits
  resolve through the typed `POST /compositions/resume`: `TASK_ESCALATION` (`RETRY`, `FAIL`),
  `TASK_OUTCOME_UNKNOWN` (`RETAKE`, shown with the server's `FENCE_UNAVAILABLE` reason while it is refused, or `FAIL`,
  with a warning that an unreachable original execution may still finish and its result will be recorded but not
  used), and
  `HANDOFF_LIMIT` (`FAIL`, `ASSIGN_FINISH`, and `GRANT_HANDOFFS` only when the composition declares `extension` and
  grants remain, showing the grants left and the ceiling). `409 WAIT_ALREADY_RESOLVED` refreshes the list.
- **Chat** uses the conversation experience of the reusable-runtime-experiences LLD; it is not reimplemented here.
- **Cost** shows usage rollups and budgets when the profile serves them, otherwise the reason they are absent.

## 7. Tests

- Lifecycle: mount and unmount in hosted and standalone modes; the boundary contains a render failure.
- Identity both paths: with `getAccessToken` the header is sent and a `403` names the permission; without it no
  header is sent and the unauthenticated banner shows.
- Client: every route's request and response shape against recorded fixtures of Foundry's OpenAPI; error envelopes
  become typed errors.
- `http-transport` extraction: `fabric-validation-client`'s existing tests pass unchanged.
- Layouts: each pattern and the known loop shape produce stable positions; an unknown shape version renders the
  message and the table.
- Configurator: validate-route messages land on the named element; a save conflict keeps the draft; read-only reasons
  for deployment items and absent stores; `onLimit` has no preselected value.
- Handoff escalation: the grant choice appears only with `extension` and remaining grants; a refused grant keeps the
  run waiting and shows `HANDOFF_EXTENSION_NOT_ALLOWED`.
- Console: an event sequence drives the overlay and counters; a finished run loads from history, both `EVENTS` and
  `CHECKPOINT` sources, with each `completeness` state (including `RECOVERY` and `CHECKPOINT_HISTORY_UNAVAILABLE`)
  and expiry shown; composition polling stops at a terminal state; a handoff
  run's repeated participant (`a1` A, `a3` A) shows as two activations.
- Waits: every kind from fixture lists offers exactly its allowed decisions on its route; `RETAKE` refused with
  `FENCE_UNAVAILABLE` keeps the wait open and shows the reason; `FAIL` on an unknown outcome shows the warning; a
  stale wait answers `409` and the list refreshes.
- Optional capabilities: each row of HLD section 10, present and absent, from fixture profiles.

## 8. Delivery

In waves, each gated on its Foundry slice, as
[REPO-foundry-configurator-and-console-build-spec](REPO-foundry-configurator-and-console-build-spec.md) lists.

| Wave | Status |
|---|---|
| 0 transport extraction | implemented 2026-12-08 (section 1.1) |
| 1 read-only Configurator and Console | implemented 2026-12-09 (section 9) |
| 2 durable views | implemented 2026-12-11 (section 13) |
| 3 agent editing | implemented 2026-12-09 (section 10) |
| 4 composition editing | implemented 2026-12-10 (section 11) |
| 5 supervisor | implemented 2026-12-10 (section 12) |
| 6 and 7 | not started |

## 9. Wave 1: the read-only Configurator and Console

Built on Foundry Phase 10 slice 1. Everything here is read-only; editing, waits and live events arrive with the waves
that need them.

### 9.1 What wave 1 serves, and what it states as not yet served

| Route (under the webapp's base path) | Screen | Foundry routes (permission) |
|---|---|---|
| `/configurator` | the tenant's agents; the compositions section; open a composition or a run by reference | `GET /management/agents` (`foundry.agent.discover`), `GET /management/profile` (`foundry.profile.read`) |
| `/configurator/agents/:ref` | the phase graph; a single-phase agent opens its loop directly | `GET /management/agents/{ref}/view` (`foundry.agent.discover`) |
| `/configurator/agents/:ref/phases/:phaseId` | one phase's loop | as above |
| `/configurator/compositions/:ref` | the composition canvas | `GET /management/compositions/{ref}/view` (`foundry.composition.discover`) |
| `/console/runs/agents/:runId` | the run on its phase graph and loop, with its timeline | `GET /management/agents/runs/{runId}` and `.../events` (`foundry.agent.read`), then the agent's view |
| `/console/runs/compositions/:runId` | the run on its canvas, with its timeline | `GET /management/compositions/runs/{runId}/events` (`foundry.composition.read`), then the composition's view |

- **No composition list yet.** Foundry serves `GET /management/compositions` from slice 4. Until then the compositions
  section says exactly that, and offers opening a composition by its exact `id@version`. Nothing is listed from any
  other source.
- **Whether compositions are served at all** comes from `GET /management/profile`. The view routes are served only
  when its `routes` include `GET /management/compositions/*` (Foundry LLD 7.1). If they don't, the section says that
  this Foundry does not serve compositions (`composition.run` is not in its profile). If the profile cannot be read,
  the section shows that failure (for example the `foundry.profile.read` permission), and opening by reference stays
  available, so the view route's own answer decides.
- **Not in wave 1:** models, budgets, cost, chat, waits, new compositions and editing. They are not in the
  navigation, so nothing is shown as present when it is not.
- **Composition runs are drawn from the history route only.** Its content-free summary is enough to draw the canvas,
  and unlike `POST /compositions/query` it never carries the run's input.

### 9.2 `foundry-client` (Adapter, no React)

- **Built on `http-transport`:** `createFoundryClient({baseUrl, fetch?, getAccessToken?, tenantId, userId,
  requestTimeoutMs?})`, with `serviceName: "Foundry API"` and a 60-second default timeout. It re-exports the
  transport's `FetchLike` and `FetchResponseLike`, as `fabric-validation-client` does, so a caller passing a `fetch`
  depends on the client only.
- **Caller headers, both identity paths.** With `getAccessToken` (identity in the contract) the bearer token names the
  caller, and no `X-Unfurl-Tenant` or `X-Unfurl-User` headers are sent. Without it (identity absent) both headers are
  sent on every call, from the host's `tenantId` and `user.id`, because Foundry requires them on a trusted network
  (`400 TENANT_REQUIRED`).
- **The route table.** `FOUNDRY_OPERATIONS` lists each call's method, path template and permission, taken from
  Foundry's OpenAPI (`x-dcp-permission`). A test checks every entry against a recorded copy of Foundry's served
  `/openapi.json`, so the table cannot drift from the server.
- **The error.** `FoundryApiError` extends `HttpApiError`. It adds `code`, from Foundry's envelope `{error, code}`, and
  `permission`, the permission the refused route needs. Foundry's `403` says only "operation is not permitted"; the
  client knows which permission that route needs, so the screen can name it.
- **Wave 1 calls:**
  - `profile()`;
  - `listAgents()`;
  - `agentView(ref)`;
  - `compositionView(ref)`;
  - `agentRun(runId)`;
  - `agentHistory(runId, page)`;
  - `compositionHistory(runId, page)`.

  `page` is `{limit, after?}`. A reference or run id is URL-encoded into the path.
- **Types** mirror Foundry's view records (`ManagementViews`, `ConfiguratorViews`, `CheckpointHistoryProjector`).
  Instants come back as epoch seconds (a number, possibly fractional), so `FoundryInstant` is `number | string`, and
  `instantToDate` reads both forms.
- **Status vocabularies.**
  - Agent runs: `PENDING`, `RUNNING`, `WAITING`, `COMPLETED`, `FAILED` and `CANCELLED`.
  - Composition runs: the same.
  - Tasks: the same, plus `SKIPPED`.
  - `isTerminalRunStatus` is true for `COMPLETED`, `FAILED` and `CANCELLED`.

### 9.3 `graph-layout`: flow layouts (Strategy)

- **Common shapes.** `FlowNode {id, label, kind, detail?}` and `FlowEdge {id, from, to, kind, label?}`. The positioned
  picture `PositionedFlow {nodes (x, y, width, height), edges, width, height}` is pure data with stable positions.
- **`loopLayout(shapeVersion, loop)`** looks up a fixed position table per known version (a Strategy per version).
  - **Version 1:** the ten stages run top to bottom in loop order. `safe-failure` sits beside `budget`, off the main
    line, because it is reached only by `budget-stop` or a failure. Each back edge is drawn from its `from` stage to
    its `to` stage, labelled with its limit, for example `maxToolIterations 3`.
  - **Unknown version:** the answer is `{kind: "UNKNOWN_SHAPE", version}`, never a guessed drawing.
- **`patternLayout(pattern, graph)`.**
  - `GRAPH`: longest-path layering over the `FLOW` edges, one row per layer, in definition order within a row.
  - `SINGLE`: one node.
  - Both end with an output-gate node (kind `GATE`) and a response node (kind `RESPONSE`). Every task without an
    outgoing edge leads to the output gate. Those two nodes are drawing elements, not data.
  - **Their ids never restrict Foundry's.** Any task id Foundry accepts is drawn, including `output-gate` and
    `response`. The drawing's own nodes and edges take ids no node or edge of the graph uses: the preferred id
    (`output-gate`, `response`, `to-gate:<task>`, `gate-to-response`), or else the first free `<preferred>#<n>`
    counting from 2. A drawing element is found by its kind, never by its id.
  - `HANDOFF` answers `{kind: "UNSUPPORTED_PATTERN", pattern}` until its wave (6). `ROUTER` is drawn from wave 4
    (11.5) and `SUPERVISOR` from wave 5 (12.5). Foundry answers only `GRAPH` before its slice 4.
  - A cycle in `GRAPH` edges, which Foundry's validation refuses, answers `{kind: "INVALID_GRAPH"}` and is never
    drawn.
- **The phase graph** reuses the `GRAPH` layering over phases, with dependencies and conditional edges as its edges.

### 9.4 `foundry-webapp`

- **Lifecycle.** `bootstrap`, `mount` and `unmount` work as Studio's do, with a boundary that keeps the shell alive.
  The webapp's router uses a `basename`, so the same routes work under the host's route prefix and at `/` when
  standalone.
- **Hosted mount.**
  - Foundry's base URL is `props.api.componentBaseUrl`, the tenant is `props.tenantId` and the user is
    `props.user.id`.
  - The identity path follows the host: when the host's `localDevelopment` mount flag says it has no authenticated
    identity (`HostRuntime.authentication: "local-development"`, set by the deployment), `getAccessToken` is not used.
    Otherwise `props.auth.getAccessToken` is used.
- **Standalone mount.**
  - `startStandalone(window.unfurlFoundry)` reads HLD-D 9.2's `StandaloneAppConfig`: `{mode: "standalone",
    componentBaseUrl, authMode, themeId, tenantId, userId, getAccessToken?}`. The deployment serves it beside Foundry
    and supplies it, as it supplies `window.unfurlHost` to the host shell.
  - `authMode: "oidc"` (identity in the contract) requires `getAccessToken`; without it the webapp refuses to start
    with that reason, never falling back to no identity.
  - `authMode: "none"` (identity not in the contract) sends no token and shows the banner.
  - The development-only `authMode: "dev"` is not offered: a mode outside the contract's two is refused.
  - **The page's base path is the deployment's, fixed when the page is built** (Vite's `base`: `/` by default, or
    `vite build --base /<prefix>/` for a page served under a prefix). Everything the page loads is resolved from that
    base, never from the current route, so a deep link or a refresh at any route works:
    - the configuration is `<base>foundry-config.js` (`%BASE_URL%foundry-config.js` in `index.html`), which the
      deployment serves there;
    - the built assets are `<base>assets/…`;
    - the router's `basename` is the same base (`import.meta.env.BASE_URL`, passed by the page's entry to
      `startStandalone`), so routes and the files they need cannot disagree. The configuration carries no base path.
  - The production page is built into `build/standalone` (`npm run build -w @unfurl/foundry-webapp`), apart from the
    compiled modules in `dist`.
- **Identity banner.** Without identity a persistent banner says: "This Foundry is unauthenticated: it trusts the
  network, and requests name the tenant and user in headers." A `401` or `403` names the permission the route needs.
- **`FlowPicture`** (React, SVG) draws a `PositionedFlow`:
  - every node is a labelled box with its detail as visible text;
  - every edge is a path with its label;
  - an unavailable stage is greyed, with its reason as visible text;
  - an optional overlay gives each node a status (`running`, `waiting`, `completed`, `failed` or `skipped`), drawn as a
    class and a visible status word.

  The unknown loop shape draws the HLD's sentence ("This Foundry uses a loop shape this UI does not know (version
  N)") above the stage list as a table. An unsupported pattern does the same with its tasks.
- **Runs drawn from checkpoints.**
  - **Agent runs:** each phase node gets the status of the run's `PhaseView`. A tool wait names its tool and approval
    id. The loop of a selected phase shows the phase's status, the run-wide counters (checkpoints, calls by kind and
    by outcome) and its timeline.
  - **Composition runs:** each task node gets its task's status.
  - **The note.** The history's `source: CHECKPOINT` is drawn with the visible note "Per-event detail is not kept in
    this assembly: this run is drawn from its checkpoints." The active stage within a phase is not known from
    checkpoints and is not drawn; it comes with events (wave 2).
  - **Refresh.** While the run is not terminal, the run and its history are refreshed with backoff (1, 2, 4 and 8
    seconds, then every 15 seconds). Refreshing stops at a terminal status or on unmount.
  - **The timeline** is read in pages of 200 until `nextCursor` is `null`.
- **Manifest.** `foundryWebappManifest`: component `foundry`, route prefix `/components/foundry`, navigation
  Operate / Foundry, and permissions `[foundry.agent.discover]`, the permission of its first screen.
  - The permission is checked against the recorded OpenAPI, so it is never invented (HLD-D 8A).
  - The webapp exports the manifest alone as `@unfurl/foundry-webapp/manifest`, so the host reads it eagerly without
    loading React or the screens; the lifecycle (with the webapp's own `foundry-` prefixed stylesheet) is loaded
    lazily when the route is mounted.
  - The host shell registers the manifest with the `bundled:foundry` loader. Its local development runtime registers
    it beside Studio and grants the manifest's permission to the local user; a deployment's `window.unfurlHost`
    registers it the same way.
  - The host's component base URL for `foundry` is `/foundry` in development. Vite proxies that to
    `UNFURL_FOUNDRY_URL`, default `http://127.0.0.1:7979`, removing the prefix. The standalone page's dev and preview
    servers do the same, and its `foundry-config.js` is the deployment's (never bundled).

### 9.5 Tests (wave 1)

- **Client:**
  - each call's method, path, headers and decoded answer, against fixtures recorded from a real Foundry;
  - both identity paths' headers;
  - `FoundryApiError` with code and permission;
  - every `FOUNDRY_OPERATIONS` entry and the manifest permission found in the recorded `/openapi.json`.
- **Layouts:** stable positions for loop shape version 1, `GRAPH` (layers, rows, output gate) and `SINGLE`;
  `UNKNOWN_SHAPE`, `UNSUPPORTED_PATTERN` and `INVALID_GRAPH`.
- **Webapp:**
  - hosted mount and unmount, standalone mount, and the standalone refusal for `oidc` without a token source;
  - the boundary contains a render failure;
  - the banner shows only without identity, and a `403` names the permission;
  - an unknown shape version shows the sentence and the table;
  - an agent run and a composition run are drawn from checkpoint history with the note, and polling stops at a
    terminal status;
  - the compositions section shows Foundry's slice-4 reason, and the not-served reason.
- **Real Foundry:**
  - the fixtures are recorded from Foundry built from slice 1, in both identity paths (the secured profile with signed
    tokens, and the runtime profile without identity). The webapp's screen tests replay them by method and path; a
    request nothing recorded answers fails the test. Variants a test needs (a run still running, an unknown shape
    version, a profile without compositions) are derived from a recorded answer and say so.
  - `scripts/verify-foundry-webapp.mjs` (`npm run test:browser:foundry`) then runs the webapp in Chromium against two
    real Foundry servers, one with identity in its contract and one without, through the dev servers' `/foundry`
    proxies. It starts an agent run and a composition run on each through Foundry's own routes, and checks, hosted
    (host shell) and standalone, on both identity paths: the Configurator's agents, a loop and the canvas; both runs
    drawn from checkpoints with the note until terminal; a deep link opened and refreshed; every request's credentials
    (bearer token, or tenant and user headers and the banner); the hosted unmount; and the standalone refusal of `oidc`
    without a token source. The standalone page is the production build, served by `vite preview`: once at `/`, and
    once built for a prefix (`/ops/foundry/`). The configuration is answered only at the base's
    `foundry-config.js`, so a page that asked anywhere else would refuse to start. Its
    settings are all required: `UNFURL_FOUNDRY_SECURED_URL`, `UNFURL_FOUNDRY_SECURED_TOKEN`, `UNFURL_FOUNDRY_OPEN_URL`,
    `UNFURL_FOUNDRY_TENANT`, `UNFURL_FOUNDRY_AGENT` and `UNFURL_FOUNDRY_COMPOSITION`, and from wave 3
    `UNFURL_FOUNDRY_READONLY_URL` (section 10.7).

## 10. Wave 3: agent editing

Built on Foundry Phase 10 slice 3 (Foundry
[LLD-agent-configurator-and-console 10.1](../../unfurl-foundry/docs/LLD-agent-configurator-and-console.md)). The
Configurator edits an agent as a draft of Foundry's create request and saves it as a new version. Every rule is
Foundry's: the webapp sends the draft to the dry-run validate route and shows what comes back. It holds no validation
rules of its own.

### 10.1 What wave 3 serves

| Route (under the webapp's base path) | Screen | Foundry routes (permission) |
|---|---|---|
| `/configurator/agents/new` | a new agent's draft | `POST /management/agents/validate`, `POST /management/agents` (`foundry.agent.create`); `GET /management/providers` (`foundry.provider.read`), `GET /management/tools` (`foundry.tool.read`), `GET /management/agents` |
| `/configurator/agents/:ref/edit` | a draft derived from an existing agent version | as above, plus `GET /management/agents/{ref}/definition` (`foundry.agent.create`) |
| Run, from either | saves the draft, starts it and opens its run | `POST /management/agents`, then `POST /management/agents/start` (`foundry.agent.start`) |

- **Where editing is offered.** Authoring is served exactly when the profile's `routes` include
  `POST /management/agents` (the composition binds an `agent-definition-store`). The agent screen and the
  Configurator's home then offer "Edit as a new version" (a created agent), "Save as new" (a deployment agent) and
  "New agent". Without the route, each shows the reason instead: "This Foundry's composition has no agent definition
  store, so agents are read-only here." If the profile cannot be read, that failure is shown, and the editor's own
  routes decide.
- **Deployment agents are never edited in place.** "Save as new" opens a draft from the deployment agent's source;
  Foundry refuses its identity (`AGENT_DEPLOYED` at `/definition/version`) until the author gives it a new id or
  version, and the draft shows that issue on the version field.
- **Input policies are shown, not chosen.** Foundry has no input-policy listing until slice 7
  (`GET /management/input-policies`). The input-policy panel lists the draft's `inputPolicyRefs` (so a source that has
  them is kept), and says why no policy can be added: "This Foundry does not list input policies." Adding them comes
  with wave 7.

### 10.2 `foundry-client` additions

- **Calls:**
  - `agentSource(ref)`;
  - `validateAgent(request)`;
  - `createAgent(request)`;
  - `startAgent(agentRef, input)`;
  - `providers()`;
  - `tools()`.

  `request` is the create request, `{definition, prompts, tools}`. `FOUNDRY_OPERATIONS` gains each one with its
  method, path and permission, checked against the recorded `/openapi.json` like the rest.
- **Types** mirror Foundry's records:
  - `FoundryAgentRequest`: `definition` (the agent definition as JSON, kept as the author's map so fields the editor
    has no panel for survive), `prompts` (template id to Markdown) and `tools` (`FoundryToolSpec {name, endpoint,
    method, timeoutSeconds, protectedService}`).
  - `FoundryDraftIssue {code, path, message}`, where `path` is an RFC 6901 JSON Pointer into the request.
  - `FoundryAgentValidation {valid, issues, view}`, where `view` is the agent view (`source: "draft"`) exactly when
    `valid`.
  - `FoundryAgentSource {agentRef, source, digest, definition, prompts, tools}`.
  - `FoundryCreatedAgent {agentRef, tenantId, digest, source, created}`.
  - `FoundryProviderStatus {name, binding, ...}` and `FoundryToolRegistryStatus {toolCount, bindings: [{name,
    binding, bindingType, reference}]}`.
- **Refusals carry their issues.** `FoundryApiError.issues` is the envelope's `issues` array (empty when absent). A
  `400`, or a `409` such as `AGENT_VERSION_EXISTS`, names every problem with its path.
- `servesAgentAuthoring(profile)` is true when the profile's `routes` include `POST /management/agents`.

### 10.3 The draft and its store

- **The draft** (`AgentDraft`) is the create request being edited, with where it came from: `{sourceRef, request}`.
  `sourceRef` is the version it was derived from (null for a new agent). Edits replace values at JSON
  Pointers of the request (`setAt`, `removeAt`), immutably. Keys the editor does not know, such as a deployment
  agent's `metadata.contextPolicy`, pass through unchanged.
- **The draft store** (Repository, Port over the host's `Storage`) keeps one draft per tenant and source in
  `sessionStorage`, under `unfurl.foundry.draft:<tenant>:<sourceRef or "new">`. A draft survives a reload and
  navigation within the tab, and is removed once it is saved (only if the kept draft is the one saved: 10.6). The lifecycle passes `window.sessionStorage`; tests
  pass an in-memory `Storage`. Opening an editor with a kept draft restores it and says so, with "Discard the draft",
  which reloads it from its source.
- **A new agent** starts with one phase `main` using the first listed model as `defaultModelRef`, a prompt `main` the
  draft brings (empty), and no tools. It has no context policy: the author chooses its token allocation, and until
  then Foundry's `CONTEXT_POLICY_INVALID` stands on that field. The editor fills in no setting on the author's behalf.

### 10.4 The editor

- **Identity.** `id` and `version`. When the draft came from an existing version, the version field starts empty, so
  saving always makes a new version.
- **Phases.** The phase list adds, renames and removes phases. A rename updates every reference to the phase (other
  phases' `dependencies`, and `edges` `from` and `to`). Each phase edits its dependencies, chosen from the other
  phases, and the conditional edges leaving it (`to`, and `when.expression`, or none). The phase graph is drawn from
  the last view the validate route returned.
- **Stage panels** (HLD 5.1). The selected phase's loop is drawn from that view, and one panel per stage edits
  exactly the fields that table names:

  | Stage | Fields |
  |---|---|
  | Input policy | `inputPolicyRefs` (agent level; shown, see 10.1) |
  | Build context | `promptTemplateRef`, the prompt's text when the draft brings it, `ragQueryRef`, `skillRefs`, `input` (JSON); and, for the whole agent, `metadata.contextPolicy` (`tokenAllocation`, `retainToolResults`, `retainProvenance`), which a start requires |
  | Reason / plan | `modelRef` from `GET /management/providers`, or the agent's `defaultModelRef` |
  | Tool policy / approval | `allowedToolRefs`, chosen from the deployment's tools (`GET /management/tools`), the tools the draft brings, and agents as tools (`agent:<id>@<version>` from `GET /management/agents`); with an agent tool, `delegationPolicy.maxDepth` |
  | Tool execution | the tools the draft brings: `name`, `endpoint`, `method`, `timeoutSeconds`, `protectedService` |
  | Sanitise observation | none: the deployment's interceptors, shown with the view's summary |
  | Output validation | `outputSchemaRef`, `semanticValidatorRef` |
  | Budget / stop | none here: its limit is on the `budget-stop` edge |
  | Release | `outputMapping` (JSON) |
  | Safe failure and audit | none: always present |

- **Back-edge limits** are edited on the edge itself (HLD 5.2), beside the loop picture. Shape version 1 has four
  back edges, and each is listed with its limit:
  - `tool-round`: the phase's `maxToolIterations`;
  - `correction`: the phase's `correctionPolicy` (`maxAttempts`, `maxDurationMillis`, `exhaustionAction` `FAIL` or
    `ESCALATE`, with no preselected value);
  - `turn`: `metadata.mode_policies.harness.max_turns_default` (or the `modePolicies` / `maxTurnsDefault` spelling
    when the draft already uses it, as Foundry reads both);
  - `budget-stop`: the agent's `budgetPolicy` (`defaultBudgetUsd`, `maxBudgetUsd`, `maxPromptTokens`,
    `maxCompletionTokens`, `maxTotalTokens`).

  Foundry's view draws an edge only while its limit lets the loop take it (a phase with tools, corrections above
  zero, more than one turn, a ceiling or tenant budgets). An edge the view does not draw is listed as "not taken"
  with its limit still editable; once set, the next validate answer draws it.
- **The definition as JSON.** A panel shows the whole draft definition as JSON and accepts an edited copy. It covers
  settings without a panel (for example `metadata`). JSON that does not parse is refused in place, and the draft is
  unchanged.
- **Unavailable stages** keep the view's reason as visible text (section 4).

### 10.5 Validation as you edit

- **Debounced.** Each change to the draft is sent to `POST /management/agents/validate` 400 ms after the last edit.
  An answer for an older draft is dropped. While a request is outstanding the status says "Checking…".
- **Issues land on their element** (Notification, from the server). Every field the editor renders is identified by
  the JSON Pointer it edits, and `issueTarget(path, targets)` picks the field whose pointer is the longest prefix of
  the issue's path. For example `/definition/phases/0/dependencies/1` lands on phase 0's dependencies field, and
  `/tools/2/endpoint` on that tool's endpoint. An issue no field claims lands on the draft as a whole. Every issue is
  also listed in one panel, so none is ever only on a field the author cannot see. A phase or stage holding an issue
  is marked in its list.
- **The picture follows the answer.** A valid answer's view redraws the phase graph and the loop. An invalid draft
  keeps the last valid view, marked "as last validated".
- **Validation unavailable.** If the validate route cannot be reached or refuses (for example a `403` naming
  `foundry.agent.create`), the reason is shown and saving is disabled. Nothing is decided locally.

### 10.6 Save and run

- **Save** posts the draft to `POST /management/agents`. A `201` or `200` removes the draft from the store and opens
  the saved version. A `400` places its issues as validation does.
- **A save never loses a newer edit:**
  - While a save or run is in flight, the draft is frozen. Its fields, the run input and Discard are disabled, and
    the editor refuses any change, so what is saved is what is on the screen.
  - On success, the store removes the kept draft only if it is the draft that was saved (`DraftStore.settle`). A
    newer draft, kept by another editor of the same source while the save was in flight (the author navigated away
    and came back), stays.
  - An editor that has been left does not navigate when its save answers. A `409` (`AGENT_VERSION_EXISTS`,
  `AGENT_VERSION_DELETED` or `AGENT_DEPLOYED`) keeps the draft, places the issue on the version field, and asks for a
  new version string. Nothing is overwritten.
- **Run** saves the draft as Save does, then starts the saved version with `POST /management/agents/start`, giving
  the run input the author entered as JSON, and opens the run in the Console. A start refusal is shown with its
  permission, and the saved version stays saved.
- **Saving needs a valid draft:** the last validate answer for the current draft was `valid`.

### 10.7 Tests (wave 3)

- **Client:**
  - each new call's method, path, body and decoded answer, against fixtures recorded from Foundry built from slice 3;
  - `FoundryApiError.issues` from a refused create;
  - the new `FOUNDRY_OPERATIONS` entries found in the recorded `/openapi.json`.
- **Draft model:** `setAt` and `removeAt` keep unknown keys; a phase rename updates dependencies and edges;
  `issueTarget` picks the longest prefix and falls back to the draft.
- **Draft store:** keyed by tenant and source, restored after a remount, removed after a save; `settle` keeps a
  kept draft that differs from the saved one.
- **Save in flight:** with a delayed create answer, the fields are disabled and a change is refused until it answers;
  a draft kept by a second editor of the same source during the first editor's save survives that save.
- **Editor**, replaying the recordings in both identity paths:
  - the validate answer's issues land on the named fields and are all listed;
  - a valid answer redraws the picture;
  - a save conflict keeps the draft and asks for a new version;
  - the read-only reasons for a deployment agent ("Save as new") and for a profile without the store;
  - Run saves, starts and opens the run.
- **Real Foundry:** fixtures recorded from Foundry built from slice 3 with an `AGENT_DEFINITION_STORE` bound, in both
  identity paths, and a profile without the store for the read-only reason; the only edit to a recording replaces the
  local deployment root in registry locations with `<deployment-root>`. `scripts/verify-foundry-webapp.mjs` edits,
  validates, saves and runs an agent in Chromium against those servers, on both identity paths, hosted and standalone.
  The secured and open Foundries must bind an `AGENT_DEFINITION_STORE`, and the token needs `foundry.agent.create`.
  On each mount the gate:
  - opens New agent and waits for Foundry's issues on the id, the prompt and the context policy, with Save disabled;
  - fills those fields until Foundry accepts the draft and the picture is drawn, then saves, holding the create
    request until it has seen the fields and the run input disabled;
  - edits the saved agent as a new version, reloads, and finds the draft restored;
  - saves a different 1.1.0 directly through Foundry first (another prompt: Foundry answers an identical save as already
    made), so the editor's save meets a real `409`, and checks that the
    draft is kept (also across another reload);
  - saves under another version and runs it, and waits for the run to complete in the Console.
  A third Foundry, without the store (`UNFURL_FOUNDRY_READONLY_URL`, open), shows the read-only reason on the
  Configurator, on an agent and on `/configurator/agents/new`, with no editor.

## 11. Wave 4: composition editing

Built on Foundry Phase 10 slice 4 (Foundry
[LLD-agent-configurator-and-console 4 and 10.2](../../unfurl-foundry/docs/LLD-agent-configurator-and-console.md)). The
Configurator lists the tenant's compositions, edits one as a draft of Foundry's create request `{definition}`, saves it
as a new version and runs it; the Console shows what the router decided. As in wave 3, every rule is Foundry's: the
draft goes to the dry-run validate route and the webapp shows the answer.

### 11.1 What wave 4 serves

| Route (under the webapp's base path) | Screen | Foundry routes (permission) |
|---|---|---|
| `/configurator` | the compositions section lists the tenant's compositions with their source and pattern | `GET /management/compositions` (`foundry.composition.discover`) |
| `/configurator/compositions/new?pattern=` | a new composition's draft, `GRAPH`, `SINGLE` or `ROUTER` | `POST /management/compositions/validate`, `POST /management/compositions` (`foundry.composition.create`); `GET /management/agents` for the task agents |
| `/configurator/compositions/:ref/edit` | a draft derived from an existing composition version | as above, plus `GET /management/compositions/{ref}/definition` (`foundry.composition.create`) |
| Run, from either | saves the draft, starts it and opens its run | `POST /management/compositions`, then `POST /compositions/start` (`foundry.composition.start`) |
| `/console/runs/compositions/:runId` | adds the router's outcome to the run | unchanged (the history route), with the composition's view |

- **Where editing is offered.** Composition authoring is served exactly when the profile's `routes` include
  `POST /management/compositions` (the composition binds a `composition-definition-store`). The composition screen and
  the Configurator's home then offer "Edit as a new version" (a created composition), "Save as new" (a deployment
  composition) and "New composition" with its pattern. Without the route, each shows the reason instead: "This
  Foundry's composition has no composition definition store, so compositions are read-only here." Discovery, the
  canvas and runs stay served. If the profile cannot be read, that failure is shown and the editor's own routes decide.
- **Where the list comes from.** The compositions section lists exactly when the profile's `routes` include
  `GET /management/compositions` (`servesCompositionListing`, Foundry from slice 4). A Foundry that serves composition
  views without it (before slice 4), or whose profile cannot be read, keeps wave 1's form that opens a composition by
  its exact `id@version`.
- **Patterns offered.** `GRAPH`, `SINGLE` and `ROUTER`, the patterns Foundry runs from slice 4 (wave 5 adds `SUPERVISOR` for a
  Foundry from slice 5, 12.1). `SUPERVISOR` and
  `HANDOFF` are not offered: Foundry refuses them with `PATTERN_NOT_AVAILABLE` until its slices 5 and 6. The new
  screen without a pattern, or with one not offered, says so ("This Foundry cannot run the X pattern yet: Foundry
  refuses it with PATTERN_NOT_AVAILABLE, so it is not edited here.") and links the offered patterns; a composition
  of another pattern shows the same sentence instead of an edit action. The pattern of a
  draft is fixed when it is created; a different pattern is a new composition.
- **Deployment compositions are never edited in place.** "Save as new" opens a draft from the deployment's source;
  Foundry refuses its identity (`COMPOSITION_DEPLOYED` at `/definition/version`) until the author gives a new id or
  version, and the draft shows that issue on the version field.
- **Deletion is not offered,** as for agents in wave 3. `DELETE /management/compositions/{ref}` stays Foundry's API.

### 11.2 `foundry-client` additions

- **Calls:**
  - `listCompositions()`;
  - `compositionSource(ref)`;
  - `validateComposition(request)`;
  - `createComposition(request)`;
  - `startComposition(compositionRef, input)`.

  `request` is the create request, `{definition}`. `FOUNDRY_OPERATIONS` gains each one with its method, path and
  permission, checked against the recorded `/openapi.json` like the rest.
- **The start's caller, both identity paths.** `POST /compositions/start` is a runtime route, not a management route:
  without identity Foundry reads the trusted caller from the body's `context`, not from the headers, and refuses a
  start without one. So without identity the client sends `context: {tenantId, userId}` from the session (the same
  caller its headers name); with identity it sends no context, because Foundry derives it from the token and refuses a
  supplied one.
- **Types** mirror Foundry's records:
  - `FoundryCompositionRequest {definition}`, the definition kept as the author's map;
  - `FoundryCompositionSummary {ref, digest, source, pattern}`;
  - `FoundryCompositionValidation {valid, issues, view}`, `view` the composition view (`source: "draft"`) exactly
    when `valid`;
  - `FoundryCompositionSource {compositionRef, source, digest, definition}`;
  - `FoundryCreatedComposition {compositionRef, tenantId, digest, source, pattern, created}`;
  - `FoundryCompositionRunStart`, the fields of the started run's checkpoint the webapp reads (`runId`, `status`,
    `errorCode`, `errorMessage`). The checkpoint also carries the run's input and output; the webapp opens the run from
    the history route, which never does.
- `servesCompositionAuthoring(profile)` is true when the profile's `routes` include `POST /management/compositions`.
- `servesCompositionListing(profile)` is true when the profile's `routes` include `GET /management/compositions`.
- A refused create's issues are on `FoundryApiError.issues`, as for agents. Foundry's envelope code is the first
  finding's: `INVALID_REQUEST` for reading and rule issues (each issue keeps its own code),
  `409 COMPOSITION_DEPLOYED`, `409 COMPOSITION_VERSION_EXISTS`, `409 COMPOSITION_VERSION_DELETED` and
  `400 COMPOSITION_AGENT_UNRESOLVED`.

### 11.3 The draft and its store

- **The draft** is the create request with where it came from: `{sourceRef, request}`, edited with wave 3's pointer
  functions (`setAt`, `removeAt`), so keys the editor does not know pass through unchanged.
- **One draft store for both kinds** (Repository, generic over the request): `createDraftRepository(storage,
  tenantId, kind)` keeps one draft per slot. The kind (`AGENT_DRAFTS`, `COMPOSITION_DRAFTS`; Strategy) names the key
  prefix, the slot a draft occupies and the reader of a stored request. Agent drafts keep their key,
  `unfurl.foundry.draft:<tenant>:<sourceRef or "new">`, and `createDraftStore` stays wave 3's agent form of the
  repository (Adapter). Composition drafts are `unfurl.foundry.composition-draft:<tenant>:<sourceRef or
  "new:<pattern>">`, so a new router and a new graph are separate drafts and no composition draft can be read as an
  agent draft. `settle` keeps a newer draft exactly as in 10.6.
- **A new composition** has the version `1.0.0`, `maxParallelism: 1`, `aggregationPolicy: DECLARATION_ORDER`, an
  object `inputSchema` and an empty `outputSchema` (no output gate), and by pattern:
  - `SINGLE`: one task `main`;
  - `GRAPH`: one task `main` and no edges;
  - `ROUTER`: a classifier `classify` and one branch `branch-1`, joined by an edge without a condition, and
    `routing: {}`: neither `maxBranches` nor `onNoRoute` is chosen for the author, so Foundry's `ROUTING_INVALID`
    stands on those fields until the author chooses (`onNoRoute` has no preselected value).
  - Each task runs the first agent `GET /management/agents` lists, with the objective `Handle the request.` and the
    projection `{userMessage: "input.userMessage"}`; the author changes all three. Without a listed agent the
    `agentRef` is empty and Foundry's issue stands on it.
- **Renaming a task** updates every reference to it: edges' `from` and `to`, `routing.onNoRoute`, and the
  `tasks.<id>.output` references in projections and conditions (the reference grammar of Foundry LLD 4.3, matched as
  whole references). **Removing a task** removes its edges, clears an `onNoRoute` that named it, and leaves references
  to it in place, so Foundry names each one.

### 11.4 The editor

- **Identity.** `id` and `version`; the version starts empty when the draft came from an existing version, so saving
  always makes a new version. The pattern is shown, not edited.
- **Tasks.** The task list adds, renames and removes tasks. The selected task edits `target.agentRef` (from
  `GET /management/agents`, the deployment's and the tenant's created agents), `objectiveTemplate`,
  `contextProjection` (JSON), `toolScope` and `permissionScope` (comma-separated), `aggregationKey`, and
  `failurePolicy` (`FAIL_FAST`, `CONTINUE_WITH_PARTIAL`, `RETRY_TRANSIENT`, `ESCALATE`, or unset for Foundry's
  `FAIL_FAST`). `budgetEnvelope`, `retryPolicy`, `sourceRefs`, `expectedOutputSchemaRef` and `metadata` are edited in
  the definition's JSON. A `SINGLE` draft has exactly its one task and offers no add.
- **The `ROUTER` editor** (LLD 5, "Pattern editors"):
  - the classifier is the task without an incoming edge, chosen from the tasks; changing it re-points every branch
    edge to start at it;
  - each other task is a branch, with its condition (`when.expression`) edited on its edge. The field shows the
    vocabulary Foundry evaluates (Foundry LLD 4.3): a reference such as `tasks.classify.output.topic` compared with
    `==` or `!=` to a quoted string, a number, `true`, `false`, `null` or another reference;
  - `maxBranches`, a number;
  - `onNoRoute`, chosen explicitly from "(choose)", `FAIL` and each branch. Choosing a branch makes it the fallback:
    its edge loses its condition, and its field says it runs only when no branch matched. Choosing `FAIL` or another
    branch gives the former fallback's edge back an empty condition for the author to write.
- **The `GRAPH` editor:** edges with `from`, `to` and an optional condition, added and removed.
- **Schemas and the whole definition.** `inputSchema` and `outputSchema` are JSON fields; `outputSchema` says that the
  output gate validates the combined output, where an agent's output is at `<task>.terminal.output` (Foundry
  DEPLOYMENT-REFERENCE). The whole definition is a JSON field, for settings without a panel.
- **The canvas** is drawn from the last view the validate route returned, marked "as last validated" when the current
  draft is not accepted, with `patternLayout`.
- **Validation as you edit, save and run** work exactly as 10.5 and 10.6 for agents, with the composition routes:
  debounced validation whose answers land on the fields their pointers name (`issueTarget`), every issue listed, the
  draft frozen while a save or run is in flight, `settle` after a save, a `409` keeping the draft with the issue on
  the version field, Run saving then starting with `POST /compositions/start` and opening the run, a start refusal
  shown with its permission while the saved version stays saved, and saving only a draft the last answer accepted.

### 11.5 `graph-layout`: the `ROUTER` layout

`patternLayout("ROUTER", graph)` checks the shape and lays it out:
- the classifier is the one node without an incoming edge; every other node has exactly one incoming edge, from the
  classifier; anything else answers `{kind: "INVALID_GRAPH", reason}`, never a guessed drawing;
- the classifier is on the first row and the branches on the second, in definition order, each leading into the output
  gate and the response node as in `GRAPH`.

The fallback is drawn from data the caller passes: `compositionFlow` labels the fallback's edge "no branch matched
(onNoRoute)" and adds "fallback" to its task's detail, from the view's `routing.onNoRoute`. A conditional edge is
labelled with its condition.

### 11.6 Router outcomes in runs

A composition run of a `ROUTER` view shows a **Routing** panel beside its canvas, derived from the run's task statuses
and the view (`routerOutcome(view, run)`, a pure function):
- the classifier and its status; until it completes, "The classifier has not finished: no branch is chosen yet";
- each branch with its condition (or "fallback"), and whether it was **chosen** (it ran: `RUNNING`, `WAITING`,
  `COMPLETED` or `FAILED`), **not chosen** (`SKIPPED`), or still pending;
- each branch's outcome comes from its status alone: `CANCELLED` is shown as cancelled, not as chosen, and a branch
  the run does not list is pending;
- the decision as a sentence: Foundry's routing refusal first (below), then "The classifier failed: no branch was
  chosen" (or "was cancelled"), the not-yet-finished sentence above, "No branch matched; the fallback X ran" when only
  the fallback ran, otherwise the chosen branches ("Chosen: X, Y"), or "The classifier finished; no branch has started
  yet";
- Foundry's routing refusals, by the run's error code, with Foundry's message under them: `NO_ROUTE_MATCHED` ("No
  branch matched, and onNoRoute is FAIL: the run failed") and `ROUTE_LIMIT_EXCEEDED` ("More branches matched than
  maxBranches allows: the run failed").

The canvas overlay draws each branch's status, so a skipped branch is greyed with the word "skipped". Nothing in the
panel is guessed: a status the history does not answer is shown as pending.

### 11.7 Tests (wave 4)

- **Client:** each new call's method, path, body and decoded answer against fixtures recorded from Foundry built from
  slice 4; the start's body `context` only without identity; a refused create's issues; the new `FOUNDRY_OPERATIONS`
  entries found in the recorded `/openapi.json`; `servesCompositionAuthoring`.
- **Layouts:** a `ROUTER` picture's rows and gate; `INVALID_GRAPH` for two roots, a branch with two incoming edges and an
  edge between branches.
- **Draft model:** new drafts by pattern (no `onNoRoute` or `maxBranches` chosen); a task rename updates edges,
  `onNoRoute`, projections and conditions; choosing a fallback removes its condition and choosing `FAIL` gives it back;
  changing the classifier re-points the branch edges; removing a task removes its edges and clears `onNoRoute`.
- **Draft store:** agent and composition drafts of the same source never meet; a new router and a new graph are separate.
- **Editor**, replaying the recordings in both identity paths: the validate answer's issues land on the routing fields
  (`onNoRoute`, `maxBranches`), a branch's condition and a task's agent; `onNoRoute` shows "(choose)" until chosen; a
  save conflict keeps the draft and asks for a new version; the read-only reasons for a deployment composition and a
  profile without the store; Run saves, starts with the right caller and opens the run.
- **Console:** the routing panel for a recorded router run (the chosen branch completed, the other skipped), and for a
  run that ended `NO_ROUTE_MATCHED`; a non-router run shows no panel.
- **Real Foundry:** fixtures recorded from Foundry built from slice 4 with `AGENT_DEFINITION_STORE` and
  `COMPOSITION_DEFINITION_STORE` bound, in both identity paths, and a profile without the composition store for the
  read-only reason. `scripts/verify-foundry-webapp.mjs` then, on both identity paths, hosted and standalone: opens New
  composition with the `ROUTER` pattern, waits for Foundry's issues on `onNoRoute` and `maxBranches` with Save
  disabled, chooses them and writes the branch condition until Foundry accepts the draft and the canvas is drawn, saves
  and runs it, and waits for the Console to show the router's outcome (the matching branch chosen, the other not
  chosen) once the run completes. The router's branches run the gate's agent (`UNFURL_FOUNDRY_AGENT`) and branch on
  whether its output has an `assistantMessage` (`!= null` and `== null`), so the gate needs no particular answer. The
  gate's read-only Foundry (`UNFURL_FOUNDRY_READONLY_URL`) binds neither definition store, so the same Foundry shows
  wave 3's agent reason and the composition reason, on the Configurator and on `/configurator/compositions/new`. The
  secured and open Foundries must bind both stores, and the token needs `foundry.composition.create`,
  `foundry.composition.start` and `foundry.composition.read`. The Configurator opens the gate's composition from its
  list.
- **Fixtures:** `packages/foundry-client/fixtures/foundry-slice4-recorded.json`, recorded from three real Foundry
  servers built from slice 4 (secured and open with both stores; open without the composition store), with the
  request bodies sent and the deployment root redacted. The router runs recorded are the matching branch chosen
  (`history.routed`), `NO_ROUTE_MATCHED` (`history.unroutable`) and the fallback (`history.fallback`); the Console
  pages history at 200, as the recordings do.

## 12. Wave 5: supervisor

Built on Foundry Phase 10 slice 5 (Foundry
[LLD-agent-configurator-and-console 4.2, 6 and 7](../../unfurl-foundry/docs/LLD-agent-configurator-and-console.md)). The
Configurator draws and edits `SUPERVISOR` compositions, whose workers are the supervisor agent's agent tools. The
Console follows a run down: from a composition task to the agent run it started, and from a supervisor's run to each
worker's run. It also shows a supervisor that waits on its worker. Everything comes from checkpoint histories
(`source: CHECKPOINT`) and the run view.

**Wave 2 owns two pieces (decided 2026-12-10),** because wave 2 reads event histories and resolves waits:
- the same drill-down from event histories (`DELEGATION_CHANGED`, and `TASK_CHANGED` with its `childRunId`), 13.5;
- the `continue-worker` decision in the waits screen, 13.4.

### 12.1 What wave 5 serves

| Route (under the webapp's base path) | Screen | Foundry routes (permission) |
|---|---|---|
| `/configurator/compositions/new?pattern=SUPERVISOR` | a new `SUPERVISOR` draft | as 11.1 |
| `/configurator/compositions/:ref` | a `SUPERVISOR` canvas with its workers | unchanged |
| `/console/runs/compositions/:runId` | each task links to the agent run it started | unchanged: the history's tasks carry `childRunId` |
| `/console/runs/agents/:runId` | the **Workers** panel and the worker wait | unchanged: the history's `CALL` entries carry `delegation`, and the run view's `toolWait` carries `waitKind` and `childRunId` |

- **Where `SUPERVISOR` is offered.** It is offered beside wave 4's patterns when both of these hold:
  - composition authoring is served (11.1);
  - the profile's `routes` include `POST /management/agents/continue-worker` (`servesSupervisors`). Foundry serves
    that route from slice 5, the slice that runs supervisors.

  Otherwise `SUPERVISOR` keeps wave 4's sentence: "This Foundry cannot run the SUPERVISOR pattern yet: Foundry refuses
  it with PATTERN_NOT_AVAILABLE, so it is not edited here." A Foundry before slice 5 refuses the pattern exactly so.
  When the profile cannot be read, that failure is shown and `SUPERVISOR` is not offered.
- **Drawing does not depend on that check.** A view whose `pattern` is `SUPERVISOR` is drawn whatever the profile
  says, since only a Foundry that runs supervisors answers one.
- **Drill-down from checkpoint histories.**
  - A composition task's agent run is its `childRunId` in the history's run summary (Foundry 6.3).
  - A worker's run is the `delegation.childRunId` of its supervisor's agent-tool `CALL`.
  - A task never dispatched, and an agent-tool call whose worker never started, carry neither, and nothing links.
  - An event-sourced history has no timeline. Its run summary's tasks carry `childRunId` all the same, and its workers
    are its `DELEGATION_CHANGED` events (wave 2, 13.5).
- **The worker wait.** A phase whose `toolWait.waitKind` is `WORKER` waits on the worker run `toolWait.childRunId`.
  The run shows the wait and links that run. It says how the wait ends: "Foundry continues the supervisor with
  continue-worker once that run finishes. Its decisions are on the waits screen." It links the waits screen and offers
  no decision itself: the waits screen offers Foundry's (wave 2, 13.4).

### 12.2 `foundry-client` additions

- **Types:**
  - `FoundryToolWait` gains `waitKind` and `childRunId`. `waitKind` is `APPROVAL` or `WORKER`; it is absent before
    slice 5, which means an approval. `childRunId` is `null` for an approval. `approvalId` is `null` for a worker wait.
  - `FoundryCallEntry` gains `delegation?: {workerRef, childRunId, activationId}`. It is present on an agent tool's
    `TOOL` call whose worker started.
  - `FoundryTaskRun` gains `childRunId?` and `activationId?`: the task's latest activation and the agent run it
    started. A task never dispatched has neither.
- **`servesSupervisors(profile)`** is true when the profile's `routes` include
  `POST /management/agents/continue-worker`.
- **No new call.** A worker's run and a task's run are agent runs, read with `agentRun` and `agentHistory`.
  `continue-worker` is wave 2's (`continueWorker` and `continueHarnessWorker`, 13.2).

### 12.3 The draft

- **A new `SUPERVISOR` composition** is 11.3's common fields with one task, `supervise`, and no edges, as `SINGLE`.
  - Its agent is the first agent `GET /management/agents` lists that declares an agent tool (a `toolRefs` entry
    starting `agent:`). If none does, it is the first listed agent, and Foundry's `SUPERVISOR_WITHOUT_WORKERS` stands
    on the task's agent until the author picks a supervisor. With no agent listed, it is empty, as in 11.3.
  - Its task's `toolScope` and `permissionScope` each list that agent's agent tools (`agent:<worker>`). A composition task
    narrows its agent to its scopes, so Foundry refuses a supervisor task whose scopes leave out a worker with
    `SUPERVISOR_WORKER_OUT_OF_SCOPE` on that scope (Foundry configurator LLD 4.2, "The supervisor's scopes"). With no
    agent listed, both are empty.
  - A supervisor has exactly its one task. Adding a task is refused with "A SUPERVISOR composition has exactly its one
    task; its workers are its agent's agent tools." Renaming the task works as in 11.3.
- **Choosing the supervisor's agent** refills both scopes: the agent tools of the agent chosen before are removed, the
  new agent's are added, and anything else the author listed stays. When the agents could not be listed the agent is a
  text field (11.4) and the scopes are left as they are; Foundry's issue then stands on any scope that misses a worker.

### 12.4 The editor

- **The task's agent** is chosen as in 11.4. Each agent that declares agent tools is listed with them, for example
  `desk-lead@1.0.0 (workers: writer@1.0.0)`, so the author can see which agents can supervise.
- **The Supervisor panel** (LLD 5, "Pattern editors"):
  - It lists the workers from Foundry's last accepted view (`workers`), each linked to its agent. Nothing is derived
    in the browser.
  - It says where workers are changed: "Workers are the supervisor agent's agent tools: change them on that agent."
    It links the agent's screen, which offers "Edit as a new version" or "Save as new" (wave 3). The agent editor
    already offers agent tools and `delegationPolicy.maxDepth` (10.4).
  - While the view lists no workers, the panel says so. Foundry's `SUPERVISOR_WITHOUT_WORKERS` lands on the task's
    agent field.
- **The scopes** stay editable as in 11.4. Foundry's `SUPERVISOR_WORKER_OUT_OF_SCOPE` lands on the scope field that
  misses a worker, naming the missing agent tools.
- **The canvas, validation, save and run** are exactly 11.4's.

### 12.5 `graph-layout`: the `SUPERVISOR` layout

- **New kinds:** node kind `WORKER` and edge kind `DELEGATION`.
- **The shape check (`supervisorShapeProblem`).** `patternLayout("SUPERVISOR", graph)` accepts this shape:
  - exactly one `TASK` node (the supervisor) and any number of `WORKER` nodes;
  - edges that are all `DELEGATION` edges from the supervisor to a worker, one into each worker.

  Anything else answers `{kind: "INVALID_GRAPH", reason}`, never a guessed drawing. A supervisor without workers is
  drawn: the picture is what the view lists, and the panel says why it is empty.
- **Positions:**
  - the supervisor is on the first row, in the first column;
  - the workers are on the second row, from the second column, in view order;
  - the output gate follows in the first column, on the row after the workers (the second row when there are none),
    and the response node is below it.

  The supervisor leads into the gate. A worker's result returns through its delegation, so no edge leaves a worker.
  The gate and response ids are fresh as in 9.3.
- **`compositionFlow`** adds, for a `SUPERVISOR` view, one `WORKER` node per `workers` entry:
  - its label is the worker's agent and its detail is "worker of <task>";
  - its id is fresh against the task ids (preferred `worker:<agentRef>`);
  - a `DELEGATION` edge labelled "agent tool" leads into it from its supervisor task.

  Workers get no run overlay. Their runs are the supervisor run's children, opened from its Workers panel.

### 12.6 Drill-down in runs

- **Composition runs.**
  - The task table gains an **Agent run** column. A task with a `childRunId` links to that agent run
    (`/console/runs/agents/:childRunId`); the others say "not started".
  - A `SUPERVISOR` canvas lists its workers under the tasks. Their runs are found from the supervisor task's run.
- **Agent runs.**
  - **Workers panel.** It is shown when the history has `CALL` entries with `delegation`, one row per delegation in
    timeline order: the worker agent (linked), the worker run (linked), the call's status and failure code, and when.
    From an event history the rows are its `DELEGATION_CHANGED` events instead (wave 2, 13.5).
  - **The timeline.** An agent-tool call's row names its worker and links the worker run.
  - **The worker wait.** A phase waiting on its worker gets the overlay note "waits for worker run <id>" (an approval
    keeps "waits for approval <id> of <tool>").
  - **The Worker wait panel.** It names the phase, the worker (from the agent tool's name) and the linked worker run,
    with 12.1's sentence on how the wait ends.

### 12.7 Tests (wave 5)

- **Client:** the new fields decoded from the slice-5 recordings (a task's `childRunId`, a `CALL`'s `delegation`, a
  `WORKER` tool wait); `servesSupervisors` on slice-5 and slice-4 profiles; `FOUNDRY_OPERATIONS` still matches the
  slice-5 `/openapi.json`.
- **Layouts:**
  - the `SUPERVISOR` picture's rows: supervisor, workers, gate, response;
  - a supervisor without workers;
  - `INVALID_GRAPH` for two tasks, an edge between tasks, a worker without a delegation, and a delegation from a
    worker.
- **Views:** `compositionFlow`'s workers with fresh ids and delegation edges; the worker-wait overlay note.
- **Draft model:** the new `SUPERVISOR` request, its agent choice and its scopes; choosing another agent refills the
  scopes and keeps the author's other entries; adding a task refused.
- **Editor**, replaying the recordings in both identity paths:
  - `SUPERVISOR` is offered only with `servesSupervisors`;
  - `SUPERVISOR_WITHOUT_WORKERS` lands on the task's agent;
  - choosing the supervisor fills both scopes; `SUPERVISOR_WORKER_OUT_OF_SCOPE` lands on a scope the author emptied;
  - an accepted draft lists its workers and draws them;
  - Run saves, starts and opens the run.
- **Console:**
  - a recorded supervisor composition run links its task to its agent run;
  - that run's Workers panel links the worker's run;
  - a supervisor waiting on its worker shows the Worker wait panel with the worker run and the waits screen linked,
    and no decision.
- **Real Foundry.** `scripts/verify-foundry-webapp.mjs` adds a supervisor check on the secured and open mounts,
  hosted and standalone:
  - It creates a supervisor agent through Foundry's create route. The agent's only tool is
    `agent:<UNFURL_FOUNDRY_AGENT>`, with `delegationPolicy.maxDepth: 1`.
  - It opens New composition with `SUPERVISOR`, chooses that agent, and waits until Foundry accepts the draft and the
    canvas draws the worker. Choosing the agent filled both scopes with its agent tool.
  - It saves and runs the composition. On the run it follows the task's agent run, then the Workers panel's worker
    run, which is a completed run of the gate's agent.

  The Foundries must be built from slice 5, and the token needs `agent:<UNFURL_FOUNDRY_AGENT>` (an agent tool's
  permission, Foundry LLD 6.2). The model provider of those Foundries must call an offered agent tool: the
  recordings' delegating provider stub does.
- **Fixtures.** `packages/foundry-client/fixtures/foundry-slice5-recorded.json` is recorded from two real Foundry
  servers built from slice 5, secured and open with both stores.
  - The provider is a stub that calls the first agent tool it is offered, then answers.
  - One supervisor composition run completes through its worker (`history.supervised`, the supervisor's
    `agentRun.supervisor`, `agentHistory.supervisor` and the worker's `agentRun.worker`).
  - One supervisor waits on a worker whose created tool needs approval (`agentRun.waitingSupervisor`).
  - A supervisor draft whose scopes leave out its worker (`validate.outOfScope`).
  - The request bodies are recorded as sent, and the deployment root is redacted.

## 13. Wave 2: durable views

Built on Foundry Phase 10 slice 2 (Foundry
[LLD-agent-configurator-and-console 8, 9 and 10](../../unfurl-foundry/docs/LLD-agent-configurator-and-console.md)). The
Console lists the tenant's open waits and resolves them, one decision at a time, through the route Foundry names for each.
Run histories read from stored events show the events and their completeness. Nothing about a wait or a gap is decided
in the browser: Foundry answers which decisions a wait takes now, on which route, with which permission, and how
complete a history is. Wave 5 gives this wave two more pieces that need Foundry's slice 5 (LLD 12): drill-down from
event histories (13.5), and the worker continuation in the waits screen (13.4).

### 13.1 What wave 2 serves

| Route (under the webapp's base path) | Screen | Foundry routes (permission) |
|---|---|---|
| `/console/waits` | every open wait of the tenant, filtered by kind, with the decisions it takes now | `GET /management/waits` (`foundry.wait.read`); each item's resolution route (13.4); `GET /management/approvals` (`foundry.approval.read`) for a tool's arguments |
| `/console/runs/agents/:runId` | adds the stored events, their completeness and the active tool step | unchanged: the run route and the history route |
| `/console/runs/compositions/:runId` | adds the stored events and their completeness | unchanged: the history route |

- **Where the waits screen is offered.** Foundry serves `GET /management/waits` with its management API, so every
  Foundry from slice 2 lists it in its profile's `routes` (`servesWaits`). The Configurator's home links "Open waits"
  exactly then. If the profile cannot be read, the link is still shown and the waits route's own answer decides.
- **Both paths of the run-event store** (an optional component, CLAUDE.md rule 6). With `run-event-store` in the
  contract the history routes answer `source: EVENTS` and the Console shows the events and their completeness (13.5).
  Without it they answer `source: CHECKPOINT` and the Console is exactly wave 1's, with its note. The Console never
  chooses: it shows whichever source Foundry answers.

### 13.2 `foundry-client` additions

- **Histories by source.** `FoundryHistory<Run>` becomes the union of the two answers:
  - `FoundryCheckpointHistory<Run>`: wave 1's `{source: "CHECKPOINT", completeness: null, details: [], run, counters,
    timeline, nextCursor}`;
  - `FoundryEventHistory<Run>`: `{source: "EVENTS", completeness, details, run, events, nextCursor}`.
    - `completeness` is `OPEN`, `COMPLETE` or `INCOMPLETE`.
    - `details` are `FoundryCompletenessDetail {epoch, counted, stored, reason}`. `epoch` is `null` for a reason about
      the whole run, `counted` is `null` when unknown, and `reason` is `TRUNCATED`, `APPEND_FAILED`, `RECOVERY`,
      `NOT_COUNTED`, `CHECKPOINT_HISTORY_UNAVAILABLE` or `null`.
    - `run` is the same content-free summary the checkpoint source answers (Foundry LLD 8). It is `null` when Foundry
      could not read the run's checkpoints.
    - `events` are `FoundryStoredEvent {id, epoch, index, type, occurredAt, data}`.
  - `isEventHistory(history)` narrows the union.
- **Stored event vocabulary.** It is Foundry's stream vocabulary (`RuntimeStreamEventType`), so `type` is one of
  `RUN_STARTED`, `PHASE_CHANGED`, `TOOL_CHANGED`, `TASK_CHANGED`, `DELEGATION_CHANGED` (from Foundry's slice 5),
  `RUN_CHANGED`, `WAITING`, `COST_CHANGED` and `TERMINAL`. `data` is Foundry's allow-list:
  - `agentId` (an agent run's `RUN_STARTED`), `phaseId`, `toolName`, `taskId`, `status`, `errorCode` and `transition`;
  - `childRunId` and `activationId`: on every `TASK_CHANGED` of an activation (Foundry LLD 6.3), including
    `COMPOSITION_TASK_STARTED`, which a dispatch emits for each task it starts, and on `DELEGATION_CHANGED`;
  - `workerRef`, `outcome`, `failureCode` and `workerStatus` on `DELEGATION_CHANGED`;
  - `promptTokens` and `completionTokens`.

  The events table shows every field as text, and links the run and agent identifiers (13.5).

  A type this client does not know is kept and shown with its name, never dropped.
- **Waits.**
  - `waits({limit, kind?, cursor?})` reads one page of `GET /management/waits`. `limit` is 1 to 200, and `kind` is a
    list of wait kinds.
  - The page is `FoundryWaitPage {items, nextCursor}`.
  - An item is `FoundryWait {waitId, runKind, runId, waitRef, kind, openedAt, summary, resolution: {route, permission,
    decisions}}`. `summary` is the identifiers Foundry gives (Foundry LLD 9.2), read as a string map.
- **Approvals.** `approvals({status?, limit})` reads `GET /management/approvals`. It answers `FoundryApproval
  {approvalId, callId, toolName, arguments, status, requestedAt, decidedAt}`, oldest first, at most 500. Foundry gives it
  no cursor.
- **Resolution calls,** one per route Foundry names. Each body is exactly the route's request record:

  | Call | Route | Body |
  |---|---|---|
  | `resolveApproval(approvalId, decision)` | `POST /management/approvals/resolve` | `{approvalId, decision}`, `APPROVE` or `DENY` |
  | `continueAgentTool(call)` | `POST /management/agents/continue-tool` | `{runId, phaseId, toolCallId, approvalId}` |
  | `cancelAgent(runId)` | `POST /management/agents/cancel` | `{runId}` |
  | `recoverAgent(runId)` | `POST /management/agents/recover` | `{runId}` |
  | `resumeAgent(runId, signal)` | `POST /management/agents/resume` | `{runId, signal}` |
  | `approveHarness(runId, waitRef)` | `POST /management/harness/approve` | `{runId, waitRef}`; answers `{runId, waitRef, approvalToken}` |
  | `resumeHarness(runId, signal)` | `POST /management/harness/resume` | `{runId, signal}` |
  | `continueHarnessTool(call)` | `POST /management/harness/continue-tool` | `{harnessRunId, runId, phaseId, toolCallId, approvalId}` |
  | `continueWorker(call)` | `POST /management/agents/continue-worker` (slice 5) | `{runId, phaseId, toolCallId}` |
  | `continueHarnessWorker(runId)` | `POST /management/harness/continue-worker` (slice 5) | `{runId}` |
  | `cancelHarness(runId)` | `POST /management/harness/cancel` | `{runId}` |
  | `resolveCompositionWait(runId, waitRef, decision)` | `POST /compositions/resume` | `{runId, waitRef, decision}` |
  | `signalComposition(runId, signal)` | `POST /compositions/resume` | `{runId, signal}`, the untyped form for `SIGNAL` |

  `POST /compositions/resume` is a runtime route, as `start` is. Without identity, the body names the caller in
  `context: {tenantId, userId}`; with identity, no context is sent (11.2).

  Agent and harness answers are the run as Foundry returns it, read only for `runId` and `status`. A composition's
  answer is its checkpoint, read for the same fields as a start (`FoundryCompositionRunStart`).
- **`servesWaits(profile)`** is true when the profile's `routes` include `GET /management/waits`.
- **`servedWaitKinds(profile)`** is the wait kinds the filter offers: `FOUNDRY_WAIT_KINDS`, without `WORKER` unless
  `servesSupervisors(profile)` (12.2).
- `FOUNDRY_OPERATIONS` gains every call above with its permission, each checked against the recorded `/openapi.json`.
- **Permissions underneath a route.** An operation may also list `underneath`: permissions Foundry checks below the
  route's own, which the OpenAPI does not carry. Foundry's management LLD (authorization) names one: every executable
  tool continuation also needs `foundry.agent.resume`, through `AgentContinuationAuthorizer`. So
  `continueHarnessTool` lists `underneath: ["foundry.agent.resume"]`, beside its route permission
  `foundry.harness.resume`. So does `continueHarnessWorker`: a harness's worker continuation runs the agent worker
  continuation, which `AgentContinuationAuthorizer.mayContinueWorker` checks with the same permission (Foundry LLD 6.4).
  (`continueAgentTool`'s and `continueWorker`'s own permission is already `foundry.agent.resume`.)
  - `FoundryApiError` carries them as `underneath`, and a `403` names them after the route's permission: "Not
    permitted: this needs the foundry.harness.resume permission, and foundry.agent.resume, which Foundry also checks".
  - `permissionsUnderneath(route)` gives them for a route path, so a screen can name them before anything is sent.

### 13.3 Reading a history

- `readWholeHistory` reads every page of either source, 200 at a time.
  - For `CHECKPOINT` it joins the timelines.
  - For `EVENTS` it joins the events.
  - The answer carries the last page's `run`, `completeness` and `details`, the newest the Console has.
  - A repeated cursor, or more than 500 pages, is an error, never a silently shortened history (as in wave 1).
  - A page of the other source than the first is an error: the assembly changed while the Console read the history.
- **`410 HISTORY_EXPIRED`.** For an agent the run route still answers. The run screen shows the run and its phases with
  "This run's events were removed by retention (HISTORY_EXPIRED); the run itself is still shown." A composition has no
  other content-free route, so its screen shows that sentence alone.
- **Refresh** is wave 1's. While the run is not terminal, the run and its history are read again with backoff, and an
  `OPEN` history becomes `COMPLETE` or `INCOMPLETE` once the run ends. There is no live stream in this wave: the
  history route, refreshed, is the Console's only reader of events.

### 13.4 The waits screen

- **The list.** Pages of 50 from `GET /management/waits`, with "Load more" while `nextCursor` is set. Every page belongs
  to one filter, tenant and refresh generation. Changing any of them or unmounting invalidates outstanding page reads,
  including pagination successes and failures. Only one next-page request may be in flight for that generation, so
  a late page cannot restore waits removed by a filter or decision, or duplicate a page. Each item shows:
  - its kind;
  - its run: the run id links the agent or composition run in the Console, and a harness run's id is shown as text
    (the Console has no harness screen);
  - when it opened;
  - its summary's identifiers by name (tool, phase, task, approval, child run, worker, worker run, worker status, error
    code);
  - the permission its resolution needs, and any permission Foundry checks underneath that route
    (`permissionsUnderneath`, 13.2);
  - one button per decision Foundry lists, and nothing else.
- **The filter.** One checkbox per wait kind of Foundry LLD 9.2 that this Foundry serves (`servedWaitKinds`): `WORKER`
  only with `servesSupervisors`, since an older Foundry refuses it as an unknown kind (`400`). While the profile cannot
  be read every kind is offered, and Foundry's answer to the filter decides. A change reads the list again with `kind`,
  and nothing is filtered in the browser.
- **Decisions are carried out by route** (Strategy: `WAIT_RESOLUTIONS`, keyed by `resolution.route`). Each strategy
  builds the route's body from the item's `runId`, `waitRef` and `summary`.
  - A route this Console has no strategy for shows "This Console cannot resolve waits at <route> yet." and offers no
    button. Nothing is guessed.
  - Foundry's slice 5 adds the worker-continuation routes, `agents/continue-worker` and `harness/continue-worker`.
- **What each decision does:**
  - `APPROVE` and `DENY` on an agent's or a harness child's tool record the person's decision at
    `approvals/resolve`. They never run the tool. The list is then read again, and the wait comes back with its next
    decision: `CONTINUE`, which runs the approved tool once, or `CANCEL` after a denial.
  - `CONTINUE`, `CANCEL` and `RECOVER` call their route with the run and the summary's identifiers.
  - `RESUME` on an agent wait (`CLARIFICATION`, `ESCALATION`) sends the signal the person writes as a JSON object (empty
    when they write nothing). Foundry decides what the signal means.
  - **Harness waits.** A harness `RESUME` must name the wait it answers. The Console adds `signalId` (a new random id
    per attempt), `waitRef` and `kind` to the person's JSON. A JSON that sets any of those, or `approvalToken`, is
    refused before sending.
  - **A harness's own `APPROVAL`** offers "Approve and resume". It approves at `harness/approve`, and Foundry answers
    a one-time approval token, only in that answer. The Console then resumes at once with `approvalToken` in the
    signal.
    - The token is kept in the page's memory only, never stored. If the resume fails, the item offers "Resume with the
      granted approval" in place of "Approve and resume", whether Foundry lists the wait at `harness/approve` (the list
      was not read again) or at `harness/resume`. It retries the resume with the kept token and never approves twice.
    - A harness approval granted elsewhere, or before a reload, offers `RESUME` but has no token in this page. It says:
      "This approval was granted, and Foundry gives its one-time token only to whoever granted it, so this Console
      cannot resume it." No button is shown.
  - **Worker waits** (`WORKER`, Foundry slice 5, Foundry LLD 6.4 and 9.2). A supervisor waits on the worker run its
    agent tool started.
    - The item names the worker (`workerRef`, linked to its agent) and links the worker's run: `summary.childRunId` for
      an agent's wait, `summary.workerRunId` for a harness child's, whose `childRunId` is the supervisor run (also
      linked). It shows `workerStatus`.
    - While the worker is not terminal Foundry lists only `CANCEL`, on the supervisor's or the harness's cancel route.
      The item says: "The worker run has its own wait, listed separately: resolve that first. Once the worker finishes,
      this wait offers CONTINUE." Cancelling the supervisor leaves its worker as it is.
    - Once the worker is terminal Foundry lists `CONTINUE`. It posts `agents/continue-worker` with `{runId, phaseId,
      toolCallId}` from the item's run and summary, or `harness/continue-worker` with `{runId}` for a harness. The
      supervisor adopts the worker's outcome; nothing is sent to the worker again.
    - `409 WORKER_NOT_FINISHED` (the list was older than the worker's state) reads the list again. Above it the Console
      says: "The worker run has not finished, so its supervisor cannot be continued yet."
  - **Composition decisions** (`RETRY`, `FAIL`, `RESUME`, `RETAKE`) post `{runId, waitRef, decision}`.
    - `FAIL` on `TASK_OUTCOME_UNKNOWN` asks for a confirmation that carries the warning first: "An unreachable original
      execution may still finish; its result will be recorded but not used."
    - `RESUME` on `TASK_CHILD_WAITING` says that the child run's own wait must be resolved first, and links that run.
  - **`SIGNAL`** (a run from before activations) has no typed decisions. Its item offers "Resume with signal", the
    untyped form with the person's JSON.
- **Answers:**
  - A success reads the list again. A notice above the list says what was sent and the answered run's new status:
    "<action> sent for the <kind> wait of run <runId>: <run> is now <status>." It stays until the next decision.
  - `409 WAIT_ALREADY_RESOLVED`, `404 WAIT_NOT_FOUND` (a harness that no longer waits answers a second
    `harness/continue-worker` so), or `409 CONFLICT` from `approvals/resolve` (no longer pending), reads the list
    again. Above it the Console says: "Someone else resolved this wait first."
  - `409 FENCE_UNAVAILABLE` keeps the wait, and the item shows: "Foundry could not write the takeover
    (FENCE_UNAVAILABLE), so nothing changed and the wait is still open. Try RETAKE again later." Foundry's own reason
    is shown beneath it.
  - Every other refusal stays on its item in Foundry's words, as "Foundry refused the decision: …". A `403` names the
    item's permission.
  - A decision the Console refuses itself, before anything is sent, stays on its item as "The decision was not sent:
    …", so it is never mistaken for Foundry's answer. This covers a harness signal that sets a key the Console sets, a
    wait listed without an identifier its route needs, and a granted harness approval without its token. The strategies
    throw these refusals as `DecisionNotSentError`.
  - Any other failure (no answer, a timeout) may have reached Foundry. It stays on its item as "The decision failed:
    …", and reading the list again shows what Foundry holds.
- **In flight.** While a decision is in flight, every button of its item is disabled, so one wait is never sent two
  decisions at once.
- **Tool arguments.** An approval item offers "Show the tool's arguments". It reads `GET /management/approvals` with
  `status=PENDING` (or `APPROVED` once granted) and the largest page, 500. It finds the item's `approvalId` there and
  shows the arguments as JSON. When the id is not on the page:
  - a full page of 500 says "Foundry lists at most 500 approvals, oldest first, and this one is not among them";
  - a shorter page says "This approval is no longer <status>."

  A `403` names `foundry.approval.read`. The arguments are fetched only when the person asks, and never kept.

### 13.5 Runs from stored events

- **Completeness** is always shown when the source is `EVENTS`:
  - `COMPLETE`: "Every event of this run is stored."
  - `OPEN`: "The run is still in progress: its history is not complete yet."
  - `INCOMPLETE`: an alert, "Some events of this run are missing or cannot be shown to be stored", above a table.
    - One row per detail, giving the epoch (or "the whole run"), counted (or "unknown"), stored, and the reason in
      words:
      - `TRUNCATED`: Foundry stopped storing this run's events at its per-run limit.
      - `APPEND_FAILED`: Foundry could not store some events; the run itself was not affected.
      - `RECOVERY`: the run was continued after a restart or by another process, so this stretch was not counted.
      - `NOT_COUNTED`: the run began before the event store was in the composition.
      - `CHECKPOINT_HISTORY_UNAVAILABLE`: Foundry could not read the run's checkpoints, so nothing can be reconciled.
      - no reason: "the stored events differ from the count".
    - `OPEN` lists its closed epochs' details the same way, when there are any.
- **The events table** replaces the checkpoint timeline. Each row gives when, the position (`epoch:index`), the type,
  and `data` as `name value` pairs in Foundry's order. Phase, task and tool names are shown as text.
- **Agent runs.** The run route gives the phases' statuses, as in wave 1, so the phase graph and its overlay are
  unchanged. The events add what checkpoints cannot give, derived by `eventActivity(events)`, a pure function:
  - **The active tool step of each phase:** the phase's last `TOOL_CHANGED` that has no later `COMPLETED` or `FAILED`
    for the same tool.
    - `CALLED` marks the loop's `tool-execution` stage "running <tool>".
    - `APPROVAL_REQUIRED` marks `tool-policy` "waits for approval of <tool>".
    - Nothing else is marked: no projected event names the other stages (model and validation events are not stored).
  - **Per-phase counts:** tool calls, tool failures and token totals from `COST_CHANGED`. They are shown beside the
    loop as "tool calls" and never as tool rounds: a round can hold several calls.
- **Drill-down** (Foundry slice 5, as 12.6 from checkpoint histories):
  - In the events table a `childRunId` value links that agent run: on `TASK_CHANGED` the task's agent run, on
    `DELEGATION_CHANGED` the worker's run. A `workerRef` value links the worker agent. Every other value stays text.
  - **Workers panel.** An agent run's `DELEGATION_CHANGED` events give its rows, one per worker run (`childRunId`) in
    the order of its first event: the worker agent (linked), the worker run (linked), the latest status, and when the
    worker started. The status is `STARTED`, or `COMPLETED` with its `outcome` (`SUCCEEDED`, `FAILED` or `WAITING`) and
    any `failureCode`. A worker adopted by `continue-worker` emits `STARTED` and `COMPLETED` again for the same run,
    so it stays one row, showing its latest status. An event without `childRunId` or `workerRef` makes no row.
  - **Composition runs.** The task table's **Agent run** column (12.6) reads `childRunId` from the history's run
    summary, which Foundry gives for both sources.
- **Composition runs.** Task statuses come from the history's `run`, as in wave 1. The events table and completeness
  are added. A history whose `run` is `null` (`CHECKPOINT_HISTORY_UNAVAILABLE`) shows the events and the alert without
  the canvas, saying: "The run's checkpoints could not be read, so its composition cannot be drawn."
- **The CHECKPOINT source** is unchanged from wave 1, with its note.

### 13.6 Tests (wave 2)

- **Client:**
  - each new call's method, path, body and decoded answer, against fixtures recorded from Foundry built from slice 2;
  - the composition resume's `context` only without identity;
  - `FoundryEventHistory` decoded with every completeness state recorded;
  - the new `FOUNDRY_OPERATIONS` entries found in the recorded `/openapi.json`;
  - `servesWaits`.
- **History:** `readWholeHistory` joins event pages and keeps the last page's `run`, `completeness` and `details`. It
  refuses a change of source between pages.
- **Event activity:** `eventActivity` marks `tool-execution` for an open call and `tool-policy` for an approval wait.
  It counts calls and failures per phase and marks nothing once each call has ended.
- **Waits screen**, replaying the recordings in both identity paths:
  - every kind recorded offers exactly the decisions Foundry listed, each sent to its route with its body;
  - `APPROVE` then reads the list again and offers `CONTINUE`;
  - `RETAKE` refused with `FENCE_UNAVAILABLE` keeps the wait and shows the reason;
  - `FAIL` on an unknown outcome shows the warning before anything is sent;
  - a stale wait answers `409 WAIT_ALREADY_RESOLVED` and the list is read again;
  - a route without a strategy shows its sentence and no button;
  - a harness `RESUME` refuses a signal that sets `waitRef`, and "Approve and resume" sends the token it was given;
  - the filter sends `kind`, and "Load more" sends the cursor;
  - a supervisor's `WORKER` wait offers `CANCEL` while its worker waits, with the worker run linked; once the worker
    finished it offers `CONTINUE`, sent to `agents/continue-worker`; a stale one answers `409 WAIT_ALREADY_RESOLVED`,
    and an early one `409 WORKER_NOT_FINISHED`, each reading the list again;
  - the same for a harness whose child supervisor waits on its worker, at `harness/continue-worker`, whose stale
    answer is `404 WAIT_NOT_FOUND`.
- **Run screens:**
  - an agent run and a composition run from `EVENTS` histories, each with `COMPLETE`, `OPEN` and `INCOMPLETE`
    (`RECOVERY`) recorded;
  - `CHECKPOINT_HISTORY_UNAVAILABLE` and `HISTORY_EXPIRED`;
  - the active tool step of a run waiting for approval;
  - a `CHECKPOINT` history still shows wave 1's note;
  - drill-down from `EVENTS` histories: a supervisor composition's task links its agent run, the supervisor run's
    Workers panel and events link its worker's run and agent, and a continued supervisor's adopted worker stays one row.
- **Real Foundry.**
  - **The recordings** come from real Foundry servers built from one build holding slice 2, the `EVENTS` history `run`
    (Foundry LLD 8) and slice 5's trusted network (without identity no permission is checked, tool continuations
    included). Secured and open each bind a `file-run-event-store`; a third Foundry binds neither the event store nor a
    definition store, for the `CHECKPOINT` source. The model provider is the recordings' stub, which also serves the
    approval tool. The scenarios:
    - an agent run waiting for approval, approved and continued, and another one denied and cancelled;
    - a composition task with `failurePolicy: ESCALATE` whose agent fails, answered `RETRY`, then a decision the wait
      does not offer (`400 WAIT_DECISION_INVALID`), then `FAIL`;
    - a composition task whose agent waits for approval (`TASK_CHILD_WAITING`; the task grants the tool through its
      `toolScope` and `permissionScope`): the child's approval is resolved and continued, then the composition is
      answered `RESUME`;
    - a composition dispatch interrupted by stopping the server while its agent waits on the model. Before the restart
      the child's fence file is made read-only, a real failure of the fence store, so:
      - recovery cannot write the takeover and the task waits on `TASK_OUTCOME_UNKNOWN`;
      - `RETAKE` is refused with `409 FENCE_UNAVAILABLE` and the wait stays;
      - with the file writable again, `RETAKE` takes the activation over, but the child it adopts was interrupted, so
        the outcome is unknown again, and `FAIL` ends the task;
    - a stale decision (`409 WAIT_ALREADY_RESOLVED`, and `409 CONFLICT` from `approvals/resolve`);
    - harness runs of the profile's default harness, which runs an agent with the approval tool and three harness
      turns, all five waiting at once and listed together, then each resolved with the body the Console sends:
      - its child's tool approved (`approvals/resolve`) and continued (`harness/continue-tool`);
      - another child's tool denied, then the harness cancelled (`harness/cancel`);
      - its own approval granted (`harness/approve`, whose answer alone carries the token) and resumed with that
        token (`harness/resume`);
      - a clarification and an escalation, each resumed with the person's JSON;
    - a `SUPERVISOR` composition whose task's agent delegates to a worker that completes, read from `EVENTS` histories
      (the composition's, the supervisor's and the worker's);
    - a supervisor whose worker's tool needs approval: its `WORKER` wait listed with `CANCEL`, `continue-worker` refused
      `409 WORKER_NOT_FINISHED`, the worker's approval resolved and continued, then the `WORKER` wait listed with
      `CONTINUE`, continued, and a second `continue-worker` stale;
    - the same through a harness, on the third Foundry (no identity, the `CHECKPOINT` source) and on a fourth, `lead`
      (secured, without the event store). Both run a supervisor as their default harness's agent, so a harness
      waits on its child's worker and is continued at `harness/continue-worker`.

    The model stub calls an offered agent tool before any other tool, with a `userMessage`, as the wave 5 recordings'
    delegating stub does. The model stub answers a user message holding `[clarify]`, `[escalate]` or `[approval]` with that kind the first
    time it sees the message, and with a result after that, since a resumed harness turn renders the same prompt;
    each recorded run's message is unique.
  - **Derived variants.** A test may derive a variant Foundry cannot be made to answer on demand, and the test names it
    as derived:
    - `TRUNCATED` and `APPEND_FAILED` details;
    - an agent run's `CLARIFICATION` or `ESCALATION` at `agents/resume`. A plain agent run never writes such a wait:
      an agent that answers `clarify` completes its run with that output, and only a harness turns it into a wait;
    - a composition `SIGNAL` wait, which only a run from before activations has;
    - an agent approval whose grant is `CONSUMED`, resolved at `agents/recover`. A continuation consumes the grant while
      the run still waits and moves the run on in its next checkpoint, so that state cannot be arranged from outside;
      an interrupted continuation leaves the run `RUNNING`, which is not a wait;
    - an unknown wait route.
  - **The browser gate.** `scripts/verify-foundry-webapp.mjs` checks the waits screen against those servers, hosted and
    standalone, on both identity paths. For each Foundry it:
    - starts an agent run whose tool needs approval;
    - finds the run's wait in the list and approves it, then continues it;
    - checks that the run completes;
    - checks that its history shows `COMPLETE` and the events;
    - with a supervisor agent it creates whose only tool is `agent:<UNFURL_FOUNDRY_APPROVAL_AGENT>`, starts a run whose
      worker waits for approval, finds the supervisor's `WORKER` wait offering only `CANCEL`, resolves the worker's
      approval and continues it, then continues the supervisor from its `WORKER` wait, and checks that the supervisor
      completes and its Workers panel links the worker run (secured and open, which store agents).

    Wave 1's check of the `CHECKPOINT` note moves to the read-only Foundry, which binds no event store.

    The secured token needs `foundry.wait.read`, `foundry.approval.read`, `foundry.approval.resolve`,
    `foundry.agent.resume` and `agent:<UNFURL_FOUNDRY_APPROVAL_AGENT>`. The gate needs one more setting, `UNFURL_FOUNDRY_APPROVAL_AGENT`: an agent both Foundries
    serve whose only tool needs approval.
