import { Link } from "react-router-dom";
import { foundryErrorMessage, instantToDate, type FoundryHistory, type FoundryInstant, type FoundryStageView } from "@unfurl/foundry-client";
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

/** The note a checkpoint-sourced history carries (LLD 6 and 9.4): per-event detail is not kept in this assembly. */
export function HistorySourceNote({ history }: { readonly history: Pick<FoundryHistory<unknown>, "source" | "completeness"> }) {
  if (history.source === "CHECKPOINT") {
    return (
      <p className="foundry-note" role="note">
        Per-event detail is not kept in this assembly: this run is drawn from its checkpoints.
      </p>
    );
  }
  return <p className="foundry-note" role="note">History from stored events; completeness: {history.completeness ?? "not stated"}.</p>;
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
export function CountersTable({ counters }: { readonly counters: FoundryHistory<unknown>["counters"] }) {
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
export function TimelineTable({ history }: { readonly history: FoundryHistory<unknown> }) {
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
