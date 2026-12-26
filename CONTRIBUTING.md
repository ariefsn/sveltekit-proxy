# Contributing

Thanks for helping out! Bug fixes, docs corrections and small features are all welcome. For a new option or a larger change, please [open an issue](https://github.com/ariefsn/sveltekit-proxy/issues) first so we can agree on the API.

## Setup

You need [Bun](https://bun.sh) 1.5.0 or newer and Node.js. Fork the repo, clone your fork, then:

```sh
bun install
bun run test:watch
```

## Before you open a pull request

```sh
bun run typecheck
bun run test    # not `bun test`, which starts Bun's own test runner
bun run build
```

CI runs the same three checks on every pull request.

## Code conventions

- **Keep it small.** The library lives in `src/index.ts` and has no runtime dependencies. `@sveltejs/kit` is a peer dependency.
- **Don't break existing options.** New options are optional, and leaving them out keeps the current behaviour.
- **Tests don't use the network.** Pass a fake `fetch` to `handleProxy`, as in `src/index.test.ts`.
- **Document options.** Add new ones to the options table in `README.md`.

## Pull requests

- Open the pull request against `main`, and keep it to one topic.
- Add a test that fails without your change when you fix a bug.
- Use [Conventional Commits](https://www.conventionalcommits.org), for example `fix: keep the query string when rewriting`.
- Leave the version in `package.json` alone. Maintainers bump it at release time.

## Releasing (maintainers)

1. Bump `version` in `package.json`.
2. Add a dated section to `CHANGELOG.md`: `## [x.y.z] - YYYY-MM-DD`.
3. Merge to `main`. The [publish workflow](.github/workflows/publish.yml) publishes to npm, then creates the tag and the GitHub Release from that section. A version that already has a tag is skipped.
