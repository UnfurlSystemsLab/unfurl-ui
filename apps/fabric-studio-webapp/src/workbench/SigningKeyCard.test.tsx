import { it } from "node:test";
import assert from "node:assert/strict";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { StudioSigningKeyStatus } from "@unfurl/fabric-validation-client";
import { SigningKeyCard } from "./SigningKeyCard.js";

const empty: StudioSigningKeyStatus = { configured: false, source: "NONE", fingerprint: "", publicKeyPem: "", trusted: false };
const generated: StudioSigningKeyStatus = { configured: true, source: "TENANT", fingerprint: "a".repeat(64), publicKeyPem: "PUBLIC PEM", trusted: false };

/** Interaction regression: generation never silently trusts or compiles, and trust sends the displayed fingerprint. */
it("generates then explicitly approves the public fingerprint", async () => {
  const calls: unknown[] = [];
  const client = {
    getSigningKey: async () => empty,
    generateSigningKey: async (request: unknown) => { calls.push(request); return generated; },
    trustSigningKey: async (request: unknown) => { calls.push(request); return { ...generated, trusted: true }; }
  };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<SigningKeyCard client={client} tenantId="tenant-a" />); });
  const button = (label: string) => view.root.findAllByType("button").find(item => item.children.includes(label))!;
  await act(async () => { button("Generate signing key").props.onClick(); });
  assert.deepEqual(calls, [{ tenantId: "tenant-a" }]);
  assert.match(JSON.stringify(view.toJSON()), /has not been approved/);
  assert.match(view.root.findByType("a").props.href, /PUBLIC%20PEM/);
  await act(async () => { button("Trust this public key").props.onClick(); });
  assert.deepEqual(calls[1], { tenantId: "tenant-a", fingerprint: generated.fingerprint });
  assert.match(JSON.stringify(view.toJSON()), /approved for verification and emit/);
  assert.equal(view.root.findAllByType("input").length, 0);
  await act(async () => { view.unmount(); });
});

/** Error and lifecycle regression: old scope responses never replace current status, and failures permit retry. */
it("discards late status from a different tenant and displays provisioning errors", async () => {
  let finish!: (value: StudioSigningKeyStatus) => void;
  const client = {
    getSigningKey: ({ tenantId }: { tenantId: string }) => tenantId === "a"
      ? new Promise<StudioSigningKeyStatus>(resolve => { finish = resolve; }) : Promise.resolve(empty),
    generateSigningKey: async () => { throw new Error("SIGNING_STORAGE_REQUIRED"); }
  };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<SigningKeyCard client={client} tenantId="a" />); });
  await act(async () => { view.update(<SigningKeyCard client={client} tenantId="b" />); });
  await act(async () => { finish(generated); });
  assert.match(JSON.stringify(view.toJSON()), /No signing key configured/);
  await act(async () => { view.root.findAllByType("button").find(item => item.children.includes("Generate signing key"))!.props.onClick(); });
  assert.match(JSON.stringify(view.toJSON()), /SIGNING_STORAGE_REQUIRED/);
  assert.equal(view.root.findAllByType("button")[0]!.props.disabled, false);
  await act(async () => { view.unmount(); });
});

/** Operator policy regression: tenant UI never offers to replace a host-managed identity. */
it("keeps operator signing identities read-only", async () => {
  const client = { getSigningKey: async () => ({ ...generated, source: "OPERATOR" as const }) };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<SigningKeyCard client={client} tenantId="a" />); });
  assert.equal(view.root.findAllByType("button").length, 1);
  assert.match(JSON.stringify(view.toJSON()), /operator managed/);
  await act(async () => { view.unmount(); });
});

/** Host trust regression: an operator-supplied trust directory has no tenant approval action. */
it("explains operator-managed trust for a generated tenant identity", async () => {
  const client = { getSigningKey: async () => ({ ...generated, trustManagedByOperator: true }) };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<SigningKeyCard client={client} tenantId="a" />); });
  assert.equal(view.root.findAllByType("button").length, 1);
  assert.match(JSON.stringify(view.toJSON()), /ask the operator to approve/);
  await act(async () => { view.unmount(); });
});
