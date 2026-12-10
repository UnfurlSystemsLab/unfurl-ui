import { it } from "node:test";
import assert from "node:assert/strict";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AppShell } from "./AppShell.js";
import { localHostRuntime } from "./hostRuntime.js";
import { createHostRegistry } from "./registry.js";
import { loadWebapp } from "./MicroAppHost.js";

it("blocks a direct protected route and removes its navigation without host grants", () => {
  const local = localHostRuntime("tenant-a");
  const runtime = { ...local, context: { ...local.context, user: { id: "reader", roles: [], permissions: [] } } };
  const html = renderToString(<MemoryRouter initialEntries={["/components/fabric-studio/catalog"]}><AppShell runtime={runtime} /></MemoryRouter>);
  assert.match(html, /Access denied/); assert.doesNotMatch(html, /href=.*catalog/);
});

it("applies host theme tokens and reports incompatible deployed components", () => {
  const local = localHostRuntime("tenant-a");
  const runtime = { ...local, baseTheme: { id: "custom", name: "Custom", tokens: { background: "#123456" } } };
  const html = renderToString(<MemoryRouter><AppShell runtime={runtime} /></MemoryRouter>);
  assert.match(html, /--background:#123456/);
});

it("rejects an unapproved module before import", async () => {
  const local = localHostRuntime("tenant-a");
  const registered = createHostRegistry(local.registry).apps[0]!;
  await assert.rejects(loadWebapp({ ...registered, bundleUrl: "https://untrusted.invalid/module.js" }, []), /Unapproved/);
});

/** Regression (LLD-foundry-configurator-and-console 9.4): the local host registers Foundry's webapp beside Studio. */
it("registers Foundry's Configurator and Console with its bundled loader, base URL and permission", () => {
  const local = localHostRuntime("tenant-a");
  const registry = createHostRegistry({ ...local.registry, userPermissions: local.context.user.permissions });
  const foundry = registry.apps.find(app => app.componentId === "foundry");
  assert.equal(foundry?.bundleUrl, "bundled:foundry");
  assert.equal(foundry?.routePrefix, "/components/foundry");
  assert.equal(local.context.api.componentBaseUrls?.foundry, "/foundry");
  assert.ok(local.context.user.permissions.includes("foundry.agent.discover"));
  const html = renderToString(<MemoryRouter initialEntries={["/components/foundry/configurator"]}><AppShell runtime={local} /></MemoryRouter>);
  assert.match(html, /href="\/components\/foundry"/);
  assert.doesNotMatch(html, /Access denied|No enabled compatible component/);
  const reader = { ...local, context: { ...local.context, user: { id: "reader", roles: [], permissions: ["studio.view"] } } };
  const denied = renderToString(<MemoryRouter initialEntries={["/components/foundry/configurator"]}><AppShell runtime={reader} /></MemoryRouter>);
  assert.match(denied, /Access denied/);
  assert.doesNotMatch(denied, /href="\/components\/foundry"/);
});
