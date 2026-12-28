import { error, Handle } from "@sveltejs/kit";

export type TProxyOnRequestParams = { request: Request };

export type TProxyOnResponseParams = TProxyOnRequestParams & { response: Response, duration: number };

export type TProxyOnErrorParams = { error: unknown, request: Request };

export type TProxyHandleOptions = {
  target: string;
  origin?: string;
  rewrite?: (path: string) => string;
  fetch?: typeof fetch;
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

/** Encodings that fetch decodes by itself. */
const DECODED_ENCODINGS = new Set(["gzip", "x-gzip", "deflate", "br", "zstd"]);

const isDecodedByFetch = (response: Response) => {
  const encoding = response.headers.get("content-encoding");
  if (!encoding || !response.body) return false;
  return encoding.split(",").every((e) => DECODED_ENCODINGS.has(e.trim().toLowerCase()));
};

/** Fix the headers the client can't use as they are. Returns the same response if there are none. */
const fixResponse = (response: Response) => {
  if (!isDecodedByFetch(response)) return response;

  // The body is no longer compressed, so these would make the client fail to read it
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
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
  fetch:
  customFetch,
  onError,
  onResponse,
  onRequest,
}) => async ({ event }) => {
  // ✅ Strict origin check (optional but safer)
  if (origin && (event.url.origin !== origin)) {
    throw error(403, "Request Forbidden.");
  }

  // ✅ Cleanly build new target URL
  const strippedPath = rewrite ? rewrite(event.url.pathname) : event.url.pathname;
  const proxiedUrl = buildUrl(target, strippedPath, event.url.search);

  // ✅ Create proxied request and call onRequest callback if provided
  const newRequest = (await onRequest?.({ request: event.request })) ?? event.request;

  const finalFetch = customFetch || fetch;

  try {
    const start = performance.now();
    const upstream = await finalFetch(proxiedUrl, newRequest);
    const end = performance.now();
    const duration = end - start;
    const response = fixResponse(upstream);
    // ✅ Call onResponse callback; if it returns a Response, send that instead
    const maybeResponse = await onResponse?.({ response, request: newRequest, duration });
    return maybeResponse ?? response;
  } catch (err) {
    // ✅ Call onError callback; Response recovers, Error replaces, void rethrows
    const handled = await onError?.({ error: err, request: newRequest });
    if (handled instanceof Response) return handled;
    throw handled instanceof Error ? handled : err;
  }
}