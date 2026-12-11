import { Link } from "react-router-dom";
import { foundryErrorMessage, instantToDate, type FoundryCheckpointHistory, type FoundryEventHistory, type FoundryHistory,
  type FoundryInstant, type FoundryStageView, type FoundryStoredEvent } from "@unfurl/foundry-client";
import { completenessSentence, eventDataPairs, reasonWords } from "./events.js";
import { agentPath, runPath } from "./paths.js";
import { stageLabel } from "./views.js";

/**
 * Identity banner (LLD 2 and 9.4): shown on every screen exactly when identity is not in the contract, so nobody mistakes a
 * trusted-network deployment for an authenticated one.
 */
export function IdentityBanner({ identity }: { readonly identity: boolean }) {
  if (identity) return null;
  return (
    <p className="foundry-banner" role="status">
      This Foundry is unauthenticated: it trusts the network, and requests name the tenant and user in headers.
    </p>
  );
}

/** A failed call, in Foundry's words; a denial names the permission the route needs. */
export function FailureNotice({ error, action }: { readonly error: unknown; readonly action?: string }) {
  return <p className="foundry-error" role="alert">{action ? `${action}: ` : ""}{foundryErrorMessage(error)}</p>;
}

/**
 * What a history's source says (LLD 6, 9.4 and 13.5): a checkpoint history carries the note that per-event detail is not
 * kept in this assembly; a stored-event history always shows its completeness.
 */
export function HistorySourceNote({ history }: { readonly history: FoundryHistory<unknown> }) {
  if (history.source === "CHECKPOINT") {
    return (
      <p className="foundry-note" role="note">
        Per-event detail is not kept in this assembly: this run is drawn from its checkpoints.
      </p>
    );
  }
  return <CompletenessPanel history={history} />;
}

/**
 * The completeness of a stored-event history (LLD 13.5): `COMPLETE` quietly, `OPEN` as a run still in progress, and
 * `INCOMPLETE` as an alert. Every gap Foundry lists (an `OPEN` run's closed epochs too) is a row with its epoch, counted and
 * stored numbers, and its reason in words.
 */
export function CompletenessPanel({ history }: { readonly history: Pick<FoundryEventHistory<unknown>, "completeness" | "details"> }) {
  const incomplete = history.completeness === "INCOMPLETE";
  return (
    <section className={`foundry-panel foundry-completeness foundry-completeness-${history.completeness.toLowerCase()}`} aria-label="Completeness">
      <p className={incomplete ? "foundry-error" : "foundry-note"} role={incomplete ? "alert" : "note"}>
        History from stored events. {completenessSentence(history.completeness)}
      </p>
      {history.details.length > 0 && (
        <table className="foundry-table">
          <caption>Gaps</caption>
          <thead><tr><th scope="col">Epoch</th><th scope="col">Counted</th><th scope="col">Stored</th><th scope="col">Reason</th></tr></thead>
          <tbody>
            {history.details.map((detail, index) => (
              <tr key={`${detail.epoch ?? "run"}:${index}`}>
                <th scope="row">{detail.epoch === null ? "the whole run" : detail.epoch}</th>
                <td>{detail.counted === null ? "unknown" : detail.counted}</td>
                <td>{detail.stored}</td>
                <td>{detail.reason ? `${detail.reason}: ` : ""}{reasonWords(detail)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/**
 * The notice of a history retention removed (`410 HISTORY_EXPIRED`, LLD 13.3); for an agent the run itself is still shown
 * from its run route.
 */
export function ExpiredHistoryNotice({ runStillShown }: { readonly runStillShown: boolean }) {
  return (
    <p className="foundry-note" role="note">
      This run's events were removed by retention (HISTORY_EXPIRED){runStillShown ? "; the run itself is still shown." : "."}
    </p>
  );
}

/**
 * A stored-event history's events in position order: when, the position, the type and the allow-listed data as `name value`
 * pairs. A task's or worker's run (`childRunId`) links that agent run, and a worker (`workerRef`) its agent (LLD 13.5).
 */
export function EventsTable({ history }: { readonly history: Pick<FoundryEventHistory<unknown>, "events"> }) {
  return (
    <table className="foundry-table">
      <caption>Events ({history.events.length})</caption>
      <thead><tr><th scope="col">When</th><th scope="col">Position</th><th scope="col">Event</th><th scope="col">Detail</th></tr></thead>
      <tbody>
        {history.events.map(event => (
          <tr key={event.id}>
            <td><When at={event.occurredAt} /></td>
            <td>{event.epoch}:{event.index}</td>
            <td>{event.type}</td>
            <td><EventData event={event} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One event's data pairs, separated by commas, with the identifiers that open a run or an agent linked. */
function EventData({ event }: { readonly event: FoundryStoredEvent }) {
  return <>{eventDataPairs(event).map((pair, index) => (
    <span key={pair.key}>{index > 0 ? ", " : ""}{pair.key}{" "}
      {pair.opens === "agent-run" ? <Link to={runPath("agent", pair.value)}>{pair.value}</Link>
        : pair.opens === "agent" ? <Link to={agentPath(pair.value)}>{pair.value}</Link> : pair.value}</span>
  ))}</>;
}

/**
 * The record under a run's picture, by source (LLD 13.5): a checkpoint history's counters and timeline, or a stored-event
 * history's events.
 */
export function HistoryRecord({ history }: { readonly history: FoundryHistory<unknown> }) {
  if (history.source === "EVENTS") return <EventsTable history={history} />;
  return <>
    <CountersTable counters={history.counters} />
    <TimelineTable history={history} />
  </>;
}

/** Every stage with its settings summary and availability, so nothing in the picture is only in the picture. */
export function StageTable({ stages }: { readonly stages: readonly FoundryStageView[] }) {
  return (
    <table className="foundry-table">
      <caption>Stages</caption>
      <thead><tr><th scope="col">Stage</th><th scope="col">Configured</th><th scope="col">Settings</th><th scope="col">Availability</th></tr></thead>
      <tbody>
        {stages.map(stage => (
          <tr key={stage.id}>
            <th scope="row">{stageLabel(stage.id)}</th>
            <td>{stage.configured ? "yes" : "no"}</td>
            <td>{stage.summary}</td>
            <td>{stage.available ? "available" : `unavailable: ${stage.unavailableReason ?? ""}`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A Foundry instant as local date and time, or a dash. */
export function When({ at }: { readonly at: FoundryInstant | null }) {
  const date = instantToDate(at);
  return date ? <time dateTime={date.toISOString()}>{date.toLocaleString()}</time> : <>–</>;
}

/** The run's counters: checkpoints written, external calls by kind, and calls by outcome. */
export function CountersTable({ counters }: { readonly counters: FoundryCheckpointHistory<unknown>["counters"] }) {
  const rows: [string, string][] = [
    ["Checkpoints", String(counters.checkpoints)],
    ...Object.entries(counters.calls).map(([kind, count]): [string, string] => [`${kind} calls`, String(count)]),
    ...Object.entries(counters.callOutcomes).map(([status, count]): [string, string] => [`Calls ${status.toLowerCase()}`, String(count)])
  ];
  return (
    <table className="foundry-table">
      <caption>Counters</caption>
      <tbody>{rows.map(([name, value]) => <tr key={name}><th scope="row">{name}</th><td>{value}</td></tr>)}</tbody>
    </table>
  );
}

/**
 * The run's timeline in time order: checkpoints with their items' statuses, and external calls with their outcome. An agent
 * tool's call whose worker started names the worker and links its run (LLD 12.6).
 */
export function TimelineTable({ history }: { readonly history: FoundryCheckpointHistory<unknown> }) {
  return (
    <table className="foundry-table">
      <caption>Timeline ({history.timeline.length} entries)</caption>
      <thead><tr><th scope="col">When</th><th scope="col">Entry</th><th scope="col">Status</th><th scope="col">Detail</th></tr></thead>
      <tbody>
        {history.timeline.map(entry => entry.type === "CHECKPOINT" ? (
          <tr key={`checkpoint:${entry.sequence}`}>
            <td><When at={entry.at} /></td>
            <td>Checkpoint {entry.sequence}</td>
            <td>{entry.status}</td>
            <td>
              {entry.items.map(item => `${item.id} ${item.status}${item.errorCode ? ` (${item.errorCode})` : ""}`).join(", ")}
              {entry.pendingWait ? `; waiting: ${entry.pendingWait.kind} ${entry.pendingWait.referenceId}` : ""}
            </td>
          </tr>
        ) : (
          <tr key={`call:${entry.callId}`}>
            <td><When at={entry.at} /></td>
            <td>{entry.kind} call</td>
            <td>{entry.status}</td>
            <td>
              {entry.bindingRef}{entry.failureCode ? ` (${entry.failureCode})` : ""}
              {entry.delegation && <>; worker <Link to={agentPath(entry.delegation.workerRef)}>{entry.delegation.workerRef}</Link>,
                run <Link to={runPath("agent", entry.delegation.childRunId)}>{entry.delegation.childRunId}</Link></>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
