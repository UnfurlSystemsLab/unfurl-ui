/**
 * Test support for the webapp's tests (LLD-foundry-configurator-and-console 9.5, 10.7, 11.7, 12.7 and 13.6): a fetch that
 * replays the answers recorded from a real Foundry (Phase 10 slice 1, `packages/foundry-client/fixtures/foundry-slice1-recorded.json`;
 * slice 3, `foundry-slice3-recorded.json`; slice 4, `foundry-slice4-recorded.json`; slice 5, `foundry-slice5-recorded.json`;
 * and wave 2's, `foundry-slice2-recorded.json`, whose names are looked up as `slice3:<name>`, `slice4:<name>`,
 * `slice5:<name>` and `slice2:<name>` because they repeat slice 1's), a renderer that mounts the routes as the host does,
 * with a MemoryRouter in place of the BrowserRouter, and the finders the editor tests share. Not part of the webapp's
 * exports; only tests import it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer, type ReactTestRendererJSON } from "react-test-renderer";
import { MemoryRouter } from "react-router-dom";
import { createFoundryClient, type FetchLike, type FoundryClient } from "@unfurl/foundry-client";
import { FoundryApp } from "./FoundryApp.js";
import type { DraftStorage } from "./draftStore.js";
import { VALIDATE_DEBOUNCE_MS } from "./hooks.js";

/** One answer recorded from the real Foundry. */
export type Recorded = {
  readonly request: { readonly method: string; readonly path: string; readonly identity: "bearer" | "headers" | "none"; readonly body?: unknown };
  readonly status: number;
  readonly statusText: string;
  readonly body: unknown;
};

/** Every recorded answer, by name (`secured.*` with identity in the contract, `open.*` without). */
export const RECORDED = JSON.parse(readFileSync(new URL("../../../packages/foundry-client/fixtures/foundry-slice1-recorded.json", import.meta.url), "utf8")) as
  Readonly<Record<string, Recorded>>;

/** The slice-3 recordings (agent editing; profiles with and without the created-agent store), by `slice3:<name>`. */
const SLICE3 = JSON.parse(readFileSync(new URL("../../../packages/foundry-client/fixtures/foundry-slice3-recorded.json", import.meta.url), "utf8")) as
  Readonly<Record<string, Recorded>>;

/**
 * The slice-4 recordings (composition editing, starting and routing; profiles with both stores, and without the composition
 * store), by `slice4:<name>`.
 */
const SLICE4 = JSON.parse(readFileSync(new URL("../../../packages/foundry-client/fixtures/foundry-slice4-recorded.json", import.meta.url), "utf8")) as
  Readonly<Record<string, Recorded>>;

/**
 * The wave 2 recordings (LLD 13.6), from Foundry master with slice 5: waits and their decisions (worker waits included), and
 * histories from stored events, on secured and open (each binding a run-event store), plain (no event store, so CHECKPOINT
 * histories; no identity) and lead (secured, no event store), whose default harness runs a supervisor, by `slice2:<name>`.
 */
const SLICE2 = JSON.parse(readFileSync(new URL("../../../packages/foundry-client/fixtures/foundry-slice2-recorded.json", import.meta.url), "utf8")) as
  Readonly<Record<string, Recorded>>;

/**
 * The slice-5 recordings (supervisors: created supervisor and worker agents, a supervisor composition run through its worker,
 * and a supervisor waiting on its worker; both identity paths), by `slice5:<name>`.
 */
const SLICE5 = JSON.parse(readFileSync(new URL("../../../packages/foundry-client/fixtures/foundry-slice5-recorded.json", import.meta.url), "utf8")) as
  Readonly<Record<string, Recorded>>;

/**
 * Every recording: slice 1's by name, slice 3's as `slice3:<name>`, slice 4's as `slice4:<name>`, slice 2's as
 * `slice2:<name>` and slice 5's as `slice5:<name>`.
 */
const ALL_RECORDED: Readonly<Record<string, Recorded>> = {
  ...RECORDED,
  ...Object.fromEntries(Object.entries(SLICE3).map(([name, entry]) => [`slice3:${name}`, entry])),
  ...Object.fromEntries(Object.entries(SLICE4).map(([name, entry]) => [`slice4:${name}`, entry])),
  ...Object.fromEntries(Object.entries(SLICE2).map(([name, entry]) => [`slice2:${name}`, entry])),
  ...Object.fromEntries(Object.entries(SLICE5).map(([name, entry]) => [`slice5:${name}`, entry]))
};

/** Lookup helper: one recorded answer by name (`slice3:`, `slice4:`, `slice2:` and `slice5:` for those recordings). */
export function recorded(name: string): Recorded {
  const entry = ALL_RECORDED[name];
  assert.ok(entry, `recorded fixture ${name}`);
  return entry;
}

/** Every recorded name that starts with a prefix, in recording order: a test checks each recorded case, not a chosen few. */
export function recordedNames(prefix: string): string[] {
  return Object.keys(ALL_RECORDED).filter(name => name.startsWith(prefix));
}

/** A recorded body, deep-copied so a test can derive a variant (a running run, another shape version) without sharing it. */
export function recordedBody<T>(name: string): T {
  return structuredClone(recorded(name).body) as T;
}

/** The run id in a recorded run route. */
export function recordedRunId(name: string): string {
  return recorded(name).request.path.split("/")[4]!.split("?")[0]!;
}

/** A replayed answer: a status and a body. */
type ReplayedAnswer = { readonly status: number; readonly body: unknown };

/**
 * An answer a test puts in place of the recorded one for a request, or a function deciding it per call; the function may
 * answer later (a promise), so a test can hold a request in flight.
 */
export type ReplayAnswer = ReplayedAnswer | ((callIndex: number) => ReplayedAnswer | Promise<ReplayedAnswer>);

/** What a replaying fetch saw. */
export type Replay = { readonly fetch: FetchLike; readonly sent: { readonly url: string; readonly init: Parameters<FetchLike>[1] }[] };

/**
 * A recorded deployment: slice 1's two, slice 3's three (with the agent store on both identity paths, and without it),
 * slice 4's three (with both stores on both identity paths, and without the composition store), slice 5's two (both stores,
 * both identity paths), and wave 2's four (the run-event store on both identity paths; plain without it and without
 * identity; lead without it, with identity).
 */
export type RecordedDeployment = "secured" | "open" | "slice3:secured" | "slice3:open" | "slice3:readonly"
  | "slice4:secured" | "slice4:open" | "slice4:readonly" | "slice5:secured" | "slice5:open"
  | "slice2:secured" | "slice2:open" | "slice2:plain" | "slice2:lead";

/**
 * Test double (Replay): a fetch that answers each request with the successful (2xx) answer recorded for the same method and
 * path in the chosen deployment, or with a test's override keyed `"METHOD /path?query"`. A request nothing answers fails
 * the test, so a screen can never pass by calling a route the real Foundry was not asked. Of several recorded answers for
 * one route, the first is replayed; a test that needs another names it in an override.
 */
export function replayFoundry(deployment: RecordedDeployment, overrides: Readonly<Record<string, ReplayAnswer>> = {}): Replay {
  const answers = new Map<string, ReplayedAnswer>();
  for (const [name, entry] of Object.entries(ALL_RECORDED)) {
    const key = `${entry.request.method} ${entry.request.path}`;
    if (name.startsWith(`${deployment}.`) && entry.status >= 200 && entry.status < 300 && !answers.has(key)) answers.set(key, entry);
  }
  const calls = new Map<string, number>();
  const sent: Replay["sent"] = [];
  const fetch: FetchLike = async (url, init) => {
    sent.push({ url, init });
    const key = `${init?.method ?? "GET"} ${url.replace(/^https?:\/\/[^/]+/, "")}`;
    const index = calls.get(key) ?? 0;
    calls.set(key, index + 1);
    const override = overrides[key];
    const answer = override === undefined ? answers.get(key) : typeof override === "function" ? await override(index) : override;
    if (!answer) throw new Error(`unrecorded Foundry request: ${key}`);
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, statusText: String(answer.status), json: async () => structuredClone(answer.body) };
  };
  return { fetch, sent };
}

/** The tenant and user the recordings were made for. */
export const TENANT = "tenant-air";
export const USER = "operator";

/** True for a deployment recorded with identity in its contract (signed tokens): every `secured` one, and wave 2's `lead`. */
export function isSecuredDeployment(deployment: RecordedDeployment): boolean {
  return deployment.endsWith("secured") || deployment === "slice2:lead";
}

/** A client over a replay: with identity (a token source) for a secured deployment, with caller headers otherwise. */
export function replayClient(deployment: RecordedDeployment, replay: Replay): FoundryClient {
  return createFoundryClient({ baseUrl: "https://foundry.test", fetch: replay.fetch, tenantId: TENANT, userId: USER,
    ...(isSecuredDeployment(deployment) ? { getAccessToken: async () => "token-test" } : {}) });
}

/** Lets pending reads and their state updates finish. */
export async function settle(rounds = 4): Promise<void> {
  for (let index = 0; index < rounds; index++) await act(async () => { await new Promise(resolve => setImmediate(resolve)); });
}

/** Test double for the browser's `sessionStorage`: a `Storage` held in memory, with its entries visible to the test. */
export function memoryStorage(): DraftStorage & { readonly entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value); },
    removeItem: key => { entries.delete(key); }
  };
}

/**
 * Renders the webapp at a path with a client, as the host mounts it, and lets its reads finish. `drafts` is the session's
 * draft storage (a fresh in-memory one unless a test shares one across renders, as a reload would).
 */
export async function renderAt(path: string, client: FoundryClient, drafts: DraftStorage = memoryStorage()): Promise<ReactTestRenderer> {
  return renderTree(
    <MemoryRouter initialEntries={[path]}>
      <FoundryApp session={{ client, tenantId: TENANT, userId: USER, drafts }} />
    </MemoryRouter>
  );
}

/** Renders any tree and lets its reads finish. */
export async function renderTree(tree: ReactElement): Promise<ReactTestRenderer> {
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(tree); });
  await settle();
  return renderer;
}

/**
 * The rendered text: an element's own strings joined as written (JSX splits one sentence into several strings), and a
 * space around each child element, with runs of spaces collapsed.
 */
export function textOf(renderer: ReactTestRenderer): string {
  const walk = (node: ReactTestRendererJSON | string | null): string => {
    if (node === null) return "";
    if (typeof node === "string") return node;
    return (node.children ?? []).map(child => typeof child === "string" ? child : ` ${walk(child)} `).join("");
  };
  const json = renderer.toJSON();
  return (Array.isArray(json) ? json.map(walk).join(" ") : walk(json)).replace(/\s+/g, " ");
}

/** The rendered elements of one type with a class. */
export function byClass(renderer: ReactTestRenderer, type: string, className: string) {
  return renderer.root.findAll(node => node.type === type && typeof node.props.className === "string" && node.props.className.split(" ").includes(className));
}

/** The text of one rendered subtree, joined as `textOf` joins the whole tree. */
export function textIn(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  return node.children.map(child => typeof child === "string" ? child : ` ${textIn(child)} `).join("").replace(/\s+/g, " ");
}

/** A region of the rendered screen by its accessible name (its `aria-label`); exactly one must have it. */
export function region(view: ReactTestRenderer, name: string): ReactTestInstance {
  return view.root.find(node => typeof node.type === "string" && node.props["aria-label"] === name);
}

/** The targets of the router links inside a rendered node, in order. */
export function linksIn(node: ReactTestInstance): string[] {
  return node.findAll(child => typeof child.props.to === "string" && typeof child.type !== "string").map(child => String(child.props.to));
}

/** The rendered field (or group) that edits one JSON Pointer; exactly one must. */
export function field(view: ReactTestRenderer, path: string): ReactTestInstance {
  const found = view.root.findAll(node => typeof node.type === "string" && node.props["data-pointer"] === path);
  assert.equal(found.length, 1, `one field edits ${path}`);
  return found[0]!;
}

/** Every pointer the rendered editor has a field for. */
export function renderedPointers(view: ReactTestRenderer): string[] {
  return view.root.findAll(node => typeof node.type === "string" && typeof node.props["data-pointer"] === "string")
    .map(node => String(node.props["data-pointer"]));
}

/** A button by its visible text; exactly one must show it. */
export function button(view: ReactTestRenderer, text: string): ReactTestInstance {
  const found = view.root.findAll(node => node.type === "button" && textIn(node).trim() === text);
  assert.equal(found.length, 1, `one button "${text}"`);
  return found[0]!;
}

/** Waits out the validation debounce and lets the answer render. */
export async function afterValidation(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, VALIDATE_DEBOUNCE_MS + 50)); });
  await settle();
}

/** A recorded answer as a replay override. */
export function answer(name: string): ReplayAnswer {
  const entry = recorded(name);
  return { status: entry.status, body: entry.body };
}

/** An answer held back until the test releases it, so a request stays in flight meanwhile. */
export function heldAnswer(held: ReplayAnswer): { readonly answer: ReplayAnswer; readonly release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  return {
    answer: async index => { await gate; return typeof held === "function" ? held(index) : held; },
    release
  };
}

/** Renders a path against one recorded deployment, with overrides and draft storage. */
export async function openAt(deployment: RecordedDeployment, path: string, overrides: Readonly<Record<string, ReplayAnswer>> = {},
                             drafts = memoryStorage()) {
  const replay = replayFoundry(deployment, overrides);
  const view = await renderAt(path, replayClient(deployment, replay), drafts);
  return { view, replay, drafts };
}
