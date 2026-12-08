// Validate browser origins before MCP dispatch to prevent cross-origin access and DNS rebinding.

export const DEFAULT_MAX_REQUEST_BYTES = 1024 * 1024;

const RATE_WINDOW_MS = 60_000;

const CORS_ALLOW_HEADERS =
  "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id";

const json = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export type OriginVerdict =
  | { readonly kind: "none" }
  | { readonly kind: "same" }
  | { readonly kind: "allowed"; readonly origin: string }
  | { readonly kind: "refused"; readonly response: Response };

// Use declared public origins because TLS proxies can hide the externally visible request origin.
export function checkOrigin(
  request: Request,
  allowedOrigins: readonly string[] = [],
  publicOrigins: readonly string[] = [],
): OriginVerdict {
  const origin = request.headers.get("origin");
  if (origin === null) return { kind: "none" };
  if (
    origin === new URL(request.url).origin ||
    publicOrigins.includes(origin)
  ) {
    return { kind: "same" };
  }
  if (allowedOrigins.includes(origin) || allowedOrigins.includes("*")) {
    return { kind: "allowed", origin };
  }
  return {
    kind: "refused",
    response: json(403, { error: "origin_not_allowed" }),
  };
}

export function checkHost(
  request: Request,
  allowedHosts: readonly string[] | undefined,
): Response | undefined {
  if (!allowedHosts) return undefined;
  const host = request.headers.get("host") ?? new URL(request.url).host;
  return allowedHosts.includes(host)
    ? undefined
    : json(403, { error: "host_not_allowed" });
}

export function corsHeaders(origin: string): Record<string, string> {
  return {
    "access-control-allow-origin": origin,
    "access-control-expose-headers": "mcp-session-id, www-authenticate",
    vary: "Origin",
  };
}

export function preflight(origin: string): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(origin),
      "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
      "access-control-allow-headers": CORS_ALLOW_HEADERS,
      "access-control-max-age": "600",
    },
  });
}

export function withHeaders(
  response: Response,
  headers: Record<string, string>,
): Response {
  const merged = new Headers(response.headers);
  for (const [name, value] of Object.entries(headers)) merged.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: merged,
  });
}

const tooLarge = (max: number): Response =>
  json(413, { error: "request_too_large", limit: max });

// Refuse oversized declared bodies before reading to avoid unnecessary memory use.
export async function capBody(
  request: Request,
  max: number,
): Promise<Request | Response> {
  const declared = Number(request.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > max) return tooLarge(max);
  if (!request.body) return request;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return tooLarge(max);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body,
  });
}

export interface RateLimitDecision {
  readonly allowed: boolean;

  readonly retryAfterMs: number;
}

// Hosts running several instances pass a shared store, so one caller's budget is counted once.
export interface RateLimitStore {
  hit(
    key: string,
    windowMs: number,
    limit: number,
  ): RateLimitDecision | Promise<RateLimitDecision>;
}

export interface RateLimitOptions {
  readonly perMinute: number;

  readonly now?: () => number;

  readonly store?: RateLimitStore;

  // A store outage admits requests by default: losing the limit is better than losing the service.
  readonly failClosed?: boolean;

  readonly onStoreError?: (error: unknown) => void;
}

// Sweep at most once a window so expired callers do not accumulate for the life of the process.
export function createMemoryRateLimitStore(
  now: () => number = Date.now,
): RateLimitStore {
  const windows = new Map<string, { start: number; count: number }>();
  let swept = now();
  return {
    hit(key, windowMs, limit) {
      const t = now();
      if (t - swept >= windowMs) {
        for (const [k, w] of windows)
          if (t - w.start >= windowMs) windows.delete(k);
        swept = t;
      }
      const window = windows.get(key);
      if (!window || t - window.start >= windowMs) {
        windows.set(key, { start: t, count: 1 });
        return { allowed: true, retryAfterMs: 0 };
      }
      window.count += 1;
      return window.count <= limit
        ? { allowed: true, retryAfterMs: 0 }
        : { allowed: false, retryAfterMs: window.start + windowMs - t };
    },
  };
}

const limited = (retryAfterMs: number): Response =>
  json(
    429,
    { error: "rate_limited" },
    { "retry-after": String(Math.max(Math.ceil(retryAfterMs / 1000), 1)) },
  );

export function createRateLimiter(
  options: RateLimitOptions,
): (callerId: string) => Promise<Response | undefined> {
  const store = options.store ?? createMemoryRateLimitStore(options.now);
  return async (callerId) => {
    let decision: RateLimitDecision;
    try {
      decision = await store.hit(callerId, RATE_WINDOW_MS, options.perMinute);
    } catch (error) {
      options.onStoreError?.(error);
      return options.failClosed
        ? json(503, { error: "rate_limit_unavailable" })
        : undefined;
    }
    return decision.allowed ? undefined : limited(decision.retryAfterMs);
  };
}
