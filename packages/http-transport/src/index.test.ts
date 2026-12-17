import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  HttpApiError,
  createBearerFetch,
  createHttpTransport,
  createTimeoutFetch,
  normalizeBaseUrl,
  normalizeRequestTimeoutMs,
  queryString,
  type FetchLike,
  type FetchResponseLike
} from "./index.js";

/** One recorded request: what the transport handed to fetch. */
type Sent = { readonly url: string; readonly init: Parameters<FetchLike>[1] };

/** Test double: a fetch that records each request and answers with the given response. */
function recordingFetch(answer: FetchResponseLike): { readonly fetch: FetchLike; readonly sent: Sent[] } {
  const sent: Sent[] = [];
  return { sent, fetch: async (url, init) => { sent.push({ url, init }); return answer; } };
}

/** Fixture: a response with the given status and JSON body (a body of `Error` makes `json()` reject, as a non-JSON body does). */
function answer(status: number, statusText: string, body: unknown): FetchResponseLike {
  return {
    ok: status >= 200 && status < 300, status, statusText,
    json: async () => { if (body instanceof Error) throw body; return body; }
  };
}

/** Fixture: a fetch that never answers, unless aborted, in which case it rejects with the abort reason. */
const stalledFetch: FetchLike = (_url, init) => new Promise((_resolve, reject) => {
  init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
});

describe("createHttpTransport", () => {
  it("sends JSON with the caller's headers to the normalized base URL and returns the parsed answer", async () => {
    const { fetch, sent } = recordingFetch(answer(200, "OK", { value: 1 }));
    const transport = createHttpTransport({ baseUrl: " https://svc.test/ ", fetch, defaultRequestTimeoutMs: 1000, serviceName: "Svc API" });

    assert.equal(transport.baseUrl, "https://svc.test");
    assert.deepEqual(await transport.request("POST", "/items", { name: "a" }, { "X-Tenant": "t1" }), { value: 1 });
    assert.equal(sent[0]?.url, "https://svc.test/items");
    assert.equal(sent[0]?.init?.method, "POST");
    assert.deepEqual(sent[0]?.init?.headers, { "Content-Type": "application/json", "X-Tenant": "t1" });
    assert.equal(sent[0]?.init?.body, JSON.stringify({ name: "a" }));
  });

  it("sends no body without one, and resolves a 204 to undefined without reading a body", async () => {
    const { fetch, sent } = recordingFetch(answer(204, "No Content", new Error("no body")));
    const transport = createHttpTransport({ baseUrl: "https://svc.test", fetch, defaultRequestTimeoutMs: 1000, serviceName: "Svc API" });

    assert.equal(await transport.request("DELETE", "/items/1"), undefined);
    assert.equal(sent[0]?.init?.body, undefined);
    assert.ok(!("body" in (sent[0]?.init ?? {})));
  });

  it("turns a non-2xx answer into a typed error carrying the service's error envelope", async () => {
    const envelope = { code: "NOT_FOUND", message: "no such run" };
    const transport = createHttpTransport({ baseUrl: "https://svc.test", fetch: recordingFetch(answer(404, "Not Found", envelope)).fetch,
      defaultRequestTimeoutMs: 1000, serviceName: "Svc API" });

    await assert.rejects(transport.request("GET", "/runs/r1"), (error: unknown) => {
      assert.ok(error instanceof HttpApiError);
      assert.equal(error.message, "Svc API failed: GET /runs/r1 HTTP 404 Not Found");
      assert.equal(error.status, 404);
      assert.deepEqual(error.body, envelope);
      return true;
    });
  });

  it("keeps the status alone when the error answer has no JSON body", async () => {
    const transport = createHttpTransport({ baseUrl: "https://svc.test", fetch: recordingFetch(answer(502, "Bad Gateway", new SyntaxError("html"))).fetch,
      defaultRequestTimeoutMs: 1000, serviceName: "Svc API" });

    await assert.rejects(transport.request("GET", "/x"), (error: unknown) =>
      error instanceof HttpApiError && error.status === 502 && error.body === undefined);
  });

  it("builds the client's own error type, so each client's instanceof checks hold", async () => {
    class ClientError extends HttpApiError {}
    const transport = createHttpTransport({ baseUrl: "https://svc.test", fetch: recordingFetch(answer(409, "Conflict", { current: 2 })).fetch,
      defaultRequestTimeoutMs: 1000, serviceName: "Svc API", createError: (message, status, body) => new ClientError(message, status, body) });

    await assert.rejects(transport.request("PUT", "/x", {}), (error: unknown) => error instanceof ClientError && error.status === 409);
  });

  it("refuses its configuration when constructed: a blank base URL, or a bad timeout", () => {
    const fetch = recordingFetch(answer(200, "OK", {})).fetch;
    assert.throws(() => createHttpTransport({ baseUrl: " ", fetch, defaultRequestTimeoutMs: 1000, serviceName: "Svc" }), /baseUrl is required/);
    assert.throws(() => createHttpTransport({ baseUrl: "https://svc.test", fetch, requestTimeoutMs: -1, defaultRequestTimeoutMs: 1000, serviceName: "Svc" }),
      /zero or positive/);
  });

  it("applies the bearer token inside the timeout: a token source that stalls is bounded too", async () => {
    let calls = 0;
    const transport = createHttpTransport({ baseUrl: "https://svc.test", fetch: async () => { calls++; return answer(200, "OK", {}); },
      getAccessToken: () => new Promise<string>(() => undefined), requestTimeoutMs: 5, defaultRequestTimeoutMs: 1000, serviceName: "Svc API" });

    await assert.rejects(transport.request("GET", "/x"), /Svc API timed out after 5 ms: GET https:\/\/svc.test\/x/);
    assert.equal(calls, 0);
  });

  it("downloads bytes with the bearer token when the host supplies one, and without it when it does not", async () => {
    const zip = new Uint8Array([0x50, 0x4b, 3, 4]);
    const binary: FetchResponseLike = { ...answer(200, "OK", new Error("not JSON")), arrayBuffer: async () => zip.slice().buffer };
    const withIdentity = recordingFetch(binary);
    const secured = createHttpTransport({ baseUrl: "https://svc.test", fetch: withIdentity.fetch, getAccessToken: async () => "token-1",
      defaultRequestTimeoutMs: 1000, serviceName: "Svc API" });
    assert.deepEqual(await secured.requestBytes("/files/a.zip", { "X-Tenant": "t1" }), zip);
    assert.equal(withIdentity.sent[0]?.init?.method, "GET");
    assert.deepEqual(withIdentity.sent[0]?.init?.headers, { "X-Tenant": "t1", Authorization: "Bearer token-1" });

    const trusted = recordingFetch(binary);
    const open = createHttpTransport({ baseUrl: "https://svc.test", fetch: trusted.fetch, defaultRequestTimeoutMs: 1000, serviceName: "Svc API" });
    assert.deepEqual(await open.requestBytes("/files/a.zip"), zip);
    assert.deepEqual(trusted.sent[0]?.init?.headers, {});
  });

  it("refuses a failed download as a typed error, and a response that cannot give its bytes", async () => {
    const envelope = { code: "NOT_FOUND", message: "no such file" };
    const failing = createHttpTransport({ baseUrl: "https://svc.test", fetch: recordingFetch(answer(404, "Not Found", envelope)).fetch,
      defaultRequestTimeoutMs: 1000, serviceName: "Svc API" });
    await assert.rejects(failing.requestBytes("/files/a.zip"), (error: unknown) => error instanceof HttpApiError && error.status === 404
      && error.message === "Svc API failed: GET /files/a.zip HTTP 404 Not Found" && (error.body as typeof envelope).code === "NOT_FOUND");
    const textOnly = createHttpTransport({ baseUrl: "https://svc.test", fetch: recordingFetch(answer(200, "OK", {})).fetch,
      defaultRequestTimeoutMs: 1000, serviceName: "Svc API" });
    await assert.rejects(textOnly.requestBytes("/files/a.zip"), /Svc API cannot read binary responses/);
  });
});

describe("createBearerFetch", () => {
  it("sends no Authorization header without a token source (identity not in the contract)", async () => {
    const { fetch, sent } = recordingFetch(answer(200, "OK", {}));
    await createBearerFetch(fetch)("https://svc.test/x", { headers: { A: "1" } });
    assert.deepEqual(sent[0]?.init?.headers, { A: "1" });
  });

  it("asks for a fresh token on every request (identity in the contract)", async () => {
    const { fetch, sent } = recordingFetch(answer(200, "OK", {}));
    let generation = 0;
    const bearer = createBearerFetch(fetch, async () => `token-${++generation}`);
    await bearer("https://svc.test/a", { headers: { A: "1" } });
    await bearer("https://svc.test/b");
    assert.deepEqual(sent.map(request => request.init?.headers), [{ A: "1", Authorization: "Bearer token-1" }, { Authorization: "Bearer token-2" }]);
  });

  it("refuses an empty token and does not send a request aborted while the token was fetched", async () => {
    const { fetch, sent } = recordingFetch(answer(200, "OK", {}));
    await assert.rejects(createBearerFetch(fetch, async () => "  ")("https://svc.test/x"), /empty access token/);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(createBearerFetch(fetch, async () => "t")("https://svc.test/x", { signal: controller.signal }), /cancelled before authentication/);
    assert.equal(sent.length, 0);
  });
});

describe("createTimeoutFetch", () => {
  it("aborts a stalled request and names the service, method and URL", async () => {
    await assert.rejects(createTimeoutFetch(stalledFetch, 5, "Svc API")("https://svc.test/x", { method: "POST" }),
      /Svc API timed out after 5 ms: POST https:\/\/svc.test\/x/);
  });

  it("bounds the body read of an answer that has already started", async () => {
    const opened: FetchLike = async () => ({ ok: true, status: 200, statusText: "OK", json: () => new Promise(() => undefined) });
    const response = await createTimeoutFetch(opened, 5, "Svc API")("https://svc.test/x");
    await assert.rejects(response.json(), /Svc API response body timed out after 5 ms: GET https:\/\/svc.test\/x/);
  });

  it("bounds a binary body read the same way, and adds no reader the response lacks", async () => {
    const opened: FetchLike = async () => ({ ok: true, status: 200, statusText: "OK", json: async () => ({}),
      arrayBuffer: () => new Promise(() => undefined) });
    const response = await createTimeoutFetch(opened, 5, "Svc API")("https://svc.test/x");
    await assert.rejects(response.arrayBuffer!(), /Svc API response body timed out after 5 ms: GET https:\/\/svc.test\/x/);
    const plain: FetchLike = async () => ({ ok: true, status: 200, statusText: "OK", json: async () => ({}) });
    assert.equal((await createTimeoutFetch(plain, 5, "Svc API")("https://svc.test/x")).arrayBuffer, undefined);
  });

  it("returns the fetch unchanged when disabled", () => {
    assert.equal(createTimeoutFetch(stalledFetch, undefined, "Svc API"), stalledFetch);
  });
});

describe("helpers", () => {
  it("normalizes timeouts: default when absent, disabled at zero, whole milliseconds of at least one", () => {
    assert.equal(normalizeRequestTimeoutMs(undefined, 120_000), 120_000);
    assert.equal(normalizeRequestTimeoutMs(0, 120_000), undefined);
    assert.equal(normalizeRequestTimeoutMs(0.4, 120_000), 1);
    assert.equal(normalizeRequestTimeoutMs(250.9, 120_000), 250);
    assert.throws(() => normalizeRequestTimeoutMs(Number.POSITIVE_INFINITY, 1), /must be finite/);
    assert.throws(() => normalizeRequestTimeoutMs(-1, 1), /zero or positive/);
  });

  it("normalizes base URLs and builds deterministic query strings", () => {
    assert.equal(normalizeBaseUrl("https://svc.test/"), "https://svc.test");
    assert.throws(() => normalizeBaseUrl(""), /baseUrl is required/);
    assert.equal(queryString({ a: "1", b: undefined, c: " ", d: "x y" }), "?a=1&d=x+y");
    assert.equal(queryString({ a: undefined }), "");
  });
});
