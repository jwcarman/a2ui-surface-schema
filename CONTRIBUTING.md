# Contributing to a2ui-surface-schema

Thanks for your interest in contributing! Pull requests, issues, and feedback are all welcome.

## How to Contribute

### Reporting Bugs

If you find a bug, please open an issue and include:
- A clear description of the problem
- The catalog (or sidecar) and surface components that show it, trimmed to the smallest that still do
- Expected vs actual behavior: the schema or problems you expected, and the ones you got
- The library version and Node version

### Requesting Features

Before opening a feature request, check whether one already exists. If not, open a new issue and include:
- A description of the proposed feature
- Why it would be useful
- Any relevant use cases, example annotations or surfaces

### Submitting a Pull Request

1. **Fork** the repository and create a new branch from `main`
2. Make your changes, with tests
3. Run the checks:
   ```bash
   npm ci
   npm run check     # format, typecheck, lint and tests, as CI runs them
   npm run mutate    # if you changed src/: the score must stay at 100%
   ```
4. Open a pull request and describe your changes

For larger changes, please open an issue first to discuss the approach.

## Testing

The [contributing guide](https://jwcarman.github.io/a2ui-surface-schema/contributing/) on the docs site covers the
tests, coverage, mutation testing and the docs in detail.

New features need tests for their core logic. A change to what the library accepts, refuses or reports needs tests
for both sides, with outputs and problem messages checked exactly.

## Code Style and Conventions

- **TypeScript, strict**: `npm run typecheck` must pass with no errors
- **Lint and format**: `npm run lint` must pass, and `npm run format` formats the code with Prettier
- **No suppressions**: no `@ts-ignore`, `@ts-expect-error` or `eslint-disable`; fix the underlying issue instead. A
  `Stryker disable` comment is only for a mutant that can't change any output, and says why
- **No star imports**: no `import * as`; import each name you use
- **Untrusted input stays untrusted**: surfaces come from agents, and catalogs and sidecars may too. Look up keys as
  own properties, and turn anything unexpected into a problem, never a crash or a hang
- **Docs**: a change to the public API or behavior updates the docs in `docs/` and the `[Unreleased]` section of
  `CHANGELOG.md`

### Commit Messages

Write a short, imperative summary of what changed, e.g.:
- `Read a oneOf union as bindable, as the basic catalog writes Icon.name`
- `Harden the walk against hostile surfaces`

## Community Standards

We strive to foster a welcoming and respectful community. By participating, you agree to abide by our
[Code of Conduct](CODE_OF_CONDUCT.md).

## License

By contributing to this project, you agree that your contributions will be licensed under the Apache License 2.0.
