# Changelog

All notable changes to this project are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - 2026-12-26

Support for SvelteKit 3, four new options, a stricter origin guard, a security fix, and a fix for compressed responses.

### Security

- A crafted path could send the request, including its cookies, to another host when `rewrite` returned a path without a leading slash. This affected the common `path.replace('/api', '')`: `/api@evil.example` went to `evil.example`. Requests now always stay on the `target` host, and inside its path if it has one. All earlier versions are affected.

### Breaking

- Requires SvelteKit 3 (`@sveltejs/kit` `^3.0.0`) and Node.js 24 or newer. If you use SvelteKit 2, stay on `sveltekit-proxy@2`.
- The `origin` option now also rejects requests whose `Origin` header differs from it. Before, it only checked the app's own URL. Requests without the header still pass, and nothing changes if you don't set `origin`.

### Added

- `cookieDomain`: replace the `Domain` of upstream cookies, or remove it with `false`.
- `redirect`: use `'manual'` to pass upstream redirects and their cookies on to the client.
- `forwardedHeaders`: send `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto` to the target. Behind nginx, Caddy or Cloudflare, use `{ ipHeader }` or `{ trustedProxies }` to send the visitor's real IP address.
- `timeout`: stop waiting for a target that does not start responding, and answer with `504`.

### Fixed

- Compressed responses could not be read by the client. `fetch` decompresses the body, but the proxy still sent the original `Content-Encoding` and `Content-Length`.

### Changed

- The `Handle` type now comes from `@sveltejs/kit/hooks`, where SvelteKit 3 moved it.

### Docs

- SvelteKit 3 also passes expected errors to `handleError`, including the proxy's `403` and `504`. The README now mentions this.

### Internal

- Updated to TypeScript 6 and tsup 9. Releases are published through npm trusted publishing, without a token.

## [2.0.0] - 2026-12-26

From this release on, the major version follows SvelteKit's, so 2.x is for SvelteKit 2.

### Breaking

- `@sveltejs/kit` is now a peer dependency (`^2.0.0`) instead of a regular dependency. SvelteKit apps already have it installed, so most projects need no change. The options and proxy behaviour are the same as in 1.1.0.

### Fixed

- The package no longer installs its own copy of `@sveltejs/kit` when the app uses a different version. With two copies, SvelteKit does not recognise the origin guard's `403` and responds with `500`.
- README: the `onError` example shadowed SvelteKit's `error()` helper with the callback's `error` parameter.

### Internal

- Switched from Yarn to Bun, and added a `typecheck` script.
- Added GitHub Actions: checks on every pull request, and automatic npm publishing with provenance when the version changes on `main`.

## [1.1.0] – 2026-04-28

### Added

- `onResponse` may now return a `Response` to send a modified version to the client (e.g. rewrite `Set-Cookie` headers, transform the body, change status). Returning nothing keeps the original response. Resolves [#2](https://github.com/ariefsn/sveltekit-proxy/issues/2).
- `onError` may now return a `Response` to recover from a fetch failure with a fallback, or return an `Error` to replace the thrown error (e.g. wrap with SvelteKit's `error(502, ...)`). Returning nothing rethrows the original.
- All three callbacks (`onRequest`, `onResponse`, `onError`) now support async returns, so consumers can do async token refresh, body signing, fallback fetches, etc.

### Changed

- `onRequest` return type widened from `Request` to `Request | void | Promise<Request | void>`. Logging-only callbacks no longer need to return the request.
- Internal: switched the `onRequest` fallback from `||` to `??` so a falsy return doesn't accidentally drop the modified request.

### Tests

- Added a vitest test suite covering URL construction, the origin guard, and all three callback contracts (sync return, void return, async return, recovery, replacement). Run with `yarn test`.

### Docs

- README options table and example block updated to reflect the new return-to-influence semantics. Added a `Development` section.
- Renamed `ReadMe.md` → `README.md` for convention.
- Added a `LICENSE` file (MIT) and corrected `package.json` license field from `ISC` to `MIT` to match the README footer.

### Notes

This release is fully backward-compatible. Existing callbacks that return `void` (logging, metrics) continue to work unchanged.

## [1.0.3] – 2025-10-13

### Fixed

- `onRequest` callback handling.

## [1.0.0] – [1.0.2] – 2024-07-31

### Added

- Initial release of `handleProxy` with `target`, `origin`, `rewrite`, `fetch`, `onRequest`, `onResponse`, and `onError` options.

[3.0.0]: https://github.com/ariefsn/sveltekit-proxy/compare/v2.0.0...v3.0.0
[2.0.0]: https://github.com/ariefsn/sveltekit-proxy/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/ariefsn/sveltekit-proxy/compare/v1.0.3...v1.1.0
