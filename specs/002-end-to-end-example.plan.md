# End-to-End Example Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A runnable `examples/end-to-end/` that shows the server-side code a newcomer writes with this library:
check the agent's output before it's sent, and the user's action when it comes back.

**Architecture:** One surface (`surface.json`) on A2UI's basic catalog. `server.ts` holds four exported functions a
reader copies; `run.ts` runs them on good and bad cases and prints the outcomes. A Vitest test runs the same cases so
CI catches a stale example. The example imports the package by its published name; Vitest and `tsc` map that name to
`src/`, and `npm run example` builds first so Node resolves it to `dist/` (a package may import itself by name).

**Tech Stack:** TypeScript run by Node's own type stripping (Node ≥ 22.18), Ajv 2020 + `ajv-formats`, Vitest.

**Spec:** `specs/002-end-to-end-example.md`

## Global Constraints

- No star imports; never suppress warnings; lines ≤ 120 characters.
- The example imports `@jwcarman/a2ui-surface-schema`, never `../../src`, so it pastes into a real server as it is.
- Relative imports in `examples/` carry their `.ts` extension (Node's type stripping needs it); no TypeScript-only
  runtime syntax (enums, parameter properties, namespaces).
- The catalog is A2UI's v1.0 basic catalog, read from
  `node_modules/@a2ui/web_core/src/v1_0/schemas/catalogs/basic/catalog.json` (web_core's `exports` don't include it),
  with `BASIC_CATALOG_SIDECAR`.
- Messages match A2UI v1.0: an action is `{ version: "1.0", action: { name, surfaceId, sourceComponentId, timestamp,
  context } }`; a data model sent with it is `{ version: "1.0", surfaces: { <surfaceId>: model } }`.

## Review Focus

- An `updateDataModel` with a `path` deeper than the model has so far (`/contact/topics` before `/contact` exists):
  the update builds the objects on the way, as the renderer does, then the whole model is checked.
- An `updateDataModel` with no `value`: A2UI reads that as removing the path; the key is deleted, then checked.
- An action whose `surfaceId` isn't this surface's: refused, not checked against the wrong schemas.
- A data model message that doesn't hold this surface: refused, since `submit` can't be checked.
- `beforeSend` never changes the model it's given: the caller keeps its last good model when an update is refused.

Each has a test in the task that owns the code.

---

### Task 1: Wiring, the surface, and `prepare`

**Files:**
- Create: `examples/end-to-end/surface.json`, `examples/end-to-end/server.ts`, `test/example.test.ts`
- Modify: `tsconfig.json` (`include` adds `"examples"`; `compilerOptions.paths` maps `"@jwcarman/a2ui-surface-schema"` to
  `["./src/index.ts"]`; `allowImportingTsExtensions: true`), `tsconfig.build.json` (`allowImportingTsExtensions:
  false`, since it emits), `vitest.config.ts` (`resolve.alias` maps the package name to `src/index.ts`)

**Interfaces:**
- Produces, in `server.ts`:
  - `interface Issue { at: string; message: string }`: one reason something was refused.
  - `type Outcome<T> = { ok: true; value: T } | { ok: false; issues: Issue[] }`.
  - `interface Surface { surfaceId: string; components: SurfaceComponent[] }`.
  - `interface Prepared { surfaceId: string; populate: ValidateFunction; submit: ValidateFunction;
    events: Record<string, ValidateFunction> }` (`ValidateFunction` from `ajv`).
  - `prepare(surface: Surface): Outcome<Prepared>`.

- [ ] **Step 1: Write `surface.json`**: `surfaceId` `"contact"`; components, in order:
  - `root` Column, children `heading`, `reference`, `name`, `email`, `topics`, `callback`, `save`;
  - `heading` Text, `text` bound to `/contact/displayName`; `reference` Text, `text` bound to `/contact/id`;
  - `name` TextField, label `"Name"`, `value` `/contact/name`, `@checks`: `required` and `length` with `max: 80`;
  - `email` TextField, label `"Email"`, `value` `/contact/email`, `@checks`: `email`;
  - `topics` ChoicePicker, label `"Topics"`, `variant` `"multipleSelection"`, options `{ label: "News", value: "news" }`
    and `{ label: "Offers", value: "offers" }`, `value` `/contact/topics`;
  - `callback` DateTimeInput, label `"Call me back"`, `enableDate` and `enableTime` true, `value` `/contact/callback`;
  - `saveLabel` Text `"Save"`; `save` Button, child `saveLabel`, action event `saveContact` with context
    `{ id: /contact/id, name: /contact/name }`.

- [ ] **Step 2: Write the failing tests** in `test/example.test.ts`, under `describe("the end-to-end example")`:
  - `"prepares the contact surface"`: `prepare(contact)` is ok; its `events` has exactly `["saveContact"]`.
  - `"refuses a surface with problems"`: `prepare` of `{ surfaceId: "x", components: [{ id: "root", component: "Chart" }] }`
    is not ok, with one issue `{ at: "root", message: 'root is a "Chart", which the catalog doesn\'t define.' }`.

- [ ] **Step 3: Run them**: `npx vitest run test/example.test.ts`. Expected: FAIL, `server.ts` has no `prepare`.

- [ ] **Step 4: Implement `prepare`**: `surfaceSchema(catalog, components, { sidecar: BASIC_CATALOG_SIDECAR, problems:
  "collect" })`; any problem refuses, each as `{ at: problem.component ?? problem.path ?? "/", message }`. Otherwise
  compile `populate`, `submit` and each event with one `Ajv2020({ allErrors: true, strict: false })` plus
  `addFormats`. Load the catalog once at module level, with a comment that a real server loads its own catalog.

- [ ] **Step 5: Run the tests, `npm run typecheck`**: Expected: PASS, no errors.

- [ ] **Step 6: Commit**: `git commit -m "End-to-end example: the surface and prepare"`

### Task 2: `beforeSend` and `forAgent`

**Files:** Modify `examples/end-to-end/server.ts`, `test/example.test.ts`

**Interfaces:**
- Consumes: `Prepared`, `Outcome`, `Issue` (Task 1).
- Produces:
  - `type Model = Record<string, unknown>`;
  - `interface DataModelUpdate { path?: string; value?: unknown }` (an `updateDataModel` message's body);
  - `beforeSend(prepared: Prepared, model: Model, update: DataModelUpdate): Outcome<Model>`;
  - `forAgent(issues: Issue[]): string`.

- [ ] **Step 1: Write the failing tests**:
  - `"sends a data model that populates the surface"`: from `{}`, update `{ value: { contact: { displayName: "Ada
    Lovelace", id: "c-1" } } }` is ok, its value that object.
  - `"refuses one missing what the surface shows"`: update `{ value: { contact: { id: "c-1" } } }` is not ok, issues
    `[{ at: "/contact", message: "must have required property 'displayName'" }]`.
  - `"applies an update at a path, building the way"`: from `{}` with `path: "/contact/topics"`, `value: ["news"]`, the
    issues are the two missing required props of `/contact` (`displayName`, `id`); from the good model it's ok, and the
    model given is unchanged (`toEqual` its earlier copy).
  - `"refuses a value the surface can't show"`: from the good model, `path: "/contact/topics"`, `value: ["news",
    "spam"]` gives `[{ at: "/contact/topics/1", message: "must be equal to one of the allowed values" }]`.
  - `"removes a path an update gives no value"`: from the good model, `{ path: "/contact/displayName" }` gives the
    missing `displayName` issue.
  - `"tells the agent what to fix"`: `forAgent` of the two issues `{ at: "/contact", message: "a" }` and
    `{ at: "/x", message: "b" }` is exactly `"Your output was refused. Fix these and send it again:\n- /contact: a\n- /x: b"`.

- [ ] **Step 2: Run them**: Expected: FAIL, no `beforeSend`.

- [ ] **Step 3: Implement**: `beforeSend` copies the model (`structuredClone`), applies the update (no path or `/` sets
  the root; otherwise walk the JSON Pointer's keys, unescaping `~1` and `~0`, creating objects; no `value` deletes the
  last key), then checks against `populate`. Ajv errors become `{ at: instancePath || "/", message }`.

- [ ] **Step 4: Run the tests**: Expected: PASS.

- [ ] **Step 5: Commit**: `git commit -m "End-to-end example: beforeSend and forAgent"`

### Task 3: `onAction`

**Files:** Modify `examples/end-to-end/server.ts`, `test/example.test.ts`

**Interfaces:**
- Consumes: `Prepared`, `Outcome`, `Issue`, `Model` (Tasks 1–2).
- Produces:
  - `interface ActionMessage { version: "1.0"; action: { name: string; surfaceId: string; sourceComponentId: string;
    timestamp: string; context: Record<string, unknown> } }`;
  - `interface DataModelMessage { version: "1.0"; surfaces: Record<string, unknown> }`;
  - `onAction(prepared: Prepared, message: ActionMessage, dataModel?: DataModelMessage): Outcome<ActionMessage["action"]>`.

- [ ] **Step 1: Write the failing tests**, with a good action (`saveContact` from `save`, timestamp
  `"2026-12-05T10:00:00Z"`, context `{ id: "c-1", name: "Ada" }`) and a good data model (`surfaces.contact` =
  `{ contact: { name: "Ada", email: "ada@example.com", topics: ["news"], callback: "2026-12-06T09:30:00" } }`):
  - `"takes an action the surface sends"`: ok, alone and with the data model; the value is the `action`.
  - `"refuses an event the surface never sends"`: name `deleteContact` gives
    `[{ at: "/", message: 'The surface sends no "deleteContact" event.' }]`.
  - `"refuses a context missing what the event carries"`: context `{ name: "Ada" }` gives
    `[{ at: "/", message: "must have required property 'id'" }]`.
  - `"refuses a submitted form that fails its checks"`: email `"not-an-email"` gives
    `[{ at: "/contact/email", message: 'must match format "email"' }]`.
  - `"refuses an action for another surface"`: `surfaceId: "billing"` gives
    `[{ at: "/", message: 'The action is for surface "billing", not "contact".' }]`.
  - `"refuses a data model that doesn't hold the surface"`: `surfaces: {}` gives
    `[{ at: "/", message: 'The data model sent has no surface "contact".' }]`.

- [ ] **Step 2: Run them**: Expected: FAIL, no `onAction`.

- [ ] **Step 3: Implement `onAction`**: the surface check first, then the event's validator on `context`, then, when a
  data model came, `submit` on `surfaces[prepared.surfaceId]`; issues from both are reported together.

- [ ] **Step 4: Run the tests**: Expected: PASS.

- [ ] **Step 5: Commit**: `git commit -m "End-to-end example: onAction"`

### Task 4: `run.ts`, `npm run example`, the README

**Files:** Create `examples/end-to-end/run.ts`, `examples/end-to-end/README.md`; modify `package.json` (script
`"example": "npm run build && node examples/end-to-end/run.ts"`)

**Interfaces:** Consumes everything `server.ts` exports.

- [ ] **Step 1: Write `run.ts`**: imports `./server.ts`; prepares the surface, then runs, in order, the cases of Tasks
  2–3 that tell the story (a good model, one missing `displayName`, a bad topic, a good action with its data model, an
  unknown event, a context missing `id`, a bad email). Each prints one header line (`✓ accepted` or `✗ refused`, and
  the case's name), then for a refusal `forAgent`'s message indented two spaces.

- [ ] **Step 2: Run it**: `npm run example`. Expected: builds, then 7 cases: 2 accepted, 5 refused, each refusal with
  the issues the tests pin. Exit code 0.

- [ ] **Step 3: Write `README.md`**: what the example shows (the two checkpoints), `npm run example`, a map of the
  files, and a link to the guide.

- [ ] **Step 4: Commit**: `git commit -m "End-to-end example: run it"`

### Task 5: The guide

**Files:** Create `docs/guides/end-to-end.md`; modify `mkdocs.yml` (nav, after Getting Started: `End to End:
guides/end-to-end.md`), `README.md` (one line under the usage snippet pointing at the example), `CHANGELOG.md`
(Added: the example and its guide)

- [ ] **Step 1: Write the guide**: the loop (agent → server → renderer → server); then `prepare`, `beforeSend`,
  `onAction` and `forAgent` in turn, each with its code from `server.ts` and the output `npm run example` prints for its
  cases. Link the example folder on GitHub.

- [ ] **Step 2: Build the docs**: `mkdocs build --strict` (the pinned `docs/requirements.txt`). Expected: exit 0.

- [ ] **Step 3: Full check**: `npm run typecheck && npx vitest run && npm run mutate`. Expected: all pass, Stryker
  100%.

- [ ] **Step 4: Commit**: `git commit -m "End-to-end example: the guide"`
