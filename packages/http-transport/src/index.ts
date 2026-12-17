/**
 * The workspace's one HTTP transport (LLD-foundry-configurator-and-console, section 1.1): the fetch port, the bearer-token
 * and timeout decorators, the JSON request Adapter and its typed error, shared by every typed client (Fabric Studio's
 * `fabric-validation-client`, and `foundry-client`). It knows no service's routes or error vocabulary and imports no React.
 */

/** Port: the response shape a client reads; a subset of the Fetch API's `Response` so tests and hosts can supply their own. */
export type FetchResponseLike = {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly json: () => Promise<unknown>;
  /** The body's bytes, for a binary download ({@link HttpTransport.requestBytes}); absent where a host cannot read them. */
  readonly arrayBuffer?: () => Promise<ArrayBuffer>;
};

/** Port: the request shape a client sends; a subset of the Fetch API's `fetch` (string headers and body, abort signal). */
export type FetchLike = (
  input: string,
  init?: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
    readonly signal?: AbortSignal;
  }
) => Promise<FetchResponseLike>;

/**
 * Port: the host's access-token source (`props.auth.getAccessToken`). It is called once per request so rotating tokens are
 * always fresh, and the transport never caches or persists what it returns. Absent when identity is not in the contract.
 */
export type AccessTokenProvider = () => Promise<string>;

/** The HTTP methods the typed clients use. */
export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

/**
 * Typed error for a non-2xx answer. `body` is the service's parsed JSON error envelope, or `undefined` when it sent none;
 * each client reads its own service's envelope from it, usually through a subclass (for example Fabric Studio's
 * `StudioApiError`).
 */
export class HttpApiError extends Error {
  /**
   * @param message the request line and status, `<service> failed: <METHOD> <path> HTTP <status> <statusText>`.
   * @param status  the HTTP status.
   * @param body    the parsed JSON body, or undefined when there was none.
   */
  constructor(message: string, readonly status: number, readonly body: unknown) {
    super(message);
    this.name = "HttpApiError";
  }
}

/** Factory port: builds the client's own error type for a non-2xx answer, so `instanceof` checks keep working per client. */
export type HttpApiErrorFactory = (message: string, status: number, body: unknown) => HttpApiError;

/** Configuration of {@link createHttpTransport}. */
export type HttpTransportOptions = {
  /** The service's base URL; required and non-blank. A trailing `/` is removed. */
  readonly baseUrl: string;
  /** The fetch implementation; `globalThis.fetch` when absent. One of the two is required. */
  readonly fetch?: FetchLike;
  /** The host's token source; when absent no `Authorization` header is sent. */
  readonly getAccessToken?: AccessTokenProvider;
  /** Per-request timeout in ms: absent uses `defaultRequestTimeoutMs`, 0 disables it. */
  readonly requestTimeoutMs?: number;
  /** The client's default timeout in ms. */
  readonly defaultRequestTimeoutMs: number;
  /** The service as messages name it, for example `Fabric Studio API`. */
  readonly serviceName: string;
  /** Builds the error for a non-2xx answer; {@link HttpApiError} when absent. */
  readonly createError?: HttpApiErrorFactory;
};

/** A configured transport: the normalized base URL, one JSON request at a time, and binary downloads. */
export type HttpTransport = {
  /** The base URL without its trailing `/`, for clients that build a URL they hand to something else (an event stream). */
  readonly baseUrl: string;
  /**
   * Adapter: one JSON request to `baseUrl + path`. A non-2xx answer throws the configured error with the service's parsed
   * body; a 204 answer resolves to undefined.
   */
  readonly request: <T>(method: HttpMethod, path: string, body?: unknown, headers?: Record<string, string>) => Promise<T>;
  /**
   * Adapter: one `GET` of a binary body (a ZIP download) through the same decorators, so the bearer token travels exactly
   * when the host supplies one. A non-2xx answer throws as {@link request} does.
   */
  readonly requestBytes: (path: string, headers?: Record<string, string>) => Promise<Uint8Array>;
};

/**
 * Factory: composes the transport in a fixed order. It checks the fetch implementation, wraps it in the bearer decorator,
 * then in the timeout decorator, so the token is fetched inside the timeout. Then it normalizes the base URL. A missing
 * fetch, a bad timeout or a blank base URL is a configuration error, thrown here rather than on the first request.
 */
export function createHttpTransport(options: HttpTransportOptions): HttpTransport {
  const fetchImpl = options.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
  if (!fetchImpl) {
    throw new Error("fetch implementation is required");
  }
  const guardedFetch = createTimeoutFetch(
    createBearerFetch(fetchImpl, options.getAccessToken),
    normalizeRequestTimeoutMs(options.requestTimeoutMs, options.defaultRequestTimeoutMs),
    options.serviceName
  );
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const createError: HttpApiErrorFactory = options.createError ?? ((message, status, body) => new HttpApiError(message, status, body));
  return {
    baseUrl,
    request: <T>(method: HttpMethod, path: string, body?: unknown, headers?: Record<string, string>) =>
      requestJson<T>(guardedFetch, baseUrl, options.serviceName, createError, method, path, body, headers),
    requestBytes: (path: string, headers?: Record<string, string>) =>
      requestBinary(guardedFetch, baseUrl, options.serviceName, createError, path, headers)
  };
}

/**
 * Decorator: adds the host's bearer token to every request. Without a provider the request goes out unchanged, with no
 * `Authorization` header, which is the defined behavior when identity is not in the contract. With one, each request
 * gets a fresh token: an empty token is refused before anything is sent, and a request aborted while the token was being
 * fetched is not sent.
 */
export function createBearerFetch(fetchImpl: FetchLike, getAccessToken?: AccessTokenProvider): FetchLike {
  if (!getAccessToken) return fetchImpl;
  return async (url, init) => {
    const token = await getAccessToken();
    if (!token.trim()) throw new Error("Host authentication returned an empty access token");
    if (init?.signal?.aborted) throw new Error("Request was cancelled before authentication completed");
    return fetchImpl(url, { ...init, headers: { ...init?.headers, Authorization: `Bearer ${token}` } });
  };
}

/**
 * Decorator: wraps the fetch implementation with an AbortController and a Promise race, so transports that honor abort and
 * transports that merely stall both release the UI. The body read (`json()`, or `arrayBuffer()` when the response has
 * one) is bounded again by the same timeout.
 * `undefined` returns the fetch unchanged.
 */
export function createTimeoutFetch(fetchImpl: FetchLike, timeoutMs: number | undefined, serviceName: string): FetchLike {
  if (timeoutMs === undefined) {
    return fetchImpl;
  }
  return async (input, init) => {
    const controller = new AbortController();
    const fetchPromise = fetchImpl(input, { ...(init ?? {}), signal: controller.signal });
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        const error = new Error(`${serviceName} timed out after ${timeoutMs} ms: ${init?.method ?? "GET"} ${input}`);
        reject(error);
        controller.abort(error);
      }, timeoutMs);
    });
    try {
      const response = await Promise.race([fetchPromise, timeoutPromise]);
      const bodyTimeout = `${serviceName} response body timed out after ${timeoutMs} ms: ${init?.method ?? "GET"} ${input}`;
      const readBytes = response.arrayBuffer;
      return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        json: () => withTimeout(response.json(), timeoutMs, bodyTimeout, error => controller.abort(error)),
        ...(readBytes ? {
          arrayBuffer: () => withTimeout(readBytes.call(response), timeoutMs, bodyTimeout, error => controller.abort(error))
        } : {})
      };
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
    }
  };
}

/**
 * Guard: normalizes a client's request timeout. Absent gives the client's default. Zero disables the guard, for callers
 * that own cancellation themselves. Negative or non-finite values are configuration errors. Anything else is truncated to
 * a whole number of milliseconds, at least 1.
 */
export function normalizeRequestTimeoutMs(timeoutMs: number | undefined, defaultMs: number): number | undefined {
  if (timeoutMs === undefined) {
    return defaultMs;
  }
  if (!Number.isFinite(timeoutMs)) {
    throw new Error("requestTimeoutMs must be finite");
  }
  if (timeoutMs < 0) {
    throw new Error("requestTimeoutMs must be zero or positive");
  }
  if (timeoutMs === 0) {
    return undefined;
  }
  return Math.max(1, Math.trunc(timeoutMs));
}

/** URL helper: normalizes a base URL once, so route paths can be appended safely. A blank URL is a configuration error. */
export function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (trimmed.length === 0) {
    throw new Error("baseUrl is required");
  }
  return trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
}

/**
 * URL helper: builds a query string from optional filter values. Blank and absent values are left out, so URLs stay
 * deterministic for tests and logs; with nothing left it returns an empty string.
 */
export function queryString(values: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined && value.trim() !== "") {
      params.set(key, value);
    }
  });
  const encoded = params.toString();
  return encoded === "" ? "" : `?${encoded}`;
}

/**
 * Timeout decorator for a promise: bounds deferred response-body parsing as well as the initial header fetch, so callers
 * do not wait forever after a proxy or backend has already opened a 2xx response.
 */
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
  onTimeout?: (error: Error) => void
): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      const error = new Error(message);
      onTimeout?.(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

/**
 * Adapter: one binary download. It sends no `Content-Type`, since there is no body; a non-2xx answer throws the client's
 * error with the parsed JSON body, as {@link requestJson} does; a response that cannot give its bytes is refused.
 */
async function requestBinary(
  fetchImpl: FetchLike,
  baseUrl: string,
  serviceName: string,
  createError: HttpApiErrorFactory,
  path: string,
  headers?: Record<string, string>
): Promise<Uint8Array> {
  const response = await fetchImpl(`${baseUrl}${path}`, { method: "GET", headers: { ...(headers ?? {}) } });
  if (!response.ok) {
    let errorBody: unknown;
    try {
      errorBody = await response.json();
    } catch {
      errorBody = undefined; // No JSON body: the status alone describes the failure.
    }
    throw createError(`${serviceName} failed: GET ${path} HTTP ${response.status} ${response.statusText}`, response.status, errorBody);
  }
  if (!response.arrayBuffer) throw new Error(`${serviceName} cannot read binary responses`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Adapter: one JSON request. A non-2xx answer throws the client's error with the parsed body; when the body is not JSON,
 * the status alone describes the failure. A 204 answer has no body and resolves to undefined.
 */
async function requestJson<T>(
  fetchImpl: FetchLike,
  baseUrl: string,
  serviceName: string,
  createError: HttpApiErrorFactory,
  method: HttpMethod,
  path: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<T> {
  const requestHeaders = { "Content-Type": "application/json", ...(headers ?? {}) };
  const init: Parameters<FetchLike>[1] = body === undefined
    ? { method, headers: requestHeaders }
    : { method, headers: requestHeaders, body: JSON.stringify(body) };

  const response = await fetchImpl(`${baseUrl}${path}`, init);
  if (!response.ok) {
    let errorBody: unknown;
    try {
      errorBody = await response.json();
    } catch {
      errorBody = undefined; // No JSON body: the status alone describes the failure.
    }
    throw createError(`${serviceName} failed: ${method} ${path} HTTP ${response.status} ${response.statusText}`,
      response.status, errorBody);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
