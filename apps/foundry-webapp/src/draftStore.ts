/**
 * The draft store (LLD-foundry-configurator-and-console 10.3). Repository over a Port: one draft per tenant and source version,
 * kept in the host's `Storage` (the browser's `sessionStorage` when mounted, an in-memory `Storage` in tests), so a draft
 * survives a reload and navigation within the tab and is removed once saved. It never holds anything but the author's own
 * draft, and it never decides whether a draft is valid.
 */
import type { FoundryAgentRequest } from "@unfurl/foundry-client";
import type { AgentDraft } from "./draft.js";

/** Port: the part of the Web Storage API the store uses. */
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The storage key of a tenant's draft for one source version, or for a new agent. */
export function draftKey(tenantId: string, sourceRef: string | null): string {
  return `unfurl.foundry.draft:${tenantId}:${sourceRef ?? "new"}`;
}

/** The stored form of a draft: the version it came from, the request, and when it was last changed (ISO time). */
type StoredDraft = { readonly sourceRef: string | null; readonly request: FoundryAgentRequest; readonly updatedAt: string };

/** A kept draft and when it was last changed. */
export type KeptDraft = { readonly draft: AgentDraft; readonly updatedAt: Date };

/** Repository: the drafts of one tenant in one storage. */
export type DraftStore = {
  /** The kept draft for a source version (null for a new agent), or undefined; a stored value that cannot be read is removed. */
  readonly load: (sourceRef: string | null) => KeptDraft | undefined;
  /** Keeps the draft, replacing any earlier one for the same source. */
  readonly keep: (draft: AgentDraft) => void;
  /** Removes the draft for a source version, whatever it holds (the author discards it). */
  readonly discard: (sourceRef: string | null) => void;
  /**
   * After a save: removes the kept draft for the saved draft's source only if it is the draft that was saved. A different
   * kept draft (a newer one, kept by another editor of the same source while the save was in flight) stays.
   */
  readonly settle: (saved: AgentDraft) => void;
};

/** Factory: the store of one tenant's drafts over a storage, with a clock for the kept time. */
export function createDraftStore(storage: DraftStorage, tenantId: string, now: () => Date = () => new Date()): DraftStore {
  return {
    load: sourceRef => {
      const key = draftKey(tenantId, sourceRef);
      const text = storage.getItem(key);
      if (text === null) return undefined;
      const stored = readStored(text);
      // A value this store did not write (or an older shape) is not a draft; it is removed rather than half-restored.
      if (stored === undefined || stored.sourceRef !== sourceRef) { storage.removeItem(key); return undefined; }
      return { draft: { sourceRef: stored.sourceRef, request: stored.request }, updatedAt: new Date(stored.updatedAt) };
    },
    keep: draft => {
      const stored: StoredDraft = { sourceRef: draft.sourceRef, request: draft.request, updatedAt: now().toISOString() };
      storage.setItem(draftKey(tenantId, draft.sourceRef), JSON.stringify(stored));
    },
    discard: sourceRef => storage.removeItem(draftKey(tenantId, sourceRef)),
    settle: saved => {
      const key = draftKey(tenantId, saved.sourceRef);
      const text = storage.getItem(key);
      if (text === null) return;
      const stored = readStored(text);
      // The kept request was written by `keep` with JSON.stringify of the editor's request, and parsing keeps key order, so
      // the same draft compares equal. Any difference, even of key order only, keeps the stored draft: the comparison
      // errs toward keeping the author's work, never toward removing it.
      if (stored !== undefined && JSON.stringify(stored.request) !== JSON.stringify(saved.request)) return;
      storage.removeItem(key);
    }
  };
}

/** Reader: a stored draft, or undefined when the text is not one. */
function readStored(text: string): StoredDraft | undefined {
  try {
    const value = JSON.parse(text) as Partial<StoredDraft>;
    const request = value.request;
    if (!request || typeof request.definition !== "object" || request.definition === null || typeof request.prompts !== "object"
      || request.prompts === null || !Array.isArray(request.tools) || typeof value.updatedAt !== "string"
      || (value.sourceRef !== null && typeof value.sourceRef !== "string")) return undefined;
    return { sourceRef: value.sourceRef ?? null, request, updatedAt: value.updatedAt };
  } catch {
    return undefined;
  }
}
