import { it } from "node:test";
import assert from "node:assert/strict";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { FunctionalTestCard, readFunctionalSuite } from "./FunctionalTestCard.js";
import type { StudioDeploymentOperation, FunctionalTestSuite } from "@unfurl/fabric-validation-client";

const source: StudioDeploymentOperation = { id: "deployment", environment: "dev", contractHash: "contract", environmentHash: "environment",
  status: "SUCCEEDED", action: "APPLY", updatedAt: "now", message: "Applied", observations: { "test.baseline": "a".repeat(64) } };
const suite: FunctionalTestSuite = { version: 1, name: "API checks", cases: [{ name: "list", service: "api", method: "GET", path: "/api/items", body: null,
  timeoutSeconds: 10, unauthenticated: false, assertions: [{ kind: "STATUS", expected: "200" }, { kind: "JSON", selector: "/count", expected: "2" }] }] };

/** Explicit user acknowledgment, source pins and operation idempotency survive uncertain transport; health alone does not run tests. */
it("pins the suite and deployed source and retains identity after unconfirmed acceptance", async () => {
  const requests: unknown[] = []; let view!: ReactTestRenderer;
  await act(async () => { view = create(<FunctionalTestCard client={{
    functionalTestCapabilities: async () => ({ available: true, message: "Ready", version: "http-functional/1", services: ["api"] }),
    deploymentHistory: async () => [source],
    runFunctionalTests: async request => { requests.push(request); throw new Error("connection interrupted"); }
  }} tenantId="tenant" environment="dev" environmentHash="environment" />); });
  const button = () => view.root.findAllByType("button").find(item => item.children.includes("Run functional tests"))!;
  assert.equal(requests.length, 0); assert.equal(button().props.disabled, true);
  await act(async () => { view.root.findAllByType("textarea").find(item => item.props.rows === 12)!.props.onChange({ target: { value: JSON.stringify(suite) } }); });
  const acknowledgment = view.root.findAllByType("input").filter(item => item.props.type === "checkbox").at(-1)!;
  await act(async () => { acknowledgment.props.onChange({ target: { checked: true } }); });
  assert.equal(button().props.disabled, false);
  await act(async () => { button().props.onClick(); });
  await act(async () => { button().props.onClick(); });
  assert.deepEqual(requests[0], requests[1]);
  assert.equal((requests[0] as {sourceDeploymentId: string}).sourceDeploymentId, "deployment");
  await act(async () => view.unmount());
});

/** Import errors and missing runtime authorization cannot manufacture a passing test run. */
it("rejects malformed or executable imports and keeps unavailable testing disabled", async () => {
  assert.throws(() => readFunctionalSuite("not JSON"));
  assert.throws(() => readFunctionalSuite(JSON.stringify({ command: "execute program" })));
  assert.throws(() => readFunctionalSuite(JSON.stringify({ ...suite, cases: [{ ...suite.cases[0], path: "//outside" }] })));
  let view!: ReactTestRenderer;
  await act(async () => { view = create(<FunctionalTestCard client={{
    functionalTestCapabilities: async () => ({ available: false, message: "No authorized test worker", version: "1", services: [] }),
    deploymentHistory: async () => [source]
  }} tenantId="tenant" environment="dev" environmentHash="changed" />); });
  assert.equal(view.root.findAllByType("button").find(item => item.children.includes("Run functional tests"))!.props.disabled, true);
  assert.match(JSON.stringify(view.toJSON()), /No authorized test worker/);
  await act(async () => view.unmount());
});

/** Cancellation is sent to the exact scoped accepted run; merely leaving this view must never cancel server work. */
it("shows assertion evidence separately and sends explicit cancellation", async () => {
  const calls: unknown[] = []; let view!: ReactTestRenderer;
  await act(async () => { view = create(<FunctionalTestCard client={{
    functionalTestCapabilities: async () => ({ available: true, message: "Ready", version: "1", services: ["api"] }),
    deploymentHistory: async () => [source, { ...source, id: "run", action: "FUNCTIONAL_TEST", status: "RUNNING", sourceDeploymentId: source.id,
      workloadSha256: "b".repeat(64), observations: { "case.list": "PASSED; HTTP 200" } }],
    cancelFunctionalTests: async request => { calls.push(request); return { requested: true, message: "Cancellation requested" }; }
  }} tenantId="tenant" environment="dev" environmentHash="environment" />); });
  assert.equal(calls.length, 0);
  assert.match(JSON.stringify(view.toJSON()), /PASSED; HTTP 200/);
  await act(async () => { view.root.findAllByType("button").find(item => item.children.includes("Cancel functional test run"))!.props.onClick(); });
  assert.deepEqual(calls, [{ tenantId: "tenant", environment: "dev", operationId: "run" }]);
  await act(async () => view.unmount()); assert.equal(calls.length, 1);
});
