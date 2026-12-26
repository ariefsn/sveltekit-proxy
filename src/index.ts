import { error, type RequestEvent } from "@sveltejs/kit";
import type { Handle } from "@sveltejs/kit/hooks";

export type TProxyOnRequestParams = { request: Request };

export type TProxyOnResponseParams = TProxyOnRequestParams & { response: Response, duration: number };

export type TProxyOnErrorParams = { error: unknown, request: Request };

/** Where to read the client IP from when the app itself runs behind a proxy you control. */
export type TProxyForwardedHeaders =
  /** A header your proxy always sets to the client IP, such as `cf-connecting-ip` or `x-real-ip`. */
  | { ipHeader: string, trustedProxies?: never }
  /** Number of proxies in front of the app that add to `X-Forwarded-For`. */
  | { trustedProxies: number, ipHeader?: never };

export type TProxyHandleOptions = {
  /** Base URL of the upstream server. */
  target: string;
  /** Only allow requests to this origin. Requests with a different `Origin` header are rejected too. */
  origin?: string;
  /** Rewrite the path before forwarding. */
  rewrite?: (path: string) => string;
  /** Custom fetch function. */
  fetch?: typeof fetch;
  /** Replace the `Domain` of upstream cookies with this one, or remove it with `false`. */
  cookieDomain?: string | false;
  /** `'manual'` passes upstream redirects on to the client instead of following them. */
  redirect?: "follow" | "manual";
  /**
   * Send `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto` to the upstream server.
   * Pass an object if the app runs behind nginx, Caddy, Cloudflare or similar.
   */
  forwardedHeaders?: boolean | TProxyForwardedHeaders;
  /** Milliseconds to wait for the upstream server to start responding. */
  timeout?: number;
  onRequest?: (params: TProxyOnRequestParams) => Request | void | Promise<Request | void>;
  onResponse?: (params: TProxyOnResponseParams) => Response | void | Promise<Response | void>;
  onError?: (params: TProxyOnErrorParams) => Response | Error | void | Promise<Response | Error | void>;
};

export type TProxyHandle = (props: TProxyHandleOptions) => Handle;

/** Join target and path, making sure the path can never change the host or leave the target's own path. */
const buildUrl = (target: string, path: string, search: string) => {
  const base = new URL(target);
  const basePath = base.pathname.replace(/\/+$/, "");
  // Without a slash in between, "https://example.com" + "@evil.example" points to evil.example
  const separator = path === "" || path.startsWith("/") ? "" : "/";
  const prefix = path === "" ? target : target.replace(/\/+$/, "");
  const url = new URL(`${prefix}${separator}${path}${search}`);

  const insideTarget = url.pathname === basePath || url.pathname.startsWith(`${basePath}/`);
  if (url.origin !== base.origin || !insideTarget) error(400, "Bad Request.");
  return url;
};

const getClientIp = (event: RequestEvent, options: boolean | TProxyForwardedHeaders) => {
  const { headers } = event.request;
  let ip: string | null | undefined;
  if (typeof options === "object" && options.ipHeader !== undefined) {
    if (options.ipHeader.toLowerCase() === "x-forwarded-for") {
      throw new Error("sveltekit-proxy: use trustedProxies instead of ipHeader to read X-Forwarded-For.");
    }
    ip = headers.get(options.ipHeader);
  } else if (typeof options === "object") {
    const count = options.trustedProxies;
    if (!Number.isInteger(count) || count < 1) {
      throw new Error("sveltekit-proxy: trustedProxies must be a whole number of 1 or more.");
    }
    // Count from the right: the client can put anything it likes on the left
    ip = headers.get("x-forwarded-for")?.split(",").at(-count);
  }
  return ip?.trim() || event.getClientAddress();
};

/** Encodings that fetch decodes by itself. */
const DECODED_ENCODINGS = new Set(["gzip", "x-gzip", "deflate", "br", "zstd"]);

const isDecodedByFetch = (response: Response) => {
  const encoding = response.headers.get("content-encoding");
  if (!encoding || !response.body) return false;
  return encoding.split(",").every((e) => DECODED_ENCODINGS.has(e.trim().toLowerCase()));
};

/** Fix the headers the client can't use as they are. Returns the same response if there are none. */
const fixResponse = (response: Response, cookieDomain?: string | false) => {
  const decoded = isDecodedByFetch(response);
  const cookies = cookieDomain === undefined ? [] : response.headers.getSetCookie();
  if (!decoded && cookies.length === 0) return response;

  const headers = new Headers(response.headers);
  if (decoded) {
    // The body is no longer compressed, so these would make the client fail to read it
    headers.delete("content-encoding");
    headers.delete("content-length");
  }
  if (cookies.length > 0) {
    headers.delete("set-cookie");
    for (const cookie of cookies) {
      headers.append(
        "set-cookie",
        cookie.replace(/;\s*Domain=[^;]*/i, () => (cookieDomain ? `; Domain=${cookieDomain}` : "")),
      );
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

export const handleProxy: TProxyHandle = ({
  origin,
  target,
  rewrite,
  fetch: customFetch,
  cookieDomain,
  redirect,
  forwardedHeaders,
  timeout,
  onError,
  onResponse,
  onRequest,
}) => async ({ event }) => {
  // ✅ Strict origin check (optional but safer)
  if (origin) {
    const requestOrigin = event.request.headers.get("origin");
    if (event.url.origin !== origin || (requestOrigin !== null && requestOrigin !== origin)) {
      error(403, "Request Forbidden.");
    }
  }

  // ✅ Cleanly build new target URL
  const strippedPath = rewrite ? rewrite(event.url.pathname) : event.url.pathname;
  const proxiedUrl = buildUrl(target, strippedPath, event.url.search);

  // ✅ Overwrite any forwarded headers sent by the client, so they can't be faked
  let request = event.request;
  if (forwardedHeaders) {
    const headers = new Headers(request.headers);
    headers.set("x-forwarded-for", getClientIp(event, forwardedHeaders));
    headers.set("x-forwarded-host", event.url.host);
    headers.set("x-forwarded-proto", event.url.protocol.slice(0, -1));
    request = new Request(request, { headers });
  }

  // ✅ Create proxied request and call onRequest callback if provided
  request = (await onRequest?.({ request })) ?? request;
  if (redirect) request = new Request(request, { redirect });

  const finalFetch = customFetch || fetch;

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    let outgoing = request;
    let timeoutReached: Promise<never> | undefined;
    if (timeout !== undefined) {
      const controller = new AbortController();
      const timedRequest = new Request(request, {
        signal: AbortSignal.any([request.signal, controller.signal]),
      });
      outgoing = timedRequest;
      timeoutReached = new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          const reason = new DOMException(`No response within ${timeout} ms.`, "TimeoutError");
          controller.abort(reason);
          // Reject here too, for a custom fetch that ignores the signal. Using timedRequest
          // also keeps it in memory: signals derived from it are only weakly linked.
          reject(timedRequest.signal.reason ?? reason);
        }, timeout);
      });
    }

    const start = performance.now();
    const pending = finalFetch(proxiedUrl, outgoing);
    const upstream = await (timeoutReached ? Promise.race([pending, timeoutReached]) : pending);
    const end = performance.now();
    // Stop the timer once the response starts, so long streams are not cut off
    clearTimeout(timer);
    const duration = end - start;
    const response = fixResponse(upstream, cookieDomain);
    // ✅ Call onResponse callback; if it returns a Response, send that instead
    const maybeResponse = await onResponse?.({ response, request, duration });
    return maybeResponse ?? response;
  } catch (err) {
    clearTimeout(timer);
    // ✅ Call onError callback; Response recovers, Error replaces, void rethrows
    const handled = await onError?.({ error: err, request });
    if (handled instanceof Response) return handled;
    if (handled instanceof Error) throw handled;
    if (timedOut) error(504, "Upstream timed out.");
    throw err;
  }
}
