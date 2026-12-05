# Contributing

The library is TypeScript with no runtime dependencies. You need Node 22.

```sh
npm ci
npm run typecheck
npm test
```

## Tests and coverage

`npm test` runs the Vitest suite; `npm run test:coverage` measures coverage as CI does. CI also sends coverage to
[SonarCloud](https://sonarcloud.io/summary/new_code?id=jwcarman_a2ui-surface-schema), where the quality gate must
pass.

The tests check outputs and problem messages exactly. They read A2UI's v1.0 basic catalog and its examples from
`@a2ui/web_core` (a dev dependency, Apache-2.0), so inference is tested against the real thing.

## Mutation testing

`npm run mutate` runs [Stryker](https://stryker-mutator.io) with its Vitest runner. It changes the source one small
mutation at a time and checks that some test fails each time. It takes a few minutes, so it isn't part of CI; run it
before a change that touches the walker.

It runs incrementally: results are kept in `reports/stryker-incremental.json`, and the next run tests again only the
mutants whose source or covering tests changed. It can't see other changes (the catalog JSON the tests read, the
extension's schema, a dependency update), so `npm run mutate:full` tests every mutant; run it before a release.

The run fails below a score of 100%. A few mutants can't change any output (an index list for a pointer with no `*`,
say). Those are marked in the source with a `Stryker disable` comment that says why. Anything else that survives
needs a test.

## The docs

This site is [MkDocs Material](https://squidfunk.github.io/mkdocs-material/), built from `docs/` and published to
GitHub Pages when `main` changes. To preview it:

```sh
python3 -m venv .venv && . .venv/bin/activate
pip install --require-hashes -r docs/requirements.txt
mkdocs serve
```

`docs/requirements.txt` pins every package by hash. After changing `docs/requirements.in`, regenerate it with the
`uv pip compile` command at the top of that file.

`docs/schema` links to `schema/`, so the extension's JSON Schema is served from the site at a stable URL.

## Releasing

A release is a GitHub Release whose tag is the version with a `v` (`v0.1.0`; `v0.1.0-rc.1` for a pre-release, which
npm gets under the `next` dist-tag). Before creating it, rename `## [Unreleased]` in `CHANGELOG.md` to the version and
date. The Release workflow checks the tag and the changelog, runs the tests, rehearses the publish, then publishes to
npm with trusted publishing (no token; provenance is attached).
