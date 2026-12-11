# Foundry Configurator and Console webapp build plan

Status: wave 0 (transport extraction) implemented 2026-12-08; wave 1 (read-only Configurator and Console) implemented
2026-12-09, as LLD section 9 details; wave 3 (agent editing) implemented 2026-12-09, as LLD section 10 details;
wave 4 (composition editing) implemented 2026-12-10, as LLD section 11 details; wave 5 (supervisor) implemented
2026-12-10, as LLD section 12 details; wave 2 (durable views, with its worker pieces) implemented 2026-12-11, as LLD
section 13 details; waves 6 and 7 proposed. The model and routes are unfurl-foundry's
[HLD](../../unfurl-foundry/docs/HLD-agent-configurator-and-console.md) and
[LLD](../../unfurl-foundry/docs/LLD-agent-configurator-and-console.md); the webapp's design is
[LLD-foundry-configurator-and-console](LLD-foundry-configurator-and-console.md). Each wave updates that LLD in the same
change.

## Layering and reuse

- **Dependency direction.** `apps/foundry-webapp` → `foundry-client`, `graph-layout`, `design-system`,
  `ui-contracts`, `theme-engine` → `http-transport`. No package imports the app; `foundry-client` imports no React.
- **Reuse:**
  - `fabric-studio-webapp`'s single-spa lifecycle shape;
  - `fabric-validation-client`'s transport, extracted to `http-transport` with its exports kept;
  - the planned `foundry-client` and conversation experience of the reusable-runtime-experiences plan;
  - Studio's SVG graph rendering pattern.
- **No fake backend.** A missing Foundry route is shown as unavailable with its reason, never answered by a fixture.
  Fixtures exist only in tests and in the explicitly labelled development preview.

## Waves

| Wave | Needs from Foundry (build-spec phase 10) | Deliverables | Acceptance gate |
|---|---|---|---|
| 0 transport extraction | none | `http-transport` extracted; `fabric-validation-client` re-exports it | every existing `fabric-validation-client` and Studio test passes unchanged |
| 1 read-only Configurator and Console | slice 1 | `foundry-webapp` lifecycle, routes, `FlowPicture`, `loopLayout` (shape version 1) and `patternLayout` (`GRAPH`, `SINGLE`); agent and composition views; run drawing from checkpoints | hosted and standalone mount; both identity paths; unknown shape version message; history drawn with `source: CHECKPOINT` and its note |
| 2 durable views | slice 2, the `EVENTS` history's `run` (unfurl-foundry PR #35), and slice 5 for the worker pieces and the open path's tool continuations | waits list and decisions, including `continue-worker` (agent and harness) for a supervisor whose worker finished; reconciled history with `completeness`; drill-down from event histories (`TASK_CHANGED`'s `childRunId`, `DELEGATION_CHANGED`), as wave 5 does from checkpoints (LLD 12) | every wait kind on its route; `RETAKE` refused with `FENCE_UNAVAILABLE` keeps the wait; `FAIL` warning; `COMPLETE`, `INCOMPLETE` and `OPEN` shown; a worker wait offers `CANCEL` until its worker finishes, then `CONTINUE` |
| 3 agent editing | slice 3 | draft store, stage panels, back-edge limits, validate-as-you-edit, save, run | server issues land on the named element; a save conflict keeps the draft; read-only reasons |
| 4 composition editing | slice 4 | `ROUTER` editor; composition save and run; read-only without the store | `onNoRoute` required; router outcomes visible in runs |
| 5 supervisor | slice 5 | `patternLayout(SUPERVISOR)`; the `SUPERVISOR` editor; task-to-run and worker drill-down from checkpoint histories; the worker wait on the run (LLD 12) | a worker's run opens from its supervisor's; a task's run opens from its composition run's; `SUPERVISOR` offered only by a Foundry that runs it |
| 6 handoff | slice 6 | `patternLayout(HANDOFF)`, handoff editor with `extension` and ceiling, activation-aware run overlay | `onLimit` has no preselected value; repeated participants shown as separate activations; grant offered only when allowed |
| 7 input policy | slice 7 | input-policy stage panel | both paths of the Foundry HLD's section 6 |

## Validation

- Typecheck and the test suite with the TAP reporter from an upper-case `C:` working directory (React loads twice
  otherwise).
- Each wave runs against a real Foundry built from the matching phase-10 slice, in addition to fixture tests. Without
  a real Foundry, the wave is not accepted.
