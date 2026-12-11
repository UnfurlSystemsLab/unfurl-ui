/**
 * How the Console carries out a wait's decisions (LLD-foundry-configurator-and-console 13.4). Strategy: `WAIT_RESOLUTIONS` holds
 * one strategy per resolution route Foundry names (`resolution.route`), and each builds that route's body from the wait's
 * run, `waitRef` and summary. Foundry decides which decisions a wait takes now and on which route; this module only offers
 * exactly those, and refuses a route it has no strategy for rather than guessing. No React; the client does the requests.
 */
import type { FoundryClient, FoundryHarnessGrant, FoundryWait } from "@unfurl/foundry-client";

/**
 * A decision the Console refuses itself, before anything is sent (LLD 13.4): a signal that sets a key the Console sets, a
 * wait listed without an identifier its route needs, a granted harness approval without its token, a route without a
 * strategy. Its own type lets the screen say the decision was not sent, rather than that Foundry refused it, and keeps it
 * apart from a failure that may have reached Foundry (no answer, a timeout), which is a plain `Error`.
 */
export class DecisionNotSentError extends Error {
  override readonly name = "DecisionNotSentError";
}

/** What a decision needs from the person before it is sent. */
export type SignalInput = "none" | "optional" | "required";

/**
 * One action the Console offers for a wait: the decision it sends, the button's words, whether the person writes a JSON
 * signal, a warning confirmed before anything is sent, a note shown beside it, and, when it cannot be carried out from
 * this page, why (no button is offered then).
 */
export type WaitAction = {
  readonly decision: string;
  readonly label: string;
  readonly signal: SignalInput;
  readonly warning?: string;
  readonly note?: string;
  readonly unavailable?: string;
};

/** What a carried-out decision answered: the run (or approval) and its status now. */
export type WaitOutcome = { readonly subject: string; readonly status: string };

/** The page-memory grants of harness approvals, by wait id: Foundry gives each token once, only to whoever granted it. */
export type HarnessGrants = ReadonlyMap<string, FoundryHarnessGrant>;

/** Everything a strategy needs to carry out one decision. */
export type ResolutionRequest = {
  readonly client: FoundryClient;
  readonly wait: FoundryWait;
  readonly decision: string;
  /** The person's JSON signal (an object), when the action takes one; `{}` when they wrote nothing. */
  readonly signal: Readonly<Record<string, unknown>>;
  readonly grants: HarnessGrants;
  /** Keeps a harness grant in the page's memory, so a failed resume can be retried with it. */
  readonly keepGrant: (waitId: string, grant: FoundryHarnessGrant) => void;
};

/** One route's strategy: the actions it offers for a wait, and how it carries one out. */
type ResolutionStrategy = {
  readonly actions: (wait: FoundryWait, grants: HarnessGrants) => readonly WaitAction[];
  readonly carryOut: (request: ResolutionRequest) => Promise<WaitOutcome>;
};

/** The warning confirmed before `FAIL` on an unknown outcome (LLD 6 and 13.4). */
export const UNKNOWN_OUTCOME_WARNING = "An unreachable original execution may still finish; its result will be recorded but not used.";

/** Why a harness approval granted elsewhere cannot be resumed here (LLD 13.4). */
export const GRANT_ELSEWHERE = "This approval was granted, and Foundry gives its one-time token only to whoever granted it, so this Console cannot resume it.";

/** The signal keys the Console sets on a harness resume; the person's JSON may not set them. */
const HARNESS_CONTROL_KEYS = ["signalId", "waitRef", "kind", "approvalToken"] as const;

/** A summary identifier as text, or an error naming it: a route body is never sent without its identifiers. */
export function summaryText(wait: FoundryWait, key: string): string {
  const value = wait.summary[key];
  if (typeof value !== "string" || value === "") throw new DecisionNotSentError(`Foundry listed this wait without its ${key}, so it cannot be resolved here.`);
  return value;
}

/** One plain action per decision Foundry lists, with the decision as its words. */
function plain(wait: FoundryWait): WaitAction[] {
  return wait.resolution.decisions.map(decision => ({ decision, label: decision, signal: "none" as const }));
}

/** A fresh random signal id for one harness resume attempt (Foundry consumes each id once). */
function signalId(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * Builder: the harness resume signal. The Console names the wait it answers (`signalId`, `waitRef`, `kind`) and the grant's
 * token for an approval; the person's JSON may not set any of those, and is refused before anything is sent.
 */
export function harnessSignal(wait: FoundryWait, payload: Readonly<Record<string, unknown>>, approvalToken?: string): Record<string, unknown> {
  const reserved = HARNESS_CONTROL_KEYS.filter(key => key in payload);
  if (reserved.length > 0) throw new DecisionNotSentError(`The signal may not set ${reserved.join(", ")}: the Console sets ${reserved.length === 1 ? "it" : "them"} for the wait it answers.`);
  return { ...payload, signalId: signalId(), waitRef: wait.waitRef, kind: wait.kind, ...(approvalToken === undefined ? {} : { approvalToken }) };
}

/** The run a resolution answered, as the screen shows it. */
function runOutcome(answer: { readonly runId: string; readonly status: string }): WaitOutcome {
  return { subject: `run ${answer.runId}`, status: answer.status };
}

/**
 * The strategies, keyed by Foundry's resolution route (Foundry LLD 9.2 and 9.3), with the worker-continuation routes of its
 * slice 5 (Foundry LLD 6.4).
 */
export const WAIT_RESOLUTIONS: Readonly<Record<string, ResolutionStrategy>> = {
  // A pending tool approval: the person's decision only; it never runs the tool (the next decision does).
  "/management/approvals/resolve": {
    actions: plain,
    carryOut: async ({ client, wait, decision }) => {
      if (decision !== "APPROVE" && decision !== "DENY") throw new DecisionNotSentError(`approvals/resolve takes APPROVE or DENY, not ${decision}`);
      const answer = await client.resolveApproval(summaryText(wait, "approvalId"), decision);
      return { subject: `approval ${answer.approvalId}`, status: answer.status };
    }
  },
  "/management/agents/continue-tool": {
    actions: plain,
    carryOut: async ({ client, wait }) => runOutcome(await client.continueAgentTool({ runId: wait.runId, phaseId: summaryText(wait, "phaseId"),
      toolCallId: summaryText(wait, "toolCallId"), approvalId: summaryText(wait, "approvalId") }))
  },
  "/management/agents/cancel": { actions: plain, carryOut: async ({ client, wait }) => runOutcome(await client.cancelAgent(wait.runId)) },
  "/management/agents/recover": { actions: plain, carryOut: async ({ client, wait }) => runOutcome(await client.recoverAgent(wait.runId)) },
  // A clarification or escalation: the person's signal, whose meaning is Foundry's.
  "/management/agents/resume": {
    actions: wait => wait.resolution.decisions.map(decision => ({ decision, label: decision, signal: "optional" as const })),
    carryOut: async ({ client, wait, signal }) => runOutcome(await client.resumeAgent(wait.runId, signal))
  },
  // A harness's own approval: approve, then resume at once with the one-time token Foundry answers only here. When this
  // page already holds the grant (the approval went through and the resume did not), it only resumes with it again: a
  // second approval is never sent.
  "/management/harness/approve": {
    actions: (wait, grants) => wait.resolution.decisions.map(decision => ({ decision,
      label: decision !== "APPROVE" ? decision : grants.has(wait.waitId) ? "Resume with the granted approval" : "Approve and resume",
      signal: "optional" as const })),
    carryOut: async ({ client, wait, signal, grants, keepGrant }) => {
      // The signal is checked before the approval, so a refused signal changes nothing.
      harnessSignal(wait, signal);
      let grant = grants.get(wait.waitId);
      if (grant === undefined) {
        grant = await client.approveHarness(wait.runId, wait.waitRef);
        keepGrant(wait.waitId, grant);
      }
      return runOutcome(await client.resumeHarness(wait.runId, harnessSignal(wait, signal, grant.approvalToken)));
    }
  },
  // A harness resume; a granted approval needs the token this page was given when it granted it.
  "/management/harness/resume": {
    actions: (wait, grants) => wait.resolution.decisions.map(decision => {
      if (wait.kind !== "APPROVAL") return { decision, label: decision, signal: "optional" as const };
      return grants.has(wait.waitId)
        ? { decision, label: "Resume with the granted approval", signal: "optional" as const }
        : { decision, label: decision, signal: "none" as const, unavailable: GRANT_ELSEWHERE };
    }),
    carryOut: async ({ client, wait, signal, grants }) => {
      const token = wait.kind === "APPROVAL" ? grants.get(wait.waitId)?.approvalToken : undefined;
      if (wait.kind === "APPROVAL" && token === undefined) throw new DecisionNotSentError(GRANT_ELSEWHERE);
      return runOutcome(await client.resumeHarness(wait.runId, harnessSignal(wait, signal, token)));
    }
  },
  // The harness's waiting child's approved tool, continued inside the harness.
  "/management/harness/continue-tool": {
    actions: plain,
    carryOut: async ({ client, wait }) => runOutcome(await client.continueHarnessTool(wait.runId, { runId: summaryText(wait, "childRunId"),
      phaseId: summaryText(wait, "phaseId"), toolCallId: summaryText(wait, "toolCallId"), approvalId: summaryText(wait, "approvalId") }))
  },
  "/management/harness/cancel": { actions: plain, carryOut: async ({ client, wait }) => runOutcome(await client.cancelHarness(wait.runId)) },
  // A supervisor whose worker run finished: it adopts the worker's outcome, and nothing is sent to the worker again.
  "/management/agents/continue-worker": {
    actions: plain,
    carryOut: async ({ client, wait }) => runOutcome(await client.continueWorker({ runId: wait.runId, phaseId: summaryText(wait, "phaseId"),
      toolCallId: summaryText(wait, "toolCallId") }))
  },
  // A harness whose child supervisor's worker finished: Foundry reads the child's worker wait from the harness itself.
  "/management/harness/continue-worker": { actions: plain, carryOut: async ({ client, wait }) => runOutcome(await client.continueHarnessWorker(wait.runId)) },
  // A composition wait: the typed decision, or the untyped signal for a run from before activations (SIGNAL).
  "/compositions/resume": {
    actions: wait => {
      if (wait.kind === "SIGNAL") return [{ decision: "SIGNAL", label: "Resume with signal", signal: "required" as const }];
      return wait.resolution.decisions.map(decision => ({
        decision, label: decision, signal: "none" as const,
        ...(decision === "FAIL" && wait.kind === "TASK_OUTCOME_UNKNOWN" ? { warning: UNKNOWN_OUTCOME_WARNING } : {}),
        ...(decision === "RESUME" && wait.kind === "TASK_CHILD_WAITING"
          ? { note: "Resolve the child run's own wait first; RESUME then adopts what the child did." } : {})
      }));
    },
    carryOut: async ({ client, wait, decision, signal }) => runOutcome(wait.kind === "SIGNAL"
      ? await client.signalComposition(wait.runId, signal)
      : await client.resolveCompositionWait(wait.runId, wait.waitRef, decision))
  }
};

/**
 * The actions the Console offers for a wait: its route's strategy's, or none with the reason when the Console has no strategy
 * for the route (LLD 13.4).
 */
export function waitActions(wait: FoundryWait, grants: HarnessGrants): { readonly actions: readonly WaitAction[]; readonly unsupported?: string } {
  const strategy = WAIT_RESOLUTIONS[wait.resolution.route];
  if (!strategy) return { actions: [], unsupported: `This Console cannot resolve waits at ${wait.resolution.route} yet.` };
  return { actions: strategy.actions(wait, grants) };
}

/** Carries out one decision through its route's strategy; a route without one is refused before anything is sent. */
export async function carryOutDecision(request: ResolutionRequest): Promise<WaitOutcome> {
  const strategy = WAIT_RESOLUTIONS[request.wait.resolution.route];
  if (!strategy) throw new DecisionNotSentError(`This Console cannot resolve waits at ${request.wait.resolution.route} yet.`);
  return strategy.carryOut(request);
}
