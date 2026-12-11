/**
 * Wave 2's tests (LLD-foundry-configurator-and-console 13.6): whole histories read in pages, what stored events say about a
 * run, the waits screen with every recorded wait and decision, and the run screens over stored-event and checkpoint
 * histories, with the worker waits and drill-down of Foundry's slice 5. Everything is replayed from Foundry master
 * (`foundry-slice2-recorded.json`), on both identity paths (`slice2:secured` with identity in the contract, `slice2:open`
 * without it), on a Foundry without an event store (`slice2:plain`, without identity) and on `slice2:lead` (identity, no
 * event store); plain and lead run a supervisor as their default harness's agent. A variant Foundry cannot be made to answer
 * on demand is derived from a recorded answer, and its test says so ("derived").
 */
import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { createFoundryClient, type FoundryAgentRunSummary, type FoundryCompositionRunSummary, type FoundryEventHistory, type FoundryHarnessGrant,
  type FoundryHistory, type FoundryWait, type FoundryWaitPage } from "@unfurl/foundry-client";
import { eventActivity, stageMarks, workersFromEvents } from "./events.js";
import { readHistoryOrExpiry, readWholeHistory } from "./history.js";
import { WAITS_PATH, agentPath, runPath } from "./paths.js";
import { WORKER_WAIT_ENDS } from "./screens/AgentRunScreen.js";
import { ALREADY_RESOLVED, FENCE_UNAVAILABLE_TEXT, WAITS_PAGE_SIZE, WORKER_FIRST, WORKER_NOT_FINISHED_TEXT } from "./screens/WaitsScreen.js";
import { GRANT_ELSEWHERE, UNKNOWN_OUTCOME_WARNING } from "./waitResolutions.js";
import {
  TENANT,
  USER,
  answer,
  linksIn,
  openAt,
  recorded,
  recordedBody,
  recordedNames,
  recordedRunId,
  region,
  replayFoundry,
  settle,
  textIn,
  textOf,
  type RecordedDeployment,
  type Replay,
  type ReplayAnswer
} from "./testSupport.js";

/** The two identity paths, each binding a run-event store. */
const PATHS = ["slice2:secured", "slice2:open"] as const;

/** The waits screen's first read: every kind, one page. */
const WAITS_READ = `GET /management/waits?limit=${WAITS_PAGE_SIZE}`;

/** The checkpoint note of wave 1, kept for a history without stored events. */
const CHECKPOINT_NOTE = "Per-event detail is not kept in this assembly: this run is drawn from its checkpoints.";

/** A random signal id, as the Console makes one per harness resume. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Recorded answers in turn: the n-th request gets the n-th name, and every later one the last. */
function inTurn(...names: string[]): ReplayAnswer {
  return index => answer(names[Math.min(index, names.length - 1)]!) as { status: number; body: unknown };
}

/** The waits of a recorded list. */
function waitsOf(name: string): FoundryWait[] {
  return [...recordedBody<FoundryWaitPage>(name).items];
}

/** The one listed wait of a kind (and route, when given) in a recorded list. */
function waitIn(name: string, kind: string, route?: string): FoundryWait {
  const found = waitsOf(name).filter(wait => wait.kind === kind && (route === undefined || wait.resolution.route === route));
  assert.equal(found.length, 1, `one ${kind} wait${route ? ` at ${route}` : ""} in ${name}`);
  return found[0]!;
}

/** The rendered item of a wait; exactly one must show it. */
function itemOf(view: ReactTestRenderer, wait: FoundryWait): ReactTestInstance {
  const label = `${wait.kind} wait of run ${wait.runId}`;
  const found = view.root.findAll(node => node.type === "li" && node.props["aria-label"] === label);
  assert.equal(found.length, 1, `one item "${label}"`);
  return found[0]!;
}

/** The decision buttons an item offers (not "Show the tool's arguments", which only reads). */
function decisionButtons(item: ReactTestInstance): string[] {
  return item.findAll(node => node.type === "div" && (node.props.className === "foundry-actions" || node.props.className === "foundry-confirm"))
    .flatMap(group => group.findAll(node => node.type === "button")).map(button => textIn(button).trim());
}

/** One button of an item by its words. */
function buttonIn(item: ReactTestInstance, text: string): ReactTestInstance {
  const found = item.findAll(node => node.type === "button" && textIn(node).trim() === text);
  assert.equal(found.length, 1, `one button "${text}"`);
  return found[0]!;
}

/** Presses a button and lets what it starts finish. */
async function press(button: ReactTestInstance): Promise<void> {
  await act(async () => { button.props.onClick(); });
  await settle();
}

/** Writes the person's signal into an item's signal field. */
async function writeSignal(item: ReactTestInstance, text: string): Promise<void> {
  await act(async () => { item.findByType("textarea").props.onChange({ target: { value: text } }); });
}

/** The JSON bodies the screen posted to a route, in order. */
function posted(replay: Replay, path: string): unknown[] {
  return replay.sent.filter(call => call.init?.method === "POST" && call.url.endsWith(path)).map(call => JSON.parse(String(call.init?.body)) as unknown);
}

/** How many times the screen read the waits list (any filter or cursor). */
function waitReads(replay: Replay): number {
  return replay.sent.filter(call => (call.init?.method ?? "GET") === "GET" && new URL(call.url).pathname === "/management/waits").length;
}

/** A recorded request's body. */
function recordedRequest(name: string): Record<string, unknown> {
  return structuredClone(recorded(name).request.body) as Record<string, unknown>;
}

/** The buttons the LLD (13.4) says an item offers: one per listed decision, in the words of its route. */
function expectedButtons(wait: FoundryWait): string[] {
  if (wait.resolution.route === "/management/harness/approve") return wait.resolution.decisions.map(decision => decision === "APPROVE" ? "Approve and resume" : decision);
  if (wait.resolution.route === "/management/harness/resume" && wait.kind === "APPROVAL") return [];
  if (wait.kind === "SIGNAL") return ["Resume with signal"];
  return [...wait.resolution.decisions];
}

/** The routes whose permission Foundry also checks underneath (LLD 13.2): a harness's tool and worker continuations. */
const CHECKED_UNDERNEATH = ["/management/harness/continue-tool", "/management/harness/continue-worker"];

/**
 * Every recorded waits list of a deployment, shown as Foundry listed it: each item offers exactly its decisions, names its
 * route and permissions, and says why a harness approval granted elsewhere cannot be resumed here.
 */
async function checkEveryList(path: RecordedDeployment): Promise<void> {
  const lists = recordedNames(`${path}.waits`);
  assert.ok(lists.length >= 3, `${path}: the recordings hold the waits lists`);
  for (const list of lists) {
    const { view } = await openAt(path, WAITS_PATH, { [WAITS_READ]: answer(list) });
    const waits = waitsOf(list);
    if (waits.length === 0) assert.match(textOf(view), /No wait is open\./, list);
    for (const wait of waits) {
      const item = itemOf(view, wait);
      assert.deepEqual(decisionButtons(item), expectedButtons(wait), `${list}: ${wait.kind} at ${wait.resolution.route}`);
      const also = CHECKED_UNDERNEATH.includes(wait.resolution.route) ? ", and foundry.agent.resume, which Foundry also checks" : "";
      assert.ok(textIn(item).includes(`Resolved at ${wait.resolution.route}, with the ${wait.resolution.permission} permission${also}.`), list);
      if (wait.resolution.route === "/management/harness/resume" && wait.kind === "APPROVAL") {
        assert.ok(textIn(item).includes(`RESUME: ${GRANT_ELSEWHERE}`), list);
      }
    }
    await act(async () => { view.unmount(); });
  }
}

/** A derived wait: a recorded one with another kind, route and decisions, for what Foundry cannot be made to list. */
function derivedWait(from: FoundryWait, change: Partial<Pick<FoundryWait, "kind" | "runKind" | "summary">> & { readonly route: string; readonly decisions: string[] }): FoundryWait {
  return { ...from, ...change, waitId: `${from.waitId}:derived`, resolution: { route: change.route, permission: from.resolution.permission, decisions: change.decisions } };
}

/** A waits page holding the given waits. */
function page(items: readonly FoundryWait[], nextCursor: string | null = null): ReplayAnswer {
  return { status: 200, body: { items, nextCursor } };
}

afterEach(() => { mock.timers.reset(); });

describe("history reading (LLD 13.3)", () => {
  it("joins a stored-event history's pages and keeps the last page's run, completeness and details (pages derived)", async () => {
    const whole = recordedBody<FoundryEventHistory<FoundryAgentRunSummary>>("slice2:secured.agentHistory.completed");
    const waiting = recordedBody<FoundryEventHistory<FoundryAgentRunSummary>>("slice2:secured.agentHistory.waiting");
    const pages = [
      { ...waiting, events: whole.events.slice(0, 4), nextCursor: "page-2" },
      { ...whole, events: whole.events.slice(4), nextCursor: null }
    ];
    const asked: unknown[] = [];
    const history = await readWholeHistory(async request => { asked.push(request); return pages[asked.length - 1]!; });
    assert.deepEqual(asked, [{ limit: 200 }, { limit: 200, after: "page-2" }]);
    assert.equal(history.source, "EVENTS");
    assert.deepEqual(history.source === "EVENTS" ? history.events : [], whole.events);
    assert.equal(history.source === "EVENTS" ? history.completeness : undefined, "COMPLETE");
    assert.equal(history.run?.status, "COMPLETED");
  });

  it("refuses a history whose source changes between pages, rather than mixing them (pages derived)", async () => {
    const first = { ...recordedBody<FoundryEventHistory<FoundryAgentRunSummary>>("slice2:secured.agentHistory.waiting"), nextCursor: "page-2" };
    const second = recordedBody<FoundryHistory<FoundryAgentRunSummary>>("slice2:plain.agentHistory");
    let reads = 0;
    await assert.rejects(readWholeHistory<FoundryHistory<FoundryAgentRunSummary>>(async () => (reads++ === 0 ? first : second)),
      /Foundry answered EVENTS and then CHECKPOINT history for one run/);
  });

  it("answers 410 HISTORY_EXPIRED as an expiry, and keeps every other failure a failure (410 derived)", async () => {
    const runId = recordedRunId("slice2:secured.agentRun.completed");
    const key = `GET /management/agents/runs/${runId}/events?limit=200`;
    const clientWith = (override: ReplayAnswer) => createFoundryClient({ baseUrl: "https://foundry.test", tenantId: TENANT, userId: USER,
      fetch: replayFoundry("slice2:secured", { [key]: override }).fetch, getAccessToken: async () => "token-test" });
    const expiredClient = clientWith({ status: 410, body: { error: "HISTORY_EXPIRED: the run's events were removed by retention", code: "HISTORY_EXPIRED" } });
    assert.deepEqual(await readHistoryOrExpiry(request => expiredClient.agentHistory(runId, request)), { expired: true });
    const forbidden = clientWith({ status: 403, body: recorded("secured.forbidden").body });
    await assert.rejects(readHistoryOrExpiry(request => forbidden.agentHistory(runId, request)), /HTTP 403/);
  });
});

describe("a supervisor's workers from stored events (LLD 13.5)", () => {
  it("keeps one row per worker run, with its latest status and when it first started", () => {
    const events = recordedBody<FoundryEventHistory<unknown>>("slice2:secured.agentHistory.supervisorContinued").events;
    const delegations = events.filter(event => event.type === "DELEGATION_CHANGED");
    assert.equal(delegations.length, 4, "started, completed waiting, then adopted: started and completed again");
    assert.deepEqual(workersFromEvents(events), [{ workerRef: "approval-agent@1.0.0", childRunId: delegations[0]!.data.childRunId,
      status: "COMPLETED (SUCCEEDED)", at: delegations[0]!.occurredAt }]);
  });

  it("names a failed worker's failure code, and makes no row of an event without its worker (both derived)", () => {
    const [started, completed] = recordedBody<FoundryEventHistory<unknown>>("slice2:open.agentHistory.supervisor").events
      .filter(event => event.type === "DELEGATION_CHANGED");
    const failed = { ...completed!, data: { ...completed!.data, outcome: "FAILED", failureCode: "WORKER_FAILED" } };
    const anonymous = { ...started!, id: "derived", data: { status: "STARTED" } };
    assert.deepEqual(workersFromEvents([started!, failed, anonymous]).map(row => row.status), ["COMPLETED (FAILED): WORKER_FAILED"]);
  });
});

describe("event activity (LLD 13.5)", () => {
  const events = (name: string) => recordedBody<FoundryEventHistory<FoundryAgentRunSummary>>(name).events;

  it("marks the approval wait of a run waiting for it, and counts no call yet", () => {
    const activity = eventActivity(events("slice2:secured.agentHistory.waiting"));
    const phase = activity.phases.get("lookup");
    assert.deepEqual(phase, { activeTool: { toolName: "air.lookup", status: "APPROVAL_REQUIRED" }, toolCalls: 0, toolFailures: 0 });
    assert.deepEqual([...stageMarks(phase)], [["tool-policy", { status: "waiting", note: "waits for approval of air.lookup" }]]);
    assert.deepEqual([activity.promptTokens, activity.completionTokens], [10, 5]);
  });

  it("marks nothing once the run's call has ended, and counts the call and the run's tokens", () => {
    const activity = eventActivity(events("slice2:secured.agentHistory.completed"));
    const phase = activity.phases.get("lookup");
    assert.deepEqual(phase, { activeTool: null, toolCalls: 1, toolFailures: 0 });
    assert.equal(stageMarks(phase).size, 0);
    assert.deepEqual([activity.promptTokens, activity.completionTokens], [20, 10]);
  });

  it("marks tool-execution while a call runs, and counts a failed call (both derived from the recorded events)", () => {
    const completed = events("slice2:secured.agentHistory.completed");
    const called = completed.findIndex(event => event.type === "TOOL_CHANGED" && event.data.status === "CALLED");
    const running = eventActivity(completed.slice(0, called + 1)).phases.get("lookup");
    assert.deepEqual(running?.activeTool, { toolName: "air.lookup", status: "CALLED" });
    assert.deepEqual([...stageMarks(running)], [["tool-execution", { status: "running", note: "running air.lookup" }]]);
    const failed = completed.map(event => event.type === "TOOL_CHANGED" && event.data.status === "COMPLETED"
      ? { ...event, data: { ...event.data, status: "FAILED" } } : event);
    assert.deepEqual(eventActivity(failed).phases.get("lookup"), { activeTool: null, toolCalls: 1, toolFailures: 1 });
  });
});

for (const path of PATHS) {
  const name = (rest: string) => `${path}.${rest}`;

  describe(`waits screen (LLD 13.4, ${path})`, () => {
    it("offers exactly the decisions Foundry listed, at each route with its permissions, for every recorded list", async () => {
      assert.ok(recordedNames(`${path}.waits.`).length >= 10, "the recordings hold the waits lists");
      await checkEveryList(path);
    });

    it("lists a supervisor's WORKER wait with only CANCEL while its worker waits, the worker linked, and the worker's own approval beside it", async () => {
      const list = name("waits.worker");
      const worker = waitIn(list, "WORKER");
      const workerRun = String(worker.summary.childRunId);
      const { view } = await openAt(path, WAITS_PATH, { [WAITS_READ]: answer(list) });
      const item = itemOf(view, worker);
      assert.deepEqual(decisionButtons(item), ["CANCEL"]);
      assert.ok(textIn(item).includes(WORKER_FIRST));
      assert.ok(textIn(item).includes("worker status WAITING"));
      assert.ok(linksIn(item).includes(runPath("agent", workerRun)), "the worker run is linked");
      assert.ok(linksIn(item).includes(agentPath(String(worker.summary.workerRef))), "the worker agent is linked");
      assert.ok(linksIn(item).includes(runPath("agent", worker.runId)), "the supervisor run is linked");
      // The worker's own wait is listed beside it, on the worker's own routes: resolved first.
      const own = waitsOf(list).filter(wait => wait.kind === "APPROVAL" && wait.runId === workerRun);
      assert.equal(own.length, 1);
      assert.deepEqual(decisionButtons(itemOf(view, own[0]!)), ["APPROVE", "DENY"]);
      await act(async () => { view.unmount(); });
    });

    it("continues the supervisor at agents/continue-worker once its worker finished; not finished yet or stale, it reads the list again", async () => {
      const list = name("waits.workerFinished");
      const worker = waitIn(list, "WORKER");
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: answer(list),
        // Derived order: the list says the worker finished, Foundry then answers as it did before it had (409 WORKER_NOT_FINISHED).
        "POST /management/agents/continue-worker": inTurn(name("continueWorker.notFinished"), name("continueWorker"), name("continueWorker.stale"))
      });
      const item = itemOf(view, worker);
      assert.deepEqual(decisionButtons(item), ["CONTINUE"]);
      assert.ok(!textIn(item).includes(WORKER_FIRST), "a finished worker needs nothing first");
      assert.ok(textIn(item).includes("worker status COMPLETED"));
      await press(buttonIn(itemOf(view, worker), "CONTINUE"));
      assert.ok(textOf(view).includes(WORKER_NOT_FINISHED_TEXT));
      assert.equal(waitReads(replay), 2);
      await press(buttonIn(itemOf(view, worker), "CONTINUE"));
      assert.ok(textOf(view).includes(`CONTINUE sent for the WORKER wait of run ${worker.runId}: run ${worker.runId} is now COMPLETED.`));
      assert.equal(waitReads(replay), 3);
      await press(buttonIn(itemOf(view, worker), "CONTINUE"));
      assert.ok(textOf(view).includes(ALREADY_RESOLVED));
      assert.equal(waitReads(replay), 4);
      // Every attempt sent the body Foundry was sent: the run, the phase and the tool call, no approval.
      const expected = recordedRequest(name("continueWorker"));
      assert.deepEqual(posted(replay, "/management/agents/continue-worker"), [expected, expected, expected]);
      assert.deepEqual(Object.keys(expected).sort(), ["phaseId", "runId", "toolCallId"]);
      await act(async () => { view.unmount(); });
    });

    it("offers the WORKER filter, since this Foundry runs supervisors, and sends it", async () => {
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: answer(name("waits.worker")),
        [`${WAITS_READ}&kind=WORKER`]: answer(name("waits.workerFinished"))
      });
      const box = view.root.find(node => node.type === "label" && textIn(node).trim() === "WORKER").findByType("input");
      await act(async () => { box.props.onChange({ target: { checked: true } }); });
      await settle();
      assert.ok(replay.sent.some(call => call.url.endsWith("/management/waits?limit=50&kind=WORKER")));
      assert.deepEqual(decisionButtons(itemOf(view, waitIn(name("waits.workerFinished"), "WORKER"))), ["CONTINUE"]);
      await act(async () => { view.unmount(); });
    });

    it("records APPROVE at approvals/resolve, reads the list again and offers CONTINUE, which runs the tool", async () => {
      const wait = waitIn(name("waits.pending"), "APPROVAL");
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: inTurn(name("waits.pending"), name("waits.approved")),
        "POST /management/approvals/resolve": answer(name("resolveApproval.approve")),
        "POST /management/agents/continue-tool": answer(name("continueAgentTool"))
      });
      await press(buttonIn(itemOf(view, wait), "APPROVE"));
      assert.deepEqual(posted(replay, "/management/approvals/resolve"), [recordedRequest(name("resolveApproval.approve"))]);
      assert.equal(waitReads(replay), 2);
      assert.ok(textOf(view).includes(`APPROVE sent for the APPROVAL wait of run ${wait.runId}: approval ${String(wait.summary.approvalId)} is now APPROVED.`));
      const approved = waitIn(name("waits.approved"), "APPROVAL");
      assert.deepEqual(decisionButtons(itemOf(view, approved)), ["CONTINUE"]);
      await press(buttonIn(itemOf(view, approved), "CONTINUE"));
      assert.deepEqual(posted(replay, "/management/agents/continue-tool"), [recordedRequest(name("continueAgentTool"))]);
      assert.ok(textOf(view).includes(`CONTINUE sent for the APPROVAL wait of run ${approved.runId}: run ${approved.runId} is now COMPLETED.`));
      await act(async () => { view.unmount(); });
    });

    it("records DENY, then offers CANCEL at agents/cancel, which cancels the run", async () => {
      const deniedList = name("waits.denied");
      const cancelled = waitIn(deniedList, "APPROVAL", "/management/agents/cancel");
      const pending: FoundryWait = { ...cancelled, resolution: { route: "/management/approvals/resolve", permission: "foundry.approval.resolve", decisions: ["APPROVE", "DENY"] } };
      assert.equal(recordedRequest(name("resolveApproval.deny")).approvalId, cancelled.summary.approvalId, "the recorded denial is this wait's");
      const { view, replay } = await openAt(path, WAITS_PATH, {
        // The denied run's wait as it was listed before the denial: the recordings list it only after it.
        [WAITS_READ]: index => index === 0 ? { status: 200, body: { items: [pending], nextCursor: null } } : answer(deniedList) as { status: number; body: unknown },
        "POST /management/approvals/resolve": answer(name("resolveApproval.deny")),
        "POST /management/agents/cancel": answer(name("cancelAgent"))
      });
      await press(buttonIn(itemOf(view, pending), "DENY"));
      assert.deepEqual(posted(replay, "/management/approvals/resolve"), [recordedRequest(name("resolveApproval.deny"))]);
      assert.ok(textOf(view).includes("is now DENIED."));
      await press(buttonIn(itemOf(view, cancelled), "CANCEL"));
      assert.deepEqual(posted(replay, "/management/agents/cancel"), [recordedRequest(name("cancelAgent"))]);
      assert.ok(textOf(view).includes(`CANCEL sent for the APPROVAL wait of run ${cancelled.runId}: run ${cancelled.runId} is now CANCELLED.`));
      await act(async () => { view.unmount(); });
    });

    it("says someone else resolved an approval first (409 CONFLICT), and reads the list again", async () => {
      const wait = waitIn(name("waits.pending"), "APPROVAL");
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: inTurn(name("waits.pending"), name("waits.approved")),
        "POST /management/approvals/resolve": answer(name("resolveApproval.stale"))
      });
      await press(buttonIn(itemOf(view, wait), "APPROVE"));
      assert.ok(textOf(view).includes(ALREADY_RESOLVED));
      assert.equal(waitReads(replay), 2);
      await act(async () => { view.unmount(); });
    });

    it("answers an escalation RETRY with its body, and says a stale FAIL (409 WAIT_ALREADY_RESOLVED) was resolved first", async () => {
      const list = name("waits.escalation");
      const wait = waitIn(list, "TASK_ESCALATION");
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: answer(list),
        "POST /compositions/resume": inTurn(name("resumeComposition.retry"), name("resumeComposition.stale"))
      });
      await press(buttonIn(itemOf(view, wait), "RETRY"));
      assert.deepEqual(posted(replay, "/compositions/resume"), [recordedRequest(name("resumeComposition.retry"))]);
      assert.ok(textOf(view).includes(`RETRY sent for the TASK_ESCALATION wait of run ${wait.runId}: run ${wait.runId} is now WAITING.`));
      // FAIL on an escalation is not an unknown outcome: it is sent without a warning.
      await press(buttonIn(itemOf(view, wait), "FAIL"));
      assert.deepEqual(posted(replay, "/compositions/resume")[1], { ...recordedRequest(name("resumeComposition.retry")), decision: "FAIL" });
      assert.ok(textOf(view).includes(ALREADY_RESOLVED));
      assert.equal(waitReads(replay), 3);
      await act(async () => { view.unmount(); });
    });

    it("keeps a TASK_OUTCOME_UNKNOWN wait whose RETAKE Foundry could not write (409 FENCE_UNAVAILABLE), with Foundry's reason", async () => {
      const list = name("waits.outcomeUnknown");
      const wait = waitIn(list, "TASK_OUTCOME_UNKNOWN");
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: answer(list),
        "POST /compositions/resume": answer(name("resumeComposition.fenceUnavailable"))
      });
      await press(buttonIn(itemOf(view, wait), "RETAKE"));
      assert.deepEqual(posted(replay, "/compositions/resume"), [recordedRequest(name("resumeComposition.fenceUnavailable"))]);
      assert.equal(waitReads(replay), 1, "the list is not read again: nothing changed");
      const item = itemOf(view, wait);
      assert.ok(textIn(item).includes(FENCE_UNAVAILABLE_TEXT));
      assert.match(textIn(item), /Foundry: FENCE_UNAVAILABLE: the takeover of activation \S+ could not be written/);
      assert.deepEqual(decisionButtons(item), ["RETAKE", "FAIL"]);
      // Foundry's own list after the refusal still holds the wait.
      assert.equal(waitIn(name("waits.afterFenceUnavailable"), "TASK_OUTCOME_UNKNOWN").waitRef, wait.waitRef);
      await act(async () => { view.unmount(); });
    });

    it("warns before FAIL on an unknown outcome, sends nothing on Keep waiting, and sends FAIL once confirmed", async () => {
      const list = name("waits.outcomeUnknown");
      const wait = waitIn(list, "TASK_OUTCOME_UNKNOWN");
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: inTurn(list, name("waits.none")),
        "POST /compositions/resume": answer(name("resumeComposition.abandon"))
      });
      await press(buttonIn(itemOf(view, wait), "FAIL"));
      assert.ok(textIn(itemOf(view, wait)).includes(UNKNOWN_OUTCOME_WARNING));
      assert.deepEqual(decisionButtons(itemOf(view, wait)), ["Confirm FAIL", "Keep waiting"]);
      assert.equal(posted(replay, "/compositions/resume").length, 0);
      await press(buttonIn(itemOf(view, wait), "Keep waiting"));
      assert.equal(posted(replay, "/compositions/resume").length, 0);
      assert.deepEqual(decisionButtons(itemOf(view, wait)), ["RETAKE", "FAIL"]);
      await press(buttonIn(itemOf(view, wait), "FAIL"));
      await press(buttonIn(itemOf(view, wait), "Confirm FAIL"));
      assert.deepEqual(posted(replay, "/compositions/resume"), [recordedRequest(name("resumeComposition.abandon"))]);
      assert.ok(textOf(view).includes(`FAIL sent for the TASK_OUTCOME_UNKNOWN wait of run ${wait.runId}: run ${wait.runId} is now FAILED.`));
      assert.match(textOf(view), /No wait is open\./);
      await act(async () => { view.unmount(); });
    });

    it("lists the five harness waits together and resolves a child's approval, a clarification and an escalation with their bodies", async () => {
      const list = name("waits.harness");
      const child = waitsOf(list).find(wait => wait.kind === "APPROVAL" && wait.summary.approvalId === recordedRequest(name("resolveApproval.harnessChild")).approvalId)!;
      const clarification = waitIn(list, "CLARIFICATION");
      const escalation = waitIn(list, "ESCALATION");
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: answer(list),
        "POST /management/approvals/resolve": answer(name("resolveApproval.harnessChild")),
        "POST /management/harness/resume": inTurn(name("resumeHarness.clarification"), name("resumeHarness.escalation"))
      });
      assert.equal(waitsOf(list).filter(wait => wait.runKind === "HARNESS").length, 5);
      await press(buttonIn(itemOf(view, child), "APPROVE"));
      assert.deepEqual(posted(replay, "/management/approvals/resolve"), [recordedRequest(name("resolveApproval.harnessChild"))]);
      for (const [wait, recording] of [[clarification, "resumeHarness.clarification"], [escalation, "resumeHarness.escalation"]] as const) {
        const expected = recordedRequest(name(recording));
        const { signalId: _recordedId, waitRef: _waitRef, kind: _kind, ...written } = expected.signal as Record<string, unknown>;
        await writeSignal(itemOf(view, wait), JSON.stringify(written));
        await press(buttonIn(itemOf(view, wait), "RESUME"));
        const sent = posted(replay, "/management/harness/resume").at(-1) as { signal: Record<string, unknown> };
        assert.match(String(sent.signal.signalId), UUID);
        assert.deepEqual({ ...sent, signal: { ...sent.signal, signalId: "?" } }, { ...expected, signal: { ...(expected.signal as object), signalId: "?" } });
        assert.ok(textOf(view).includes(`RESUME sent for the ${wait.kind} wait of run ${wait.runId}: run ${wait.runId} is now COMPLETED.`));
      }
      await act(async () => { view.unmount(); });
    });

    it("continues an approved harness child at harness/continue-tool, and cancels a denied one at harness/cancel", async () => {
      const approvedList = name("waits.harnessChildApproved");
      const deniedList = name("waits.harnessChildDenied");
      const continued = waitIn(approvedList, "APPROVAL", "/management/harness/continue-tool");
      const cancelled = waitIn(deniedList, "APPROVAL", "/management/harness/cancel");
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: inTurn(approvedList, deniedList),
        "POST /management/harness/continue-tool": answer(name("continueHarnessTool")),
        "POST /management/harness/cancel": answer(name("cancelHarness"))
      });
      await press(buttonIn(itemOf(view, continued), "CONTINUE"));
      assert.deepEqual(posted(replay, "/management/harness/continue-tool"), [recordedRequest(name("continueHarnessTool"))]);
      assert.ok(textOf(view).includes(`CONTINUE sent for the APPROVAL wait of run ${continued.runId}: run ${continued.runId} is now COMPLETED.`));
      await press(buttonIn(itemOf(view, cancelled), "CANCEL"));
      assert.deepEqual(posted(replay, "/management/harness/cancel"), [recordedRequest(name("cancelHarness"))]);
      assert.ok(textOf(view).includes(`CANCEL sent for the APPROVAL wait of run ${cancelled.runId}: run ${cancelled.runId} is now CANCELLED.`));
      await act(async () => { view.unmount(); });
    });

    it("refuses a harness signal that sets a key the Console sets, or is not a JSON object, before anything is sent", async () => {
      const list = name("waits.harness");
      const clarification = waitIn(list, "CLARIFICATION");
      const ownApproval = waitIn(list, "APPROVAL", "/management/harness/approve");
      const { view, replay } = await openAt(path, WAITS_PATH, { [WAITS_READ]: answer(list) });
      await writeSignal(itemOf(view, clarification), JSON.stringify({ answer: "the north gap", waitRef: "elsewhere" }));
      await press(buttonIn(itemOf(view, clarification), "RESUME"));
      assert.ok(textIn(itemOf(view, clarification)).includes("The decision was not sent: The signal may not set waitRef: the Console sets it for the wait it answers."));
      await writeSignal(itemOf(view, ownApproval), JSON.stringify({ approvalToken: "forged", signalId: "mine" }));
      await press(buttonIn(itemOf(view, ownApproval), "Approve and resume"));
      assert.ok(textIn(itemOf(view, ownApproval)).includes("The signal may not set signalId, approvalToken: the Console sets them for the wait it answers."));
      await writeSignal(itemOf(view, clarification), "[1, 2]");
      await press(buttonIn(itemOf(view, clarification), "RESUME"));
      assert.ok(textIn(itemOf(view, clarification)).includes("The signal must be a JSON object."));
      assert.equal(replay.sent.filter(call => call.init?.method === "POST").length, 0, "nothing was sent, and no approval granted");
      await act(async () => { view.unmount(); });
    });

    it("lists a composition's waiting child with the note and a link to the child run, and RESUME adopts it", async () => {
      const list = name("waits.childWaiting");
      const wait = waitIn(list, "TASK_CHILD_WAITING");
      const childRunId = String(wait.summary.childRunId);
      const { view, replay } = await openAt(path, WAITS_PATH, { [WAITS_READ]: answer(list), "POST /compositions/resume": answer(name("resumeComposition.resume")) });
      const item = itemOf(view, wait);
      assert.ok(textIn(item).includes("RESUME: Resolve the child run's own wait first; RESUME then adopts what the child did. Open the child run ."), textIn(item));
      const links = item.findAll(node => node.type === "a" && node.props.href === runPath("agent", childRunId));
      assert.ok(links.some(link => textIn(link).trim() === "Open the child run"));
      await press(buttonIn(item, "RESUME"));
      assert.deepEqual(posted(replay, "/compositions/resume"), [recordedRequest(name("resumeComposition.resume"))]);
      assert.ok(textOf(view).includes(`RESUME sent for the TASK_CHILD_WAITING wait of run ${wait.runId}: run ${wait.runId} is now COMPLETED.`));
      await act(async () => { view.unmount(); });
    });

    it("sends the chosen kinds, says none is open of them, and reads the next page with the cursor (cursor derived)", async () => {
      const harness = waitsOf(name("waits.harness"));
      // The next page holds waits the first does not: a cursor never lists a wait twice.
      const next = waitsOf(name("waits.escalation"));
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: page(harness, "page-2"),
        [`${WAITS_READ}&cursor=page-2`]: page(next),
        [`${WAITS_READ}&kind=CLARIFICATION`]: page([waitIn(name("waits.harness"), "CLARIFICATION")]),
        [`${WAITS_READ}&kind=CLARIFICATION%2CESCALATION`]: answer(name("waits.harnessResolved"))
      });
      await press(buttonIn(view.root, "Load more"));
      for (const wait of [...harness, ...next]) itemOf(view, wait);
      assert.equal(view.root.findAll(node => node.type === "button" && textIn(node).trim() === "Load more").length, 0);
      const box = (kind: string) => view.root.find(node => node.type === "label" && textIn(node).trim() === kind).findByType("input");
      await act(async () => { box("CLARIFICATION").props.onChange({ target: { checked: true } }); });
      await settle();
      assert.equal(view.root.findAll(node => node.type === "li").length, 1);
      await act(async () => { box("ESCALATION").props.onChange({ target: { checked: true } }); });
      await settle();
      assert.match(textOf(view), /No wait is open of these kinds\./);
      assert.deepEqual(replay.sent.map(call => call.url.replace("https://foundry.test", "")).filter(url => url.startsWith("/management/waits")), [
        `/management/waits?limit=${WAITS_PAGE_SIZE}`, `/management/waits?limit=${WAITS_PAGE_SIZE}&cursor=page-2`,
        `/management/waits?limit=${WAITS_PAGE_SIZE}&kind=CLARIFICATION`, `/management/waits?limit=${WAITS_PAGE_SIZE}&kind=CLARIFICATION%2CESCALATION`]);
      await act(async () => { view.unmount(); });
    });

    /** Regression: delayed pagination belongs to its original filter, including failures and duplicate clicks. */
    it("drops a late next page after changing the filter (derived pagination)", async () => {
      for (const fails of [false, true]) {
        let finish!: (value: { status: number; body: unknown }) => void;
        const delayed = new Promise<{ status: number; body: unknown }>(resolve => { finish = resolve; });
        const next = waitsOf(name("waits.escalation"));
        const clarification = waitIn(name("waits.harness"), "CLARIFICATION");
        const { view, replay } = await openAt(path, WAITS_PATH, {
          [WAITS_READ]: page(waitsOf(name("waits.harness")), "page-2"),
          [`${WAITS_READ}&cursor=page-2`]: () => delayed,
          [`${WAITS_READ}&kind=CLARIFICATION`]: page([clarification])
        });
        const load = buttonIn(view.root, "Load more");
        await act(async () => { load.props.onClick(); load.props.onClick(); });
        assert.equal(replay.sent.filter(call => call.url.includes("cursor=page-2")).length, 1);
        const box = view.root.find(node => node.type === "label" && textIn(node).trim() === "CLARIFICATION").findByType("input");
        await act(async () => { box.props.onChange({ target: { checked: true } }); });
        await settle();
        await act(async () => { finish(fails ? { status: 503, body: { message: "old page failed" } } : { status: 200, body: { items: next, nextCursor: null } }); });
        await settle();
        itemOf(view, clarification);
        assert.equal(view.root.findAll(node => node.type === "li").length, 1);
        assert.ok(!textOf(view).includes("old page failed"));
        await act(async () => { view.unmount(); });
      }
    });

    it("shows an approval's tool arguments only when asked, and says when it is no longer pending (decided derived)", async () => {
      const wait = waitIn(name("waits.pending"), "APPROVAL");
      const shown = await openAt(path, WAITS_PATH, { [WAITS_READ]: answer(name("waits.pending")) });
      assert.ok(!textOf(shown.view).includes("air-gap status"));
      await press(buttonIn(itemOf(shown.view, wait), "Show the tool's arguments"));
      assert.equal(shown.replay.sent.at(-1)?.url, "https://foundry.test/management/approvals?status=PENDING&limit=500");
      assert.ok(textIn(itemOf(shown.view, wait)).includes(`Arguments of air.lookup (approval ${String(wait.summary.approvalId)}, PENDING):`));
      assert.ok(textIn(itemOf(shown.view, wait)).includes("air-gap status"));
      await act(async () => { shown.view.unmount(); });
      // Derived: the approval was decided between the list and the read, so Foundry's pending approvals no longer hold it.
      const gone = await openAt(path, WAITS_PATH, { [WAITS_READ]: answer(name("waits.pending")),
        "GET /management/approvals?status=PENDING&limit=500": { status: 200, body: [] } });
      await press(buttonIn(itemOf(gone.view, wait), "Show the tool's arguments"));
      assert.ok(textIn(itemOf(gone.view, wait)).includes("This approval is no longer PENDING."), textIn(itemOf(gone.view, wait)));
      await act(async () => { gone.view.unmount(); });
    });

    it("carries out the derived waits Foundry cannot be made to list: an agent clarification, a consumed grant, a SIGNAL, an unknown route", async () => {
      const agentWait = waitIn(name("waits.pending"), "APPROVAL");
      const compositionWait = waitIn(name("waits.escalation"), "TASK_ESCALATION");
      const context = path === "slice2:open" ? { context: { tenantId: TENANT, userId: USER } } : {};
      /** Renders one derived wait alone in the list, with the recorded answers its route is given. */
      const alone = (wait: FoundryWait) => openAt(path, WAITS_PATH, {
        [WAITS_READ]: page([wait]),
        "POST /management/agents/resume": answer(name("cancelAgent")),
        "POST /management/agents/recover": answer(name("cancelAgent")),
        "POST /compositions/resume": answer(name("resumeComposition.retry"))
      });

      const clarification = derivedWait(agentWait, { kind: "CLARIFICATION", summary: { agentRef: agentWait.summary.agentRef }, route: "/management/agents/resume", decisions: ["RESUME"] });
      let shown = await alone(clarification);
      await press(buttonIn(itemOf(shown.view, clarification), "RESUME"));
      assert.deepEqual(posted(shown.replay, "/management/agents/resume"), [{ runId: clarification.runId, signal: {} }]);
      await act(async () => { shown.view.unmount(); });

      const consumed = derivedWait(agentWait, { route: "/management/agents/recover", decisions: ["RECOVER"] });
      shown = await alone(consumed);
      await press(buttonIn(itemOf(shown.view, consumed), "RECOVER"));
      assert.deepEqual(posted(shown.replay, "/management/agents/recover"), [{ runId: consumed.runId }]);
      const recovered = recordedBody<{ runId: string; status: string }>(name("cancelAgent"));
      assert.ok(textOf(shown.view).includes(`RECOVER sent for the APPROVAL wait of run ${consumed.runId}: run ${recovered.runId} is now ${recovered.status}.`));
      await act(async () => { shown.view.unmount(); });

      const signal = derivedWait(compositionWait, { kind: "SIGNAL", summary: {}, route: "/compositions/resume", decisions: [] });
      shown = await alone(signal);
      await press(buttonIn(itemOf(shown.view, signal), "Resume with signal"));
      assert.ok(textIn(itemOf(shown.view, signal)).includes("Write the signal as a JSON object first."));
      assert.equal(posted(shown.replay, "/compositions/resume").length, 0);
      await writeSignal(itemOf(shown.view, signal), JSON.stringify({ go: true }));
      await press(buttonIn(itemOf(shown.view, signal), "Resume with signal"));
      assert.deepEqual(posted(shown.replay, "/compositions/resume"), [{ runId: signal.runId, signal: { go: true }, ...context }]);
      await act(async () => { shown.view.unmount(); });

      const elsewhere = derivedWait(compositionWait, { route: "/management/elsewhere", decisions: ["FAIL"] });
      shown = await alone(elsewhere);
      assert.ok(textIn(itemOf(shown.view, elsewhere)).includes("This Console cannot resolve waits at /management/elsewhere yet."));
      assert.deepEqual(decisionButtons(itemOf(shown.view, elsewhere)), []);
      await act(async () => { shown.view.unmount(); });
    });
  });
}

for (const path of PATHS) {
  describe(`harness approval grants (LLD 13.4, ${path})`, () => {
    const name = (rest: string) => `${path}.${rest}`;
    const list = name("waits.harness");
    const wait = () => waitIn(list, "APPROVAL", "/management/harness/approve");

    it("approves, then resumes at once with the one-time token Foundry answered", async () => {
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: inTurn(list, name("waits.harnessGranted")),
        "POST /management/harness/approve": answer(name("approveHarness")),
        "POST /management/harness/resume": answer(name("resumeHarness.approval"))
      });
      await press(buttonIn(itemOf(view, wait()), "Approve and resume"));
      assert.deepEqual(posted(replay, "/management/harness/approve"), [recordedRequest(name("approveHarness"))]);
      const token = (recorded(name("approveHarness")).body as FoundryHarnessGrant).approvalToken;
      const sent = posted(replay, "/management/harness/resume") as { runId: string; signal: Record<string, unknown> }[];
      assert.equal(sent.length, 1);
      assert.match(String(sent[0]!.signal.signalId), UUID);
      const expected = recordedRequest(name("resumeHarness.approval"));
      assert.deepEqual({ ...sent[0], signal: { ...sent[0]!.signal, signalId: "?" } }, { ...expected, signal: { ...(expected.signal as object), signalId: "?" } });
      assert.equal(sent[0]!.signal.approvalToken, token);
      assert.ok(textOf(view).includes(`Approve and resume sent for the APPROVAL wait of run ${wait().runId}: run ${wait().runId} is now COMPLETED.`));
      await act(async () => { view.unmount(); });
    });

    it("keeps the grant when the resume fails, and retries the resume with it without approving again", async () => {
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: answer(list),
        "POST /management/harness/approve": answer(name("approveHarness")),
        "POST /management/harness/resume": index => {
          if (index === 0) throw new TypeError("fetch failed");
          return answer(name("resumeHarness.approval")) as { status: number; body: unknown };
        }
      });
      await press(buttonIn(itemOf(view, wait()), "Approve and resume"));
      assert.match(textIn(itemOf(view, wait())), /The decision failed: /);
      assert.deepEqual(decisionButtons(itemOf(view, wait())), ["Resume with the granted approval"]);
      await press(buttonIn(itemOf(view, wait()), "Resume with the granted approval"));
      assert.equal(posted(replay, "/management/harness/approve").length, 1, "approved once");
      const tokens = (posted(replay, "/management/harness/resume") as { signal: Record<string, unknown> }[]).map(sent => sent.signal.approvalToken);
      const token = (recorded(name("approveHarness")).body as FoundryHarnessGrant).approvalToken;
      assert.deepEqual(tokens, [token, token]);
      assert.ok(textOf(view).includes(`Resume with the granted approval sent for the APPROVAL wait of run ${wait().runId}: run ${wait().runId} is now COMPLETED.`));
      await act(async () => { view.unmount(); });
    });
  });
}

for (const path of PATHS) {
  describe(`run screens from stored events (LLD 13.5, ${path})`, () => {
    const name = (rest: string) => `${path}.${rest}`;

    it("shows a run waiting for approval: OPEN, the waits link, the approval step and the events", async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const runId = recordedRunId(name("agentRun.waiting"));
      const { view } = await openAt(path, runPath("agent", runId));
      const text = textOf(view);
      assert.match(text, /Status: WAITING/);
      assert.ok(text.includes("This run waits. Its decisions are on the waits screen ."));
      assert.ok(view.root.findAll(node => node.type === "a" && node.props.href === WAITS_PATH).length > 0);
      assert.ok(text.includes("History from stored events. The run is still in progress: its history is not complete yet."));
      assert.ok(text.includes("Tool step: waiting for approval of air.lookup. Tool calls: 0, failed: 0."), text);
      assert.ok(text.includes("Events (5)"));
      await act(async () => { view.unmount(); });
    });

    it("shows a completed run: COMPLETE, no open step, its call counted", async () => {
      const runId = recordedRunId(name("agentRun.completed"));
      const { view } = await openAt(path, runPath("agent", runId), {
        [`GET /management/agents/runs/${runId}`]: answer(name("agentRun.completed")),
        [`GET /management/agents/runs/${runId}/events?limit=200`]: answer(name("agentHistory.completed"))
      });
      const text = textOf(view);
      assert.match(text, /Status: COMPLETED/);
      assert.ok(text.includes("History from stored events. Every event of this run is stored."));
      assert.ok(text.includes("No tool step is open. Tool calls: 1, failed: 0."));
      assert.ok(text.includes("Events (10)"));
      assert.ok(!text.includes("This run waits."));
      await act(async () => { view.unmount(); });
    });

    it("shows a recovered composition run OPEN with its RECOVERY gap, and the abandoned one INCOMPLETE", async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const runId = recordedRunId(name("compositionHistory.recovered"));
      const recovered = await openAt(path, runPath("composition", runId));
      let text = textOf(recovered.view);
      assert.match(text, /Status: WAITING/);
      assert.ok(text.includes("History from stored events. The run is still in progress: its history is not complete yet."));
      assert.ok(text.includes("1 unknown 0 RECOVERY: The run was continued after a restart or by another process, so this stretch was not counted."));
      await act(async () => { recovered.view.unmount(); });
      const abandoned = await openAt(path, runPath("composition", runId), {
        [`GET /management/compositions/runs/${runId}/events?limit=200`]: answer(name("compositionHistory.abandoned"))
      });
      text = textOf(abandoned.view);
      assert.match(text, /Status: FAILED/);
      const alert = abandoned.view.root.findAll(node => node.props.role === "alert").map(node => textIn(node));
      assert.ok(alert.some(words => words.includes("History from stored events. Some events of this run are missing or cannot be shown to be stored.")));
      assert.ok(text.includes("RECOVERY: The run was continued after a restart"));
      await act(async () => { abandoned.view.unmount(); });
    });

    it("shows a composition run whose escalation was failed by decision COMPLETE, with each activation's child run", async () => {
      const recordedHistory = recordedBody<FoundryEventHistory<FoundryCompositionRunSummary>>(name("compositionHistory.failedByDecision"));
      const runId = recordedRunId(name("compositionHistory.failedByDecision"));
      const { view } = await openAt(path, runPath("composition", runId), {
        [`GET /management/compositions/runs/${runId}/events?limit=200`]: answer(name("compositionHistory.failedByDecision"))
      });
      const text = textOf(view);
      assert.match(text, /Status: FAILED/);
      assert.ok(text.includes("Error TASK_FAILED_BY_DECISION"));
      assert.ok(text.includes("History from stored events. Every event of this run is stored."));
      assert.ok(text.includes(`Events (${recordedHistory.events.length})`));
      // Each activation's task events name its child run (Foundry LLD 6.3), shown as text in the events table.
      const started = recordedHistory.events.filter(event => event.type === "TASK_CHANGED" && event.data.transition === "COMPOSITION_TASK_STARTED");
      assert.equal(started.length, 2, "the first dispatch and the retry each start the task");
      // Each opens its activation's agent run from the events table (drill-down, LLD 13.5).
      const events = view.root.find(node => node.type === "table" && textIn(node).trim().startsWith("Events"));
      for (const event of started) {
        assert.ok(text.includes(`childRunId ${String(event.data.childRunId)}`), String(event.data.childRunId));
        assert.ok(linksIn(events).includes(runPath("agent", String(event.data.childRunId))), String(event.data.childRunId));
      }
      await act(async () => { view.unmount(); });
    });

    it("follows a supervisor composition run down from stored events: its task's agent run, then that run's worker", async () => {
      const composition = recordedBody<FoundryEventHistory<FoundryCompositionRunSummary>>(name("compositionHistory.supervised"));
      assert.ok(composition.run !== null);
      const lead = composition.run.tasks[0]!.childRunId!;
      const compositionView = await openAt(path, runPath("composition", composition.run.runId));
      const canvas = region(compositionView.view, "Canvas");
      assert.ok(linksIn(canvas).includes(runPath("agent", lead)), "the task opens its agent run");
      assert.ok(textOf(compositionView.view).includes("History from stored events. Every event of this run is stored."));
      await act(async () => { compositionView.view.unmount(); });

      const supervisor = recordedBody<FoundryEventHistory<FoundryAgentRunSummary>>(name("agentHistory.supervisor"));
      const delegation = supervisor.events.find(event => event.type === "DELEGATION_CHANGED")!;
      const workerRun = String(delegation.data.childRunId);
      const { view } = await openAt(path, runPath("agent", lead));
      const workers = region(view, "Workers");
      assert.deepEqual(linksIn(workers), [agentPath("air-agent@1.0.0"), runPath("agent", workerRun)]);
      assert.ok(textIn(workers).includes("COMPLETED (SUCCEEDED)"));
      const events = view.root.find(node => node.type === "table" && textIn(node).trim().startsWith("Events"));
      assert.ok(linksIn(events).includes(runPath("agent", workerRun)), "the events link the worker run");
      assert.ok(linksIn(events).includes(agentPath("air-agent@1.0.0")), "and the worker agent");
      assert.equal(view.root.findAll(node => node.props["aria-label"] === "Worker wait").length, 0, "a finished supervisor waits on nothing");
      await act(async () => { view.unmount(); });

      const worker = await openAt(path, runPath("agent", workerRun));
      assert.match(textOf(worker.view), /Status: COMPLETED/);
      assert.ok(linksIn(region(worker.view, "Run")).includes(agentPath("air-agent@1.0.0")));
      await act(async () => { worker.view.unmount(); });
    });

    it("shows a supervisor waiting on its worker from stored events, then the adopted worker as one row once continued", async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const runId = recordedRunId(name("agentRun.waitingSupervisor"));
      const waiting = await openAt(path, runPath("agent", runId));
      const panel = region(waiting.view, "Worker wait");
      const workerRun = String(waitIn(name("waits.worker"), "WORKER").summary.childRunId);
      assert.ok(linksIn(panel).includes(runPath("agent", workerRun)));
      assert.ok(textIn(panel).includes(WORKER_WAIT_ENDS));
      assert.ok(linksIn(panel).includes(WAITS_PATH));
      assert.deepEqual(linksIn(region(waiting.view, "Workers")), [agentPath("approval-agent@1.0.0"), runPath("agent", workerRun)]);
      assert.ok(textIn(region(waiting.view, "Workers")).includes("COMPLETED (WAITING)"));
      await act(async () => { waiting.view.unmount(); });

      const continued = await openAt(path, runPath("agent", runId), {
        [`GET /management/agents/runs/${runId}`]: answer(name("agentRun.supervisorContinued")),
        [`GET /management/agents/runs/${runId}/events?limit=200`]: answer(name("agentHistory.supervisorContinued"))
      });
      const workers = region(continued.view, "Workers");
      assert.equal(workers.findAll(node => node.type === "tr").length, 2, "a heading and one worker row");
      assert.ok(textIn(workers).includes("COMPLETED (SUCCEEDED)"));
      assert.equal(continued.view.root.findAll(node => node.props["aria-label"] === "Worker wait").length, 0);
      await act(async () => { continued.view.unmount(); });
    });
  });
}

for (const path of ["slice2:lead", "slice2:plain"] as const) {
  describe(`harness worker waits (LLD 13.4, ${path})`, () => {
    const name = (rest: string) => `${path}.${rest}`;

    it("offers exactly the decisions Foundry listed, at each route with its permissions, for every recorded list", async () => {
      await checkEveryList(path);
    });

    it("lists a harness whose child supervisor waits on its worker with only CANCEL at harness/cancel, and both runs linked", async () => {
      const list = name("waits.harnessWorker");
      const wait = waitIn(list, "WORKER");
      assert.equal(wait.runKind, "HARNESS");
      const { view } = await openAt(path, WAITS_PATH, { [WAITS_READ]: answer(list) });
      const item = itemOf(view, wait);
      assert.deepEqual(decisionButtons(item), ["CANCEL"]);
      assert.ok(textIn(item).includes("Resolved at /management/harness/cancel"));
      assert.ok(textIn(item).includes(WORKER_FIRST));
      const links = linksIn(item);
      assert.ok(links.includes(runPath("agent", String(wait.summary.childRunId))), "the child supervisor's run");
      assert.ok(links.includes(runPath("agent", String(wait.summary.workerRunId))), "the worker's run");
      assert.ok(links.includes(agentPath(String(wait.summary.workerRef))), "the worker agent");
      // The worker's own approval is listed as the worker's, an ordinary agent run.
      assert.ok(waitsOf(list).some(own => own.kind === "APPROVAL" && own.runKind === "AGENT" && own.runId === wait.summary.workerRunId));
      await act(async () => { view.unmount(); });
    });

    it("continues the harness at harness/continue-worker once the worker finished; a second continuation finds no wait (404)", async () => {
      const list = name("waits.harnessWorkerFinished");
      const wait = waitIn(list, "WORKER");
      const { view, replay } = await openAt(path, WAITS_PATH, {
        [WAITS_READ]: answer(list),
        "POST /management/harness/continue-worker": inTurn(name("continueHarnessWorker.notFinished"), name("continueHarnessWorker"),
          name("continueHarnessWorker.stale"))
      });
      const item = itemOf(view, wait);
      assert.deepEqual(decisionButtons(item), ["CONTINUE"]);
      assert.ok(textIn(item).includes("with the foundry.harness.resume permission, and foundry.agent.resume, which Foundry also checks."));
      await press(buttonIn(itemOf(view, wait), "CONTINUE"));
      assert.ok(textOf(view).includes(WORKER_NOT_FINISHED_TEXT), "derived order: not finished yet");
      await press(buttonIn(itemOf(view, wait), "CONTINUE"));
      const answered = recordedBody<{ runId: string; status: string }>(name("continueHarnessWorker"));
      assert.ok(textOf(view).includes(`CONTINUE sent for the WORKER wait of run ${wait.runId}: run ${answered.runId} is now ${answered.status}.`));
      await press(buttonIn(itemOf(view, wait), "CONTINUE"));
      assert.ok(textOf(view).includes(ALREADY_RESOLVED), "a harness that no longer waits answers 404 WAIT_NOT_FOUND");
      assert.equal(waitReads(replay), 4);
      assert.deepEqual(posted(replay, "/management/harness/continue-worker"), [1, 2, 3].map(() => recordedRequest(name("continueHarnessWorker"))));
      await act(async () => { view.unmount(); });
    });
  });
}

describe("waits filter before slice 5 (LLD 13.4, slice4:secured)", () => {
  it("does not offer WORKER to a Foundry that does not run supervisors, which would refuse the kind", async () => {
    const { view } = await openAt("slice4:secured", WAITS_PATH, { [WAITS_READ]: page([]) });
    const kinds = view.root.findAll(node => node.type === "label" && node.findAll(child => child.type === "input").length === 1)
      .map(label => textIn(label).trim());
    assert.ok(kinds.includes("APPROVAL") && !kinds.includes("WORKER"), kinds.join(", "));
    await act(async () => { view.unmount(); });
  });
});

describe("a refused harness continuation (LLD 13.2 and 13.4, slice2:secured)", () => {
  it("names the route's permission and the one Foundry checks underneath it (403 derived: without identity nothing is checked)", async () => {
    const continued = waitIn("slice2:secured.waits.harnessChildApproved", "APPROVAL", "/management/harness/continue-tool");
    const { view } = await openAt("slice2:secured", WAITS_PATH, {
      [WAITS_READ]: answer("slice2:secured.waits.harnessChildApproved"),
      "POST /management/harness/continue-tool": { status: 403, body: recorded("secured.forbidden").body }
    });
    await press(buttonIn(itemOf(view, continued), "CONTINUE"));
    assert.ok(textIn(itemOf(view, continued)).includes("Foundry refused the decision: Not permitted: this needs the foundry.harness.resume permission, and foundry.agent.resume, which Foundry also checks"));
    await act(async () => { view.unmount(); });
  });
});

describe("run screens: gaps, expiry and checkpoints (LLD 13.3 and 13.5)", () => {
  it("names the TRUNCATED and APPEND_FAILED gaps in words (details derived)", async () => {
    const runId = recordedRunId("slice2:secured.agentRun.completed");
    const history = recordedBody<FoundryEventHistory<FoundryAgentRunSummary>>("slice2:secured.agentHistory.completed");
    const gapped = { ...history, completeness: "INCOMPLETE", details: [
      { epoch: 7, counted: 2, stored: 1, reason: "APPEND_FAILED" }, { epoch: null, counted: 12, stored: 10, reason: "TRUNCATED" }] };
    const { view } = await openAt("slice2:secured", runPath("agent", runId), {
      [`GET /management/agents/runs/${runId}`]: answer("slice2:secured.agentRun.completed"),
      [`GET /management/agents/runs/${runId}/events?limit=200`]: { status: 200, body: gapped }
    });
    const text = textOf(view);
    assert.ok(text.includes("7 2 1 APPEND_FAILED: Foundry could not store some events; the run itself was not affected."));
    assert.ok(text.includes("the whole run 12 10 TRUNCATED: Foundry stopped storing this run's events at its per-run limit."));
    await act(async () => { view.unmount(); });
  });

  it("says a composition run's checkpoints could not be read, and stops refreshing (run null derived)", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const runId = recordedRunId("slice2:secured.compositionHistory.recovered");
    const history = recordedBody<FoundryEventHistory<FoundryCompositionRunSummary>>("slice2:secured.compositionHistory.recovered");
    const unpaired = { ...history, run: null, completeness: "INCOMPLETE",
      details: [{ epoch: null, counted: null, stored: history.events.length, reason: "CHECKPOINT_HISTORY_UNAVAILABLE" }] };
    const { view, replay } = await openAt("slice2:secured", runPath("composition", runId), {
      [`GET /management/compositions/runs/${runId}/events?limit=200`]: { status: 200, body: unpaired }
    });
    const text = textOf(view);
    assert.ok(text.includes("The run's checkpoints could not be read, so its composition cannot be drawn."));
    assert.ok(text.includes("CHECKPOINT_HISTORY_UNAVAILABLE: Foundry could not read the run's checkpoints, so nothing can be reconciled."));
    assert.ok(text.includes(`Events (${history.events.length})`));
    const reads = replay.sent.length;
    await act(async () => { mock.timers.tick(60_000); });
    await settle();
    assert.equal(replay.sent.length, reads, "no refresh of a run whose status is unknown");
    await act(async () => { view.unmount(); });
  });

  it("shows an agent run whose events retention removed, with the run itself (410 derived)", async () => {
    const runId = recordedRunId("slice2:secured.agentRun.completed");
    const { view } = await openAt("slice2:secured", runPath("agent", runId), {
      [`GET /management/agents/runs/${runId}`]: answer("slice2:secured.agentRun.completed"),
      [`GET /management/agents/runs/${runId}/events?limit=200`]: { status: 410, body: { error: "HISTORY_EXPIRED: the run's events were removed by retention", code: "HISTORY_EXPIRED" } }
    });
    const text = textOf(view);
    assert.ok(text.includes("This run's events were removed by retention (HISTORY_EXPIRED); the run itself is still shown."));
    assert.match(text, /Status: COMPLETED/);
    assert.ok(!text.includes("Events ("));
    await act(async () => { view.unmount(); });
  });

  it("shows only the expiry of a composition run whose events retention removed (410 derived)", async () => {
    const runId = recordedRunId("slice2:secured.compositionHistory.completed");
    const { view } = await openAt("slice2:secured", runPath("composition", runId), {
      [`GET /management/compositions/runs/${runId}/events?limit=200`]: { status: 410, body: { error: "HISTORY_EXPIRED: the run's events were removed by retention", code: "HISTORY_EXPIRED" } }
    });
    const text = textOf(view);
    assert.ok(text.includes("This run's events were removed by retention (HISTORY_EXPIRED)."));
    assert.ok(!text.includes("the run itself"));
    assert.ok(!text.includes("Status:"));
    await act(async () => { view.unmount(); });
  });

  it("shows a composition run that adopted its child's approved tool COMPLETE", async () => {
    const runId = recordedRunId("slice2:secured.compositionHistory.completed");
    const { view } = await openAt("slice2:secured", runPath("composition", runId));
    const text = textOf(view);
    assert.match(text, /Status: COMPLETED/);
    assert.ok(text.includes("History from stored events. Every event of this run is stored."));
    await act(async () => { view.unmount(); });
  });

  it("keeps wave 1's checkpoint note on a Foundry without an event store, with no stored-event activity", async () => {
    const runId = recordedRunId("slice2:plain.agentRun");
    const { view } = await openAt("slice2:plain", runPath("agent", runId));
    const text = textOf(view);
    assert.ok(text.includes(CHECKPOINT_NOTE));
    assert.ok(!text.includes("History from stored events"));
    assert.ok(!text.includes("Tool calls:"));
    assert.match(text, /Status: COMPLETED/);
    await act(async () => { view.unmount(); });
  });
});
