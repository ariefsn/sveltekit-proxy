<div align="center">
  <img src="https://raw.githubusercontent.com/ariefsn/sveltekit-proxy/main/assets/logo.svg" alt="sveltekit-proxy logo" width="140" height="140" />
</div>

# SvelteKit Proxy

A lightweight proxy utility for **SvelteKit** applications.  
Since the built-in [Vite server proxy](https://vitejs.dev/config/server-options#server-proxy) only works in **development mode**,  
this package provides a simple way to proxy requests **in production** using SvelteKit's `hooks.server.ts`.

## Compatibility

The major version follows SvelteKit's major version.

| SvelteKit | sveltekit-proxy | Install |
|---|---|---|
| 3.x | 3.x (Node 24+) | `npm install sveltekit-proxy@3` |
| 2.x | 2.x | `npm install sveltekit-proxy@2` |

`@sveltejs/kit` is a peer dependency, so the package uses the copy your app already has.

## How to

1. Install

    ```shell
    npm install sveltekit-proxy
    # or
    yarn add sveltekit-proxy
    # or
    bun add sveltekit-proxy
    ```

2. Forward a path in `src/hooks.server.ts`

    ```typescript
    import type { Handle } from '@sveltejs/kit/hooks';
    import { handleProxy } from 'sveltekit-proxy';

    const api = handleProxy({
      target: 'https://api.example.com',
      rewrite: (path) => path.replace('/api', ''), // /api/users → /users
    });

    export const handle: Handle = async ({ event, resolve }) => {
      const { pathname } = event.url;

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        return api({ event, resolve });
      }

      return resolve(event);
    };
    ```

3. Use more options

    ```typescript
    // hooks.server.ts
    import type { Handle } from '@sveltejs/kit/hooks';
    import { handleProxy } from 'sveltekit-proxy';

    export const handle: Handle = async ({ event, resolve }) => {
      const { pathname } = event.url;

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        return handleProxy({
          target: 'https://example.com',
          rewrite: (path) => path.replace('/api', ''),
          origin: 'https://your-app-domain.com',
          cookieDomain: false, // let cookies bind to your own domain
          timeout: 10_000,
          onRequest: ({ request }) => {
            // Optionally modify the request before forwarding.
            // Return nothing to forward the original.
            const headers = new Headers(request.headers);
            headers.set('x-proxied-by', 'sveltekit-proxy');
            return new Request(request, { headers });
          },
          onResponse: ({ response, duration }) => {
            console.log(`[Proxy] ${response.status} in ${duration.toFixed(2)}ms`);
            // Return a new Response to change it, or nothing to forward the original.
          },
          onError: ({ error, request }) => {
            console.error('[Proxy Error]', error, request.url);
            // Optionally recover with a fallback Response:
            // return new Response(JSON.stringify({ error: 'upstream unavailable' }), {
            //   status: 502, headers: { 'content-type': 'application/json' },
            // });
            // Or replace the thrown error (e.g., wrap with SvelteKit's error helper):
            // import { error as httpError } from '@sveltejs/kit';
            // httpError(502, 'Upstream unavailable'); // throws
          },
        })({ event, resolve });
      }

      return resolve(event);
    };
    ```

4. Options

  | Name  | Description  | Required | Default  |
  |---|---|---|---|
  | `target`  | Target proxy URL. It may include a path, and requests that would leave that path get a `400`. | Yes |   |
  | `origin` | Your app's origin. Requests to another origin, or with a different `Origin` header, get a `403`. Requests without that header, such as from `curl`, still pass, so this does not replace authentication. Leave empty to allow all. | No  | `undefined` |
  | `rewrite` | Rewrite the `path` | No  | `undefined` |
  | `fetch` | Custom fetch function | No  | `undefined` |
  | `cookieDomain` | Replace the `Domain` of upstream `Set-Cookie` headers with this value, or remove it with `false`. | No  | `undefined` |
  | `redirect` | `'manual'` passes upstream redirects and their cookies on to the client, with `Location` unchanged. `'follow'` follows them on the server. | No  | `'follow'` |
  | `forwardedHeaders` | Send `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto` to the target. Values sent by the client are overwritten. Behind another proxy, pass an object: see [Behind a proxy](#behind-a-proxy). | No  | `false` |
  | `timeout` | Milliseconds to wait for the target to start responding. After that `onError` is called, and the client gets a `504` unless it handles the error. | No  | `undefined` |
  | `onRequest` | Callback to modify the outgoing Request. Return a `Request` to forward the modified version, or return nothing to forward the original. Async-friendly. | No  | `undefined` |
  | `onResponse` | Callback after receiving the upstream response. Return a `Response` to send a modified version to the client, or return nothing to forward the original. Async-friendly. | No  | `undefined` |
  | `onError` | Callback when fetch fails or throws. Return a `Response` to recover with a fallback, return an `Error` to replace the thrown error, or return nothing to rethrow the original. Async-friendly. | No  | `undefined` |

## Examples

### Login with redirects and cookies

Pass the upstream redirect on to the browser, and let its cookies bind to your own domain:

```typescript
const auth = handleProxy({
  target: 'https://auth.example.com',
  redirect: 'manual',
  cookieDomain: false,
});
```

`Location` is not changed, so an absolute URL still points to the upstream server.

### Server-Sent Events

Streams need no extra setup. If nginx is in front of your app, turn off `proxy_buffering` for this path.

```typescript
const events = handleProxy({
  target: 'https://events.example.com',
  timeout: 5_000, // only covers the wait for the stream to start
});
```

### More than one target

```typescript
const targets = {
  '/api': handleProxy({ target: 'https://api.example.com', rewrite: (path) => path.replace('/api', '') }),
  '/files': handleProxy({ target: 'https://files.example.com' }),
};

export const handle: Handle = async ({ event, resolve }) => {
  const { pathname } = event.url;

  for (const [prefix, proxy] of Object.entries(targets)) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return proxy({ event, resolve });
    }
  }

  return resolve(event);
};
```

## Notes

- The function returns a valid SvelteKit Handle — you can compose it inside your main handle chain.
- Requests always stay on the `target` host, whatever the path or `rewrite` result.
- A rejected origin throws SvelteKit's `error(403)`, and a timeout throws `error(504)`. SvelteKit 3 passes expected errors like these to your `handleError` hook too.
- Streaming responses work, including Server-Sent Events. `timeout` only covers the wait for the response to start.
- WebSockets are not supported: SvelteKit's `handle` hook does not receive them. Route them to the target in nginx, Caddy or Cloudflare instead.
- Request objects are immutable; to modify headers or body, return a new Request instance inside onRequest.

## Behind a proxy

With `forwardedHeaders: true`, `X-Forwarded-For` is the address from SvelteKit's `getClientAddress()`. If your app runs behind nginx, Caddy or Cloudflare, that can be the proxy's address instead of the visitor's. Tell `handleProxy` where to find the real one:

| In front of your app | Setting |
|---|---|
| Cloudflare | `forwardedHeaders: { ipHeader: 'cf-connecting-ip' }` |
| nginx with `proxy_set_header X-Real-IP $remote_addr;` | `forwardedHeaders: { ipHeader: 'x-real-ip' }` |
| nginx with `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` | `forwardedHeaders: { trustedProxies: 1 }` |
| Caddy `reverse_proxy` | `forwardedHeaders: { trustedProxies: 1 }` |

`trustedProxies` is the number of proxies that add to `X-Forwarded-For`, counted from the right. If the header is missing, `getClientAddress()` is used.

> [!WARNING]
> Only use these settings if visitors cannot reach your app directly. Otherwise they can send the header themselves and fake their IP address.

## Development

Requires [Bun](https://bun.sh) 1.5.0 or newer.

```shell
bun install
bun run typecheck     # tsc --noEmit
bun run test          # run the vitest suite once (not `bun test`)
bun run test:watch    # watch mode
bun run build         # tsup → dist/
```

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](https://github.com/ariefsn/sveltekit-proxy/blob/main/CONTRIBUTING.md) for setup, conventions and the checks to run before opening a pull request.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) on GitHub.

🧱 License

MIT © 2025–2026 — Crafted for SvelteKit developers. See [LICENSE](LICENSE).