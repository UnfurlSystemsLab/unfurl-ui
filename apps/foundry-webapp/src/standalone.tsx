import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { createFoundryClient, type FoundryClient } from "@unfurl/foundry-client";
import { FoundryApp } from "./FoundryApp.js";

/**
 * The standalone bootstrap's configuration (HLD-D 9.2 `StandaloneAppConfig`, LLD 9.4), supplied by the deployment that
 * serves the webapp beside Foundry, as it supplies `window.unfurlHost` to the host shell. `authMode` follows the signed
 * contract: `oidc` when identity is in it (the deployment then supplies `getAccessToken`), `none` when it is not.
 */
export type FoundryStandaloneConfig = {
  readonly mode: "standalone";
  readonly componentBaseUrl: string;
  readonly authMode: "oidc" | "none";
  readonly themeId: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly getAccessToken?: () => Promise<string>;
};

/** The configuration checked, or why the webapp refuses to start. */
export type StandaloneResolution =
  | { readonly ok: true; readonly config: FoundryStandaloneConfig }
  | { readonly ok: false; readonly reason: string };

/**
 * Guard: checks the deployment's configuration before anything starts. Identity in the contract (`oidc`) without a
 * token source is refused, never downgraded to no identity; a mode outside the contract's two (including HLD-D's
 * development `dev`) is refused; the base URL, tenant and user are required.
 */
export function resolveStandaloneConfig(value: unknown): StandaloneResolution {
  if (value === null || typeof value !== "object") return { ok: false, reason: "No standalone configuration: the deployment must set window.unfurlFoundry." };
  const config = value as Record<string, unknown>;
  if (config.mode !== "standalone") return { ok: false, reason: "The configuration's mode must be \"standalone\"." };
  for (const key of ["componentBaseUrl", "themeId", "tenantId", "userId"] as const) {
    if (typeof config[key] !== "string" || !(config[key] as string).trim()) return { ok: false, reason: `The configuration needs ${key}.` };
  }
  if (config.authMode === "oidc") {
    if (typeof config.getAccessToken !== "function") {
      return { ok: false, reason: "Identity is in the contract (authMode oidc), but the deployment supplied no getAccessToken: Foundry is not started without it." };
    }
  } else if (config.authMode !== "none") {
    return { ok: false, reason: `authMode must be "oidc" (identity in the contract) or "none" (identity not in the contract), not ${JSON.stringify(config.authMode)}.` };
  }
  return { ok: true, config: config as unknown as FoundryStandaloneConfig };
}

/** The client a checked configuration describes: bearer tokens with identity, caller headers without. */
export function standaloneClient(config: FoundryStandaloneConfig): FoundryClient {
  return createFoundryClient({
    baseUrl: config.componentBaseUrl,
    tenantId: config.tenantId,
    userId: config.userId,
    ...(config.authMode === "oidc" && config.getAccessToken ? { getAccessToken: config.getAccessToken } : {})
  });
}

const roots = new WeakMap<HTMLElement, Root>();

/**
 * Standalone bootstrap (HLD-D 9.2): the same screens as hosted mode, started from the deployment's configuration. A
 * refused configuration renders its reason and starts nothing.
 *
 * @param basePath the base path the page was built for (Vite's `BASE_URL`, `/` by default): the router's basename, the
 *                 same base the page's configuration and assets are loaded from (LLD 9.4)
 * @returns whether the webapp started
 */
export function startStandalone(element: HTMLElement, value: unknown, basePath: string): boolean {
  if (!basePath.startsWith("/")) throw new Error(`The standalone base path must start with /: ${basePath}`);
  if (roots.has(element)) throw new Error("Foundry is already started on this element");
  const root = createRoot(element);
  roots.set(element, root);
  const resolution = resolveStandaloneConfig(value);
  if (!resolution.ok) {
    root.render(<p className="foundry-error" role="alert">Foundry cannot start: {resolution.reason}</p>);
    return false;
  }
  const { config } = resolution;
  root.render(
    <BrowserRouter basename={basePath}>
      <FoundryApp session={{ client: standaloneClient(config), tenantId: config.tenantId, userId: config.userId, drafts: window.sessionStorage }} />
    </BrowserRouter>
  );
  return true;
}

/** Stops a standalone webapp started on the element. */
export function stopStandalone(element: HTMLElement): void {
  roots.get(element)?.unmount();
  roots.delete(element);
}
