# LLD: Foundry Configurator and Console webapp

Status: **proposed design, for review**, except section 1.1 (`http-transport`), implemented in wave 0 on
2026-12-08. The model, the management routes and the decisions are in unfurl-foundry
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
| `FetchLike`, `FetchResponseLike` | Port | the minimal fetch shape a client needs (method, string headers, string body, abort signal; `ok`, `status`, `statusText`, `json()`), so tests and hosts can supply their own |
| `AccessTokenProvider` | Port | the host's `getAccessToken`: called once per request, never cached or persisted |
| `createBearerFetch(fetch, getAccessToken?)` | Decorator | without a provider, the request goes out unchanged with no `Authorization` header (identity not in the contract). With one, each request gets a fresh `Authorization: Bearer <token>`; an empty token is refused before any request is sent, and a request aborted while the token was fetched is not sent |
| `createTimeoutFetch(fetch, timeoutMs, serviceName)` | Decorator | aborts and rejects after `timeoutMs`, for the response headers and again for the body (`json()`). Messages: `<serviceName> timed out after <n> ms: <METHOD> <url>` and `<serviceName> response body timed out after <n> ms: <METHOD> <url>`. `undefined` disables it |
| `normalizeRequestTimeoutMs(value, defaultMs)` | Guard | absent gives `defaultMs`, `0` disables the guard, a negative or non-finite value is a configuration error, anything else is truncated to a whole millisecond of at least 1 |
| `normalizeBaseUrl(url)`, `queryString(values)` | helpers | a non-blank base URL without its trailing `/`; a query string from the non-blank values, or `""` |
| `HttpApiError` | typed error | a non-2xx answer: `status`, and `body`, the service's parsed JSON error envelope (`undefined` when there was none). Each client reads its own service's envelope from `body`, usually through a subclass (Fabric Studio's `StudioApiError`) |
| `createHttpTransport(options)` | Factory | composes the above in this order, so the token is fetched inside the timeout: `fetch` (or `globalThis.fetch`; required), the bearer decorator, the timeout decorator (`requestTimeoutMs`, else `defaultRequestTimeoutMs`), then the base URL. It returns `{ baseUrl, request }` |
| `HttpTransport.request<T>(method, path, body?, headers?)` | Adapter | one JSON request to `baseUrl + path` with `Content-Type: application/json` and the caller's headers. A body is sent as JSON when given. A non-2xx answer throws `options.createError(message, status, body)` (default: `HttpApiError`) with the message `<serviceName> failed: <METHOD> <path> HTTP <status> <statusText>`; a `204` resolves to `undefined` |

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
  `410 HISTORY_EXPIRED` is shown as such. Each event moves the
  overlay: `PHASE_STARTED` opens the phase, `MODEL_INVOKED` lights reasoning, `TOOL_CALLED` the tool stages and the
  tool-round counter, `OUTPUT_CORRECTION_REQUESTED` the correction counter, `GUARDRAIL_TRIPPED` the budget stop,
  `AGENT_WAITING` the waiting marker with its approval or escalation.
- **Composition runs.** The checkpoint from `POST /compositions/query`, refreshed with backoff while not terminal
  (there is no composition stream today), and the history route afterwards. A task opens its agent's run; a
  delegation event opens the worker's run; handoffs advance the handoff counter.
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
| 1 to 7 | not started |
