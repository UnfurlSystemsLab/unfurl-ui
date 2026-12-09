import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { createFoundryClient } from "@unfurl/foundry-client";
import type { UnfurlMicroAppProps } from "@unfurl/ui-contracts";
import { FoundryApp } from "./FoundryApp.js";
import { foundryWebappManifest } from "./manifest.js";
// The webapp owns its styles (all foundry- prefixed); the host loads them with the lifecycle chunk.
import "./foundry.css";

/**
 * What the host passes when it mounts the webapp: the standard props, the element, and the host's identity path. The
 * host sets `localDevelopment` when it has no authenticated identity (`HostRuntime.authentication: "local-development"`,
 * set by the deployment); the webapp then sends no token, as when identity is not in the contract.
 */
export type FoundryMountProps = UnfurlMicroAppProps & {
  readonly domElement: HTMLElement;
  readonly localDevelopment?: boolean;
  /** The route prefix the host serves the webapp under; the manifest's when absent. */
  readonly basePath?: string;
};

const roots = new WeakMap<HTMLElement, Root>();

/** single-spa bootstrap: nothing global is created. */
export async function bootstrap() { }

/**
 * single-spa mount (Adapter, LLD 2 and 9.4): renders the webapp from host-supplied context only. Foundry's base URL is the
 * host's `componentBaseUrl`; the caller is the host's tenant and user; the token source is the host's unless the host has
 * no authenticated identity.
 */
export async function mount(props: FoundryMountProps) {
  if (roots.has(props.domElement)) throw new Error("Foundry is already mounted on this element");
  const client = createFoundryClient({
    baseUrl: props.api.componentBaseUrl,
    tenantId: props.tenantId,
    userId: props.user.id,
    ...(props.localDevelopment ? {} : { getAccessToken: props.auth.getAccessToken })
  });
  const root = createRoot(props.domElement);
  roots.set(props.domElement, root);
  root.render(
    <BrowserRouter basename={props.basePath ?? foundryWebappManifest.webapp.routePrefix}>
      <FoundryApp session={{ client, tenantId: props.tenantId, userId: props.user.id, drafts: window.sessionStorage }} />
    </BrowserRouter>
  );
}

/** single-spa unmount: releases React and every pending refresh; work Foundry accepted is not cancelled. */
export async function unmount(props: FoundryMountProps) {
  roots.get(props.domElement)?.unmount();
  roots.delete(props.domElement);
}
