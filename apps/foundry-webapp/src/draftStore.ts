/**
 * The draft store (LLD-foundry-configurator-and-console 10.3 and 11.3). Repository over a Port: one draft per tenant and slot,
 * kept in the host's `Storage` (the browser's `sessionStorage` when mounted, an in-memory `Storage` in tests), so a draft
 * survives a reload and navigation within the tab and is removed once saved. It never holds anything but the author's own
 * draft, and it never decides whether a draft is valid.
 *
 * The repository is generic over the request it keeps ({@link createDraftRepository}); a {@link DraftKind} names the key prefix,
 * the slot a draft occupies and the reader of a stored request, so agent and composition drafts never meet.
 * {@link createDraftStore} is the agent form wave 3 built on, unchanged.
 */
import type { FoundryAgentRequest, FoundryCompositionRequest } from "@unfurl/foundry-client";

/** Port: the part of the Web Storage API the store uses. */
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** A draft of any kind: the request being edited and the exact version it was derived from (null for a new one). */
export type Draft<Request> = { readonly sourceRef: string | null; readonly request: Request };

/** A kept draft and when it was last changed. */
export type Kept<Request> = { readonly draft: Draft<Request>; readonly updatedAt: Date };

/**
 * Strategy: what distinguishes one kind of draft in the store. `slotOf` names the one draft a source (or a new draft) has;
 * `isRequest` reads a stored request, refusing anything this kind did not write.
 */
export type DraftKind<Request> = {
  readonly prefix: string;
  readonly slotOf: (draft: Draft<Request>) => string;
  readonly isRequest: (value: unknown) => value is Request;
};

/** Repository: the drafts of one kind for one tenant in one storage, by slot. */
export type DraftRepository<Request> = {
  /** The kept draft in a slot, or undefined; a stored value that cannot be read (or sits in the wrong slot) is removed. */
  readonly load: (slot: string) => Kept<Request> | undefined;
  /** Keeps the draft in its slot, replacing any earlier one. */
  readonly keep: (draft: Draft<Request>) => void;
  /** Removes the draft in a slot, whatever it holds (the author discards it). */
  readonly discard: (slot: string) => void;
  /**
   * After a save: removes the kept draft in the saved draft's slot only if it is the draft that was saved. A different kept
   * draft (a newer one, kept by another editor of the same source while the save was in flight) stays.
   */
  readonly settle: (saved: Draft<Request>) => void;
};

/** The stored form of a draft: the version it came from, the request, and when it was last changed (ISO time). */
type Stored<Request> = { readonly sourceRef: string | null; readonly request: Request; readonly updatedAt: string };

/** Guard: a JSON object (not null, not an array). */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Agent drafts (LLD 10.3): one per source version, `new` for a new agent; the request has a definition, prompts and tools. */
export const AGENT_DRAFTS: DraftKind<FoundryAgentRequest> = {
  prefix: "unfurl.foundry.draft",
  slotOf: draft => draft.sourceRef ?? "new",
  isRequest: (value): value is FoundryAgentRequest => isObject(value) && isObject(value.definition) && isObject(value.prompts)
    && Array.isArray(value.tools)
};

/**
 * Composition drafts (LLD 11.3): one per source version, and one per pattern for a new composition (`new:<pattern>`), so a
 * new router and a new graph are separate drafts. The request is `{definition}`.
 */
export const COMPOSITION_DRAFTS: DraftKind<FoundryCompositionRequest> = {
  prefix: "unfurl.foundry.composition-draft",
  slotOf: draft => draft.sourceRef ?? newCompositionSlot(String(draft.request.definition.pattern ?? "GRAPH")),
  isRequest: (value): value is FoundryCompositionRequest => isObject(value) && isObject(value.definition)
};

/** The slot of a new composition's draft of one pattern. */
export function newCompositionSlot(pattern: string): string {
  return `new:${pattern}`;
}

/** The storage key of a tenant's draft of a kind in a slot. */
export function draftSlotKey(kind: Pick<DraftKind<unknown>, "prefix">, tenantId: string, slot: string): string {
  return `${kind.prefix}:${tenantId}:${slot}`;
}

/** Factory (generic Repository): the store of one tenant's drafts of one kind, with a clock for the kept time. */
export function createDraftRepository<Request>(storage: DraftStorage, tenantId: string, kind: DraftKind<Request>,
                                               now: () => Date = () => new Date()): DraftRepository<Request> {
  const key = (slot: string) => draftSlotKey(kind, tenantId, slot);
  return {
    load: slot => {
      const text = storage.getItem(key(slot));
      if (text === null) return undefined;
      const stored = readStored(text, kind);
      // A value this store did not write (or an older shape, or another slot's draft) is not a draft; it is removed rather
      // than half-restored.
      if (stored === undefined || kind.slotOf({ sourceRef: stored.sourceRef, request: stored.request }) !== slot) {
        storage.removeItem(key(slot));
        return undefined;
      }
      return { draft: { sourceRef: stored.sourceRef, request: stored.request }, updatedAt: new Date(stored.updatedAt) };
    },
    keep: draft => {
      const stored: Stored<Request> = { sourceRef: draft.sourceRef, request: draft.request, updatedAt: now().toISOString() };
      storage.setItem(key(kind.slotOf(draft)), JSON.stringify(stored));
    },
    discard: slot => storage.removeItem(key(slot)),
    settle: saved => {
      const slotKey = key(kind.slotOf(saved));
      const text = storage.getItem(slotKey);
      if (text === null) return;
      const stored = readStored(text, kind);
      // The kept request was written by `keep` with JSON.stringify of the editor's request, and parsing keeps key order, so
      // the same draft compares equal. Any difference, even of key order only, keeps the stored draft: the comparison
      // errs toward keeping the author's work, never toward removing it.
      if (stored !== undefined && JSON.stringify(stored.request) !== JSON.stringify(saved.request)) return;
      storage.removeItem(slotKey);
    }
  };
}

/** Reader: a stored draft of the kind, or undefined when the text is not one. */
function readStored<Request>(text: string, kind: DraftKind<Request>): Stored<Request> | undefined {
  try {
    const value = JSON.parse(text) as Partial<Stored<unknown>>;
    if (!kind.isRequest(value.request) || typeof value.updatedAt !== "string"
      || (value.sourceRef !== null && typeof value.sourceRef !== "string")) return undefined;
    return { sourceRef: value.sourceRef ?? null, request: value.request, updatedAt: value.updatedAt };
  } catch {
    return undefined;
  }
}

/** A kept agent draft and when it was last changed. */
export type KeptDraft = Kept<FoundryAgentRequest>;

/** Repository (wave 3's agent form): the agent drafts of one tenant, by source version (null for a new agent). */
export type DraftStore = {
  readonly load: (sourceRef: string | null) => KeptDraft | undefined;
  readonly keep: (draft: Draft<FoundryAgentRequest>) => void;
  readonly discard: (sourceRef: string | null) => void;
  readonly settle: (saved: Draft<FoundryAgentRequest>) => void;
};

/** The storage key of a tenant's agent draft for one source version, or for a new agent. */
export function draftKey(tenantId: string, sourceRef: string | null): string {
  return draftSlotKey(AGENT_DRAFTS, tenantId, sourceRef ?? "new");
}

/** Factory (Adapter over the generic repository): the agent drafts of one tenant, addressed by source version as in wave 3. */
export function createDraftStore(storage: DraftStorage, tenantId: string, now: () => Date = () => new Date()): DraftStore {
  const repository = createDraftRepository(storage, tenantId, AGENT_DRAFTS, now);
  return {
    load: sourceRef => repository.load(sourceRef ?? "new"),
    keep: repository.keep,
    discard: sourceRef => repository.discard(sourceRef ?? "new"),
    settle: repository.settle
  };
}
