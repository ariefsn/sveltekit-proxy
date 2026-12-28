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

- Open the pull request against `main`, or against `v2` if it only concerns 2.x, and keep it to one topic.
- Add a test that fails without your change when you fix a bug.
- Use [Conventional Commits](https://www.conventionalcommits.org), for example `fix: keep the query string when rewriting`.
- Leave the version in `package.json` alone. Maintainers bump it at release time.

## Releasing 2.x (maintainers)

2.x is released from the `v2` branch by pushing a tag. Pushing the branch alone publishes nothing.

1. Bump `version` in `package.json`.
2. Add a dated section to `CHANGELOG.md`: `## [2.x.y] - YYYY-MM-DD`.
3. Push `v2` and wait for CI to pass.
4. Tag that commit and push the tag: `git tag v2.x.y && git push origin v2.x.y`.

The [publish workflow](.github/workflows/publish.yml) publishes to npm under the tag `version-2`, then creates the GitHub Release from the changelog section. `latest` stays on the newest major version, on npm and on GitHub.
