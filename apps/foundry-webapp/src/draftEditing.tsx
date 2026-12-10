/**
 * What every draft editor shares (LLD-foundry-configurator-and-console 10.5, 10.6 and 11.4): the save flow that freezes a
 * draft while it is saved and never loses a newer edit, and the words for the validate route's state, the issues and the last
 * save. The agent editor (wave 3) and the composition editor (wave 4) both build on these, so the two behave alike. Nothing
 * here decides whether a draft is valid: that is Foundry's answer alone.
 */
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { FoundryApiError, type FoundryDraftIssue } from "@unfurl/foundry-client";
import type { Draft } from "./draftStore.js";
import { FieldIssues } from "./editorFields.js";
import { FailureNotice } from "./parts.js";

/** Save and run progress: idle, saving, refused with issues (the draft kept), failed, or saved but not started. */
export type SaveState<Request, Saved> =
  | { readonly state: "idle" }
  | { readonly state: "saving" }
  | { readonly state: "refused"; readonly request: Request; readonly issues: readonly FoundryDraftIssue[]; readonly conflict: boolean; readonly error: FoundryApiError }
  | { readonly state: "failed"; readonly error: unknown }
  | { readonly state: "startFailed"; readonly saved: Saved; readonly error: unknown };

/** The save flow of one editor: its state and the operations the editor calls. */
export type SaveFlow<Request, Saved> = {
  readonly state: SaveState<Request, Saved>;
  /** True while a save (or a run's save and start) is in flight: the fields are disabled. */
  readonly busy: boolean;
  /** Set synchronously when a save starts, so a change arriving before the "saving" render is refused too. */
  readonly inFlight: MutableRefObject<boolean>;
  /** False once the author has left the editor: a save that answers then does not navigate. */
  readonly mounted: MutableRefObject<boolean>;
  /** An edit was made: the last save's outcome no longer describes the draft. */
  readonly edited: () => void;
  /**
   * Posts the draft, frozen until the answer; a refusal keeps it with its issues (a 409 asks for a new version). On success the
   * kept draft is settled (removed only if it is this draft) and the flow stays "saving", frozen, for the caller to navigate
   * or start the run.
   */
  readonly save: () => Promise<Saved | undefined>;
  /** Saved but not started: the draft is no longer in flight, and edits resume (a further save makes a new version). */
  readonly startFailed: (saved: Saved, error: unknown) => void;
};

/**
 * Hook (the shared save flow, LLD 10.6): saves `draft` with `create` and settles it with `settle`, freezing the draft while the
 * request is in flight.
 */
export function useSaveFlow<Request, Saved>(draft: Draft<Request>, create: (request: Request) => Promise<Saved>,
                                            settle: (saved: Draft<Request>) => void): SaveFlow<Request, Saved> {
  const [state, setState] = useState<SaveState<Request, Saved>>({ state: "idle" });
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return {
    state,
    busy: state.state === "saving",
    inFlight,
    mounted,
    edited: () => setState({ state: "idle" }),
    save: async () => {
      inFlight.current = true;
      setState({ state: "saving" });
      const saved = draft;
      try {
        const created = await create(saved.request);
        settle(saved);
        return created;
      } catch (error) {
        inFlight.current = false;
        if (error instanceof FoundryApiError && error.issues.length > 0) {
          setState({ state: "refused", request: saved.request, issues: error.issues, conflict: error.status === 409, error });
        } else {
          setState({ state: "failed", error });
        }
        return undefined;
      }
    },
    startFailed: (saved, error) => {
      inFlight.current = false;
      setState({ state: "startFailed", saved, error });
    }
  };
}

/** Reads the run input field: a JSON object, or the reason it is not one. */
export function parseRunInput(text: string): { readonly input: Record<string, unknown> } | { readonly problem: string } {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    return { problem: `The run input is not JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) return { problem: "The run input must be a JSON object." };
  return { input: input as Record<string, unknown> };
}

/** The validate route's state as words: checking, the answer, or why validation (and so saving) is unavailable. */
export function ValidationStatus({ checking, answer, failure }: {
  readonly checking: boolean; readonly answer: { readonly valid: boolean; readonly issues: readonly unknown[] } | undefined; readonly failure: unknown;
}) {
  if (failure !== undefined) return <FailureNotice error={failure} action="Foundry could not validate the draft, so it cannot be saved" />;
  if (checking || answer === undefined) return <p className="foundry-status" role="status">Checking…</p>;
  return answer.valid
    ? <p className="foundry-status" role="status">Foundry accepts this draft.</p>
    : <p className="foundry-status" role="status">Foundry found {answer.issues.length} {answer.issues.length === 1 ? "issue" : "issues"}.</p>;
}

/** What the last save or run did; `savedLink` names a version that was saved although its run did not start. */
export function SaveStatus<Request, Saved>({ state, savedLink }: { readonly state: SaveState<Request, Saved>; readonly savedLink: (saved: Saved) => ReactNode }) {
  switch (state.state) {
    case "idle": return null;
    case "saving": return <p className="foundry-status" role="status">Saving…</p>;
    case "refused": return (
      <p className="foundry-error" role="alert">
        Foundry refused the save ({state.error.code ?? state.error.status}); the draft is kept.
        {state.conflict ? " Enter a new version and save again: nothing was overwritten." : " Its issues are shown on the fields they name."}
      </p>
    );
    case "failed": return <FailureNotice error={state.error} action="The draft could not be saved; it is kept" />;
    case "startFailed": return <>
      <p className="foundry-note" role="note">Saved as {savedLink(state.saved)}.</p>
      <FailureNotice error={state.error} action="The run could not be started" />
    </>;
  }
}

/** Every issue of the latest answer, listed with its path, so none is only on a field the author cannot see. */
export function IssueList({ issues, current }: { readonly issues: readonly FoundryDraftIssue[]; readonly current: boolean }) {
  return (
    <section className="foundry-panel" aria-label="Issues">
      <h2>Issues</h2>
      {issues.length === 0 ? <p>{current ? "None." : "None so far."}</p> : (
        <ul className="foundry-issues">
          {issues.map(issue => <li key={`${issue.code}:${issue.path}`} data-issue-path={issue.path}><code>{issue.path}</code>: {issue.message} ({issue.code})</li>)}
        </ul>
      )}
      <FieldIssues path="" />
    </section>
  );
}
