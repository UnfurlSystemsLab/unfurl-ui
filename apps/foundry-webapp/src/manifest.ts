import type { ComponentWebappManifest } from "@unfurl/component-manifest";

/**
 * The Foundry webapp's manifest (HLD-D 8 and 8A; LLD 9.4): the frontend projection of Foundry's claim. Its permission is
 * the one Foundry enforces on the webapp's first screen (`GET /management/agents`, `x-dcp-permission`), checked in a test
 * against Foundry's served OpenAPI, so it is never invented here.
 */
export const foundryWebappManifest = {
  component: { id: "foundry", name: "Foundry", version: "0.1.0-SNAPSHOT" },
  webapp: {
    type: "single-spa-application",
    name: "@unfurl/foundry-webapp",
    routePrefix: "/components/foundry",
    importMap: { key: "@unfurl/foundry-webapp" },
    navigation: { section: "Operate", title: "Foundry", icon: "cpu", order: 10 },
    permissions: ["foundry.agent.discover"]
  },
  compatibility: {
    hostShell: ">=1.0.0 <2.0.0", hostShellApi: ">=1.0.0 <2.0.0", microAppProps: ">=1.0.0 <2.0.0", eventBus: ">=1.0.0 <2.0.0",
    themeSystem: ">=1.0.0 <2.0.0", componentContract: "foundry-management@1"
  }
} as const satisfies ComponentWebappManifest;
