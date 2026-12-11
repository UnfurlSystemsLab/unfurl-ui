import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  FOUNDRY_WAIT_KINDS,
  FoundryApiError,
  MAX_APPROVALS_PAGE,
  permissionsUnderneath,
  servedWaitKinds,
  type FoundryApproval,
  type FoundryHarnessGrant,
  type FoundryWait
} from "@unfurl/foundry-client";
import { useFoundrySession } from "../FoundryContext.js";
import { useLoad } from "../hooks.js";
import { FailureNotice, When } from "../parts.js";
import { CONFIGURATOR_PATH, agentPath, runPath } from "../paths.js";
import { DecisionNotSentError, carryOutDecision, waitActions, type WaitAction } from "../waitResolutions.js";

/** The page size the waits screen reads (Foundry serves up to 200). */
export const WAITS_PAGE_SIZE = 50;

/**
 * The words above the list when a decision met a wait someone else had already resolved (LLD 13.4): `409
 * WAIT_ALREADY_RESOLVED`, `404 WAIT_NOT_FOUND` (a harness no longer waiting), or `409 CONFLICT` from approvals/resolve.
 */
export const ALREADY_RESOLVED = "Someone else resolved this wait first.";

/** The words above the list when a supervisor was continued before its worker finished (`409 WORKER_NOT_FINISHED`, LLD 13.4). */
export const WORKER_NOT_FINISHED_TEXT = "The worker run has not finished, so its supervisor cannot be continued yet.";

/** The words on a worker wait while its worker runs or waits, so Foundry offers only CANCEL (LLD 13.4). */
export const WORKER_FIRST = "The worker run has its own wait, listed separately: resolve that first. Once the worker finishes, this wait offers CONTINUE.";

/** The words on a wait whose takeover Foundry could not write (`409 FENCE_UNAVAILABLE`, LLD 13.4). */
export const FENCE_UNAVAILABLE_TEXT = "Foundry could not write the takeover (FENCE_UNAVAILABLE), so nothing changed and the wait is still open. Try RETAKE again later.";

/**
 * The words before a failed decision's reason (LLD 13.4): Foundry's refusal, the Console's own refusal before anything was
 * sent, or a failure that may have reached Foundry (no answer, a timeout), which reading the list again settles.
 */
export function failureAction(error: unknown): string {
  if (error instanceof FoundryApiError) return "Foundry refused the decision";
  if (error instanceof DecisionNotSentError) return "The decision was not sent";
  return "The decision failed";
}

/** The summary identifiers in the order the screen shows them; any other identifier Foundry gives follows, by its name. */
const SUMMARY_ORDER = ["agentRef", "compositionRef", "phaseId", "toolName", "toolCallId", "approvalId", "taskId", "taskIds", "childRunId",
  "childStatus", "workerRef", "workerRunId", "workerStatus", "errorCode", "turn"];

/** The readable name of each summary identifier. */
const SUMMARY_NAMES: Readonly<Record<string, string>> = {
  agentRef: "agent", compositionRef: "composition", phaseId: "phase", toolName: "tool", toolCallId: "tool call", approvalId: "approval",
  taskId: "task", taskIds: "tasks", childRunId: "child run", childStatus: "child status", workerRef: "worker", workerRunId: "worker run",
  workerStatus: "worker status", errorCode: "error", turn: "turn"
};

/**
 * The worker run a `WORKER` wait waits on (Foundry LLD 9.2): an agent's is its `childRunId`; a harness's `childRunId` is its
 * child supervisor, and the worker is `workerRunId`. Undefined for any other wait, or when Foundry did not list it.
 */
export function workerRunOf(wait: FoundryWait): string | undefined {
  if (wait.kind !== "WORKER") return undefined;
  const value = wait.summary[wait.runKind === "HARNESS" ? "workerRunId" : "childRunId"];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The list as read so far: its items, the next page's cursor, and a failure of the last read. */
type ListState = {
  readonly state: "loading" | "loaded" | "failed";
  readonly items: readonly FoundryWait[];
  readonly nextCursor: string | null;
  readonly error?: unknown;
  readonly loadingMore: boolean;
};

/** What happened to one item's last decision, shown on that item until the list is read again. */
type ItemMessage = { readonly kind: "fence"; readonly reason: string | undefined } | { readonly kind: "failed"; readonly error: unknown };

/**
 * The Console's waits screen (LLD 13.4): every open wait of the tenant, filtered by the kinds this Foundry serves, each with
 * exactly the decisions Foundry lists for it now, carried out on the route Foundry names (Strategy: `waitResolutions`). A
 * decision that succeeds, or meets a wait someone else resolved or a worker not finished yet, reads the list again; one
 * Foundry refuses stays on its item in Foundry's words. Harness approval tokens are kept in this page's memory only.
 */
export function WaitsScreen() {
  const { client, tenantId } = useFoundrySession();
  // The filter offers the kinds the profile says this Foundry serves; while it cannot be read, every kind, and Foundry's
  // answer to the filter decides.
  const profile = useLoad(`profile:${tenantId}`, () => client.profile());
  const offeredKinds = profile.state === "loaded" ? servedWaitKinds(profile.value) : FOUNDRY_WAIT_KINDS;
  const [kinds, setKinds] = useState<readonly string[]>([]);
  const [generation, setGeneration] = useState(0);
  const [list, setList] = useState<ListState>({ state: "loading", items: [], nextCursor: null, loadingMore: false });
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [messages, setMessages] = useState<ReadonlyMap<string, ItemMessage>>(new Map());
  const grants = useRef(new Map<string, FoundryHarnessGrant>());
  const [, setGrantCount] = useState(0);
  const kindKey = kinds.join(",");
  const listVersion = useRef(0);
  const morePending = useRef(false);

  // Reads the first page again whenever the filter changes or a decision asks for it; a late answer for an older read is dropped.
  useEffect(() => {
    const version = ++listVersion.current;
    morePending.current = false;
    setList(previous => ({ ...previous, state: "loading", loadingMore: false }));
    client.waits({ limit: WAITS_PAGE_SIZE, ...(kinds.length > 0 ? { kind: kinds } : {}) }).then(
      page => { if (version === listVersion.current) { setList({ state: "loaded", items: page.items, nextCursor: page.nextCursor, loadingMore: false }); setMessages(new Map()); } },
      error => { if (version === listVersion.current) setList({ state: "failed", items: [], nextCursor: null, error, loadingMore: false }); });
    return () => { listVersion.current++; };
    // The filter and the generation name the read; the client is the session's and does not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kindKey, generation, tenantId]);

  /** Iterator: appends one next page only to the filter/refresh that requested it; stale answers and failures are dropped. */
  const loadMore = () => {
    if (list.state !== "loaded" || list.nextCursor === null || morePending.current) return;
    const cursor = list.nextCursor;
    const version = listVersion.current;
    morePending.current = true;
    setList(previous => ({ ...previous, loadingMore: true }));
    client.waits({ limit: WAITS_PAGE_SIZE, cursor, ...(kinds.length > 0 ? { kind: kinds } : {}) }).then(
      page => {
        if (version !== listVersion.current) return;
        morePending.current = false;
        setList(previous => ({ state: "loaded", items: [...previous.items, ...page.items], nextCursor: page.nextCursor, loadingMore: false }));
      },
      error => {
        if (version !== listVersion.current) return;
        morePending.current = false;
        setList(previous => ({ ...previous, loadingMore: false, error }));
      });
  };

  /** Carries out one decision of one wait, then reads the list again or keeps the item's refusal. */
  const decide = async (wait: FoundryWait, action: WaitAction, signal: Readonly<Record<string, unknown>>) => {
    setBusy(wait.waitId);
    setNotice(undefined);
    setMessages(previous => { const next = new Map(previous); next.delete(wait.waitId); return next; });
    try {
      const outcome = await carryOutDecision({ client, wait, decision: action.decision, signal, grants: grants.current,
        keepGrant: (waitId, grant) => { grants.current.set(waitId, grant); setGrantCount(count => count + 1); } });
      setNotice(`${action.label} sent for the ${wait.kind} wait of run ${wait.runId}: ${outcome.subject} is now ${outcome.status}.`);
      setGeneration(value => value + 1);
    } catch (error) {
      if (error instanceof FoundryApiError && ((error.status === 409
          && (error.code === "WAIT_ALREADY_RESOLVED" || (error.operation === "resolveApproval" && error.code === "CONFLICT")))
          || (error.status === 404 && error.code === "WAIT_NOT_FOUND"))) {
        setNotice(ALREADY_RESOLVED);
        setGeneration(value => value + 1);
      } else if (error instanceof FoundryApiError && error.status === 409 && error.code === "WORKER_NOT_FINISHED") {
        setNotice(WORKER_NOT_FINISHED_TEXT);
        setGeneration(value => value + 1);
      } else if (error instanceof FoundryApiError && error.status === 409 && error.code === "FENCE_UNAVAILABLE") {
        setMessages(previous => new Map(previous).set(wait.waitId, { kind: "fence", reason: error.reason }));
      } else {
        setMessages(previous => new Map(previous).set(wait.waitId, { kind: "failed", error }));
      }
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div className="foundry-page">
      <header className="foundry-header">
        <p><Link to={CONFIGURATOR_PATH}>Configurator</Link></p>
        <h1>Open waits</h1>
      </header>
      <fieldset className="foundry-panel foundry-wait-filter">
        <legend>Kinds (none chosen lists every kind)</legend>
        {offeredKinds.map(kind => (
          <label key={kind}>
            <input type="checkbox" checked={kinds.includes(kind)}
              onChange={event => setKinds(previous => event.target.checked ? [...previous, kind] : previous.filter(item => item !== kind))} />
            {kind}
          </label>
        ))}
      </fieldset>
      {notice && <p className="foundry-status" role="status">{notice}</p>}
      {list.state === "loading" && <p>Loading the waits…</p>}
      {list.state === "failed" && <FailureNotice error={list.error} action="The waits could not be read" />}
      {list.state === "loaded" && list.items.length === 0 && <p className="foundry-note">No wait is open{kinds.length > 0 ? " of these kinds" : ""}.</p>}
      {list.state === "loaded" && list.items.length > 0 && (
        <ul className="foundry-wait-list">
          {list.items.map(wait => (
            <WaitItem key={wait.waitId} wait={wait} busy={busy === wait.waitId} anyBusy={busy !== undefined}
              grants={grants.current} message={messages.get(wait.waitId)} onDecide={decide} />
          ))}
        </ul>
      )}
      {list.state === "loaded" && list.error !== undefined && <FailureNotice error={list.error} action="The next page could not be read" />}
      {list.state === "loaded" && list.nextCursor !== null && (
        <button type="button" onClick={loadMore} disabled={list.loadingMore}>{list.loadingMore ? "Loading…" : "Load more"}</button>
      )}
    </div>
  );
}

/** One wait: its kind, run, time, identifiers and permission, its actions, and the message of its last decision. */
function WaitItem({ wait, busy, anyBusy, grants, message, onDecide }: {
  readonly wait: FoundryWait; readonly busy: boolean; readonly anyBusy: boolean; readonly grants: ReadonlyMap<string, FoundryHarnessGrant>;
  readonly message: ItemMessage | undefined;
  readonly onDecide: (wait: FoundryWait, action: WaitAction, signal: Readonly<Record<string, unknown>>) => Promise<void>;
}) {
  const { actions, unsupported } = waitActions(wait, grants);
  const takesSignal = actions.some(action => action.signal !== "none" && action.unavailable === undefined);
  const [signalText, setSignalText] = useState("");
  const [signalError, setSignalError] = useState<string>();
  const [confirming, setConfirming] = useState<WaitAction>();

  /** Reads the person's JSON signal: empty is `{}`, a required one must be written, and only an object is accepted. */
  const readSignal = (action: WaitAction): Readonly<Record<string, unknown>> | undefined => {
    if (action.signal === "none") return {};
    const trimmed = signalText.trim();
    if (trimmed === "") {
      if (action.signal === "required") { setSignalError("Write the signal as a JSON object first."); return undefined; }
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) { setSignalError("The signal must be a JSON object."); return undefined; }
      return parsed as Record<string, unknown>;
    } catch {
      setSignalError("The signal is not valid JSON.");
      return undefined;
    }
  };

  /** Sends an action, after its warning has been confirmed. */
  const send = (action: WaitAction) => {
    setSignalError(undefined);
    const signal = readSignal(action);
    if (signal === undefined) return;
    setConfirming(undefined);
    void onDecide(wait, action, signal);
  };

  return (
    <li className="foundry-panel foundry-wait" aria-label={`${wait.kind} wait of run ${wait.runId}`}>
      <h2>{wait.kind}</h2>
      <p className="foundry-meta">
        {wait.runKind === "HARNESS" ? <>Harness run {wait.runId}</> : <>{wait.runKind === "AGENT" ? "Agent" : "Composition"} run{" "}
          <Link to={runPath(wait.runKind === "AGENT" ? "agent" : "composition", wait.runId)}>{wait.runId}</Link></>}.
        Open since <When at={wait.openedAt} />. Wait {wait.waitRef}.
      </p>
      <SummaryList wait={wait} />
      <p className="foundry-meta">
        Resolved at {wait.resolution.route}, with the {wait.resolution.permission} permission
        {permissionsUnderneath(wait.resolution.route).map(permission => `, and ${permission}, which Foundry also checks`).join("")}.
      </p>
      {unsupported && <p className="foundry-note" role="note">{unsupported}</p>}
      {actions.filter(action => action.unavailable !== undefined).map(action => (
        <p key={`unavailable:${action.decision}`} className="foundry-note" role="note">{action.decision}: {action.unavailable}</p>
      ))}
      {wait.kind === "WORKER" && !wait.resolution.decisions.includes("CONTINUE") && (
        <p className="foundry-note" role="note">{WORKER_FIRST}
          {workerRunOf(wait) !== undefined && <> <Link to={runPath("agent", workerRunOf(wait) as string)}>Open the worker run</Link>.</>}
        </p>
      )}
      {actions.filter(action => action.note !== undefined).map(action => (
        <p key={`note:${action.decision}`} className="foundry-note">{action.decision}: {action.note}
          {typeof wait.summary.childRunId === "string" && <> <Link to={runPath("agent", wait.summary.childRunId)}>Open the child run</Link>.</>}
        </p>
      ))}
      {takesSignal && (
        <label className="foundry-field">Signal (a JSON object; empty sends {"{}"} unless one is required)
          <textarea value={signalText} disabled={busy} onChange={event => setSignalText(event.target.value)} rows={3} />
        </label>
      )}
      {signalError && <p className="foundry-error" role="alert">{signalError}</p>}
      {confirming ? (
        <div className="foundry-confirm" role="alertdialog" aria-label={`Confirm ${confirming.decision}`}>
          <p className="foundry-error">{confirming.warning}</p>
          <button type="button" disabled={anyBusy} onClick={() => send(confirming)}>Confirm {confirming.label}</button>
          <button type="button" onClick={() => setConfirming(undefined)}>Keep waiting</button>
        </div>
      ) : (
        <div className="foundry-actions">
          {actions.filter(action => action.unavailable === undefined).map(action => (
            <button key={action.decision} type="button" disabled={anyBusy}
              onClick={() => action.warning ? setConfirming(action) : send(action)}>{busy ? `${action.label}…` : action.label}</button>
          ))}
        </div>
      )}
      {message?.kind === "fence" && <>
        <p className="foundry-error" role="alert">{FENCE_UNAVAILABLE_TEXT}</p>
        {message.reason && <p className="foundry-meta">Foundry: {message.reason}</p>}
      </>}
      {message?.kind === "failed" && <FailureNotice error={message.error} action={failureAction(message.error)} />}
      <ApprovalArguments wait={wait} />
    </li>
  );
}

/**
 * The wait's identifiers by name, in a stable order; never tool arguments or content (Foundry gives none here). Run
 * identifiers link their agent run, and a worker's agent links its agent.
 */
function SummaryList({ wait }: { readonly wait: FoundryWait }) {
  const keys = [...SUMMARY_ORDER.filter(key => key in wait.summary), ...Object.keys(wait.summary).filter(key => !SUMMARY_ORDER.includes(key))];
  if (keys.length === 0) return null;
  return (
    <dl className="foundry-summary">
      {keys.map(key => {
        const value = wait.summary[key];
        const shown = Array.isArray(value) ? value.join(", ") : typeof value === "string" ? value : JSON.stringify(value);
        const linked = typeof value !== "string" || value === "" ? shown
          : key === "childRunId" || key === "workerRunId" ? <Link to={runPath("agent", value)}>{value}</Link>
          : key === "workerRef" ? <Link to={agentPath(value)}>{value}</Link> : shown;
        return <div key={key}><dt>{SUMMARY_NAMES[key] ?? key}</dt><dd>{linked}</dd></div>;
      })}
    </dl>
  );
}

/** The approval status whose listing holds this wait's approval: pending while it is decided, approved while it is continued. */
function approvalStatus(wait: FoundryWait): "PENDING" | "APPROVED" | undefined {
  if (wait.kind !== "APPROVAL" || typeof wait.summary.approvalId !== "string") return undefined;
  if (wait.resolution.decisions.includes("APPROVE")) return "PENDING";
  if (wait.resolution.decisions.includes("CONTINUE")) return "APPROVED";
  return undefined;
}

/**
 * The tool's arguments, read only when the person asks (LLD 13.4): `GET /management/approvals` with the approval's status and
 * Foundry's largest page, searched for this approval. Foundry lists approvals oldest first with no cursor, so a full page
 * without it says so. The arguments are never kept.
 */
function ApprovalArguments({ wait }: { readonly wait: FoundryWait }) {
  const { client } = useFoundrySession();
  const status = approvalStatus(wait);
  const [shown, setShown] = useState<{ readonly state: "loading" } | { readonly state: "found"; readonly approval: FoundryApproval }
    | { readonly state: "missing"; readonly text: string } | { readonly state: "failed"; readonly error: unknown }>();
  if (status === undefined) return null;
  const approvalId = wait.summary.approvalId as string;
  const show = () => {
    setShown({ state: "loading" });
    client.approvals({ status, limit: MAX_APPROVALS_PAGE }).then(approvals => {
      const approval = approvals.find(item => item.approvalId === approvalId);
      if (approval) setShown({ state: "found", approval });
      else setShown({ state: "missing", text: approvals.length >= MAX_APPROVALS_PAGE
        ? `Foundry lists at most ${MAX_APPROVALS_PAGE} approvals, oldest first, and this one is not among them.`
        : `This approval is no longer ${status}.` });
    }, error => setShown({ state: "failed", error }));
  };
  return (
    <div className="foundry-approval-arguments">
      {shown === undefined && <button type="button" onClick={show}>Show the tool's arguments</button>}
      {shown?.state === "loading" && <p>Reading the approval…</p>}
      {shown?.state === "found" && <>
        <p className="foundry-meta">Arguments of {shown.approval.toolName} (approval {shown.approval.approvalId}, {shown.approval.status}):</p>
        <pre>{JSON.stringify(shown.approval.arguments, null, 2)}</pre>
        <button type="button" onClick={() => setShown(undefined)}>Hide the arguments</button>
      </>}
      {shown?.state === "missing" && <p className="foundry-note">{shown.text}</p>}
      {shown?.state === "failed" && <FailureNotice error={shown.error} action="The tool's arguments could not be read" />}
    </div>
  );
}
