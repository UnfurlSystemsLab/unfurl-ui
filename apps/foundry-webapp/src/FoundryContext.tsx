import { createContext, useContext, type ReactNode } from "react";
import type { FoundryClient } from "@unfurl/foundry-client";
import type { DraftStorage } from "./draftStore.js";

/** What every screen needs: the Foundry client, and the caller it acts for. */
export type FoundrySession = {
  /** The typed client; its `identity` says whether identity is in the contract. */
  readonly client: FoundryClient;
  /** The caller's tenant, as the host or the standalone configuration names it. */
  readonly tenantId: string;
  /** The caller's user. */
  readonly userId: string;
  /** Where unsaved drafts are kept (LLD 10.3): the browser's `sessionStorage` when mounted, an in-memory one in tests. */
  readonly drafts: DraftStorage;
};

const FoundrySessionContext = createContext<FoundrySession | undefined>(undefined);

/** Provider: makes one session available to the screens below it. */
export function FoundrySessionProvider({ session, children }: { readonly session: FoundrySession; readonly children: ReactNode }) {
  return <FoundrySessionContext.Provider value={session}>{children}</FoundrySessionContext.Provider>;
}

/** The current session; a screen outside a provider is a programming error. */
export function useFoundrySession(): FoundrySession {
  const session = useContext(FoundrySessionContext);
  if (!session) throw new Error("Foundry screens need a FoundrySessionProvider");
  return session;
}
