# Changelog

All notable changes to this project are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Before 1.0, a minor version may change the API.

## [Unreleased]

### Breaking changes

- **The valueSchema extension's schema has a new `$id`**: `https://jwcarman.org/a2ui-surface-schema/schema/value-schema.schema.json`,
  in place of `https://jwcarman.github.io/a2ui-surface-schema/schema/value-schema.schema.json`, now that the docs site
  is served from jwcarman.org. The old `$id` is deprecated. A schema has one `$id`, so the old one isn't kept as an
  alias: code that registers `@jwcarman/a2ui-surface-schema/schema/value-schema.schema.json` and refers to it, or to
  its `$defs`, by the old `$id` must use the new one. The old URL redirects to the new one.

## [0.4.0] - 2026-12-05

### Added

- **Signed release tarballs**: each GitHub release attaches the exact tarball npm publishes, with a Sigstore-signed SLSA
  provenance beside it (`gh attestation verify <tarball> -R jwcarman/a2ui-surface-schema`).
- **An end-to-end example** (`examples/end-to-end`, `npm run example`): the server code that checks an agent's data
  model before it goes out and a user's action when it comes back, on A2UI's basic catalog, with a guide (End to End)
  that walks through it. A test runs its cases, so it can't go stale.
- **Function arguments** take annotations: `args` under a function's own `metadata.extensions.com_jwcarman_valueSchema`,
  or a sidecar's `functions` (`{ "formatDate": { "args": { "value": { "type": "date" } } } }`). An annotated arg types
  the path it's bound to, which a `DynamicValue` arg otherwise leaves unresolved. Its `select`, `cases` and `@prop`
  pointers read the call's own literal args. `FunctionExtension` is exported, and the extension's schema has it.
- **`BASIC_CATALOG_SIDECAR`**: a sidecar for A2UI's v1.0 basic catalog, also published as
  `@jwcarman/a2ui-surface-schema/sidecars/basic-v1_0.json`. It types `Text.text` as any scalar, `Icon.name` as an icon
  name or `{svgPath}`, and `formatDate`'s `value` as the timestamps it reads, or `""`. `DateTimeInput.value` is what the
  picker writes, by its flags, including a combined picker's value with its date or time cleared; `Slider.value` runs
  from `min` to `max`;
  `ChoicePicker.value` takes its options' values. Every example A2UI publishes with the catalog derives with it
  cleanly, and the tests check that.
- **Bind keys may be pointers** into a component's literal props: `"/items/*/value"` types the binding in each of a
  DataList's facts, and its `select`, `cases` and `when` pointers' `*`s take the same fact
  (`"select": "/items/*/format"`), so each fact's value is typed by its own format. A key without a leading `/` still
  names a prop.
- **`when`** on an annotation or a field rule: ordered rules, each matching literal props by pointer, the first that
  matches picking the type. A type picked by more than one prop, as a DateTimeInput's `enableDate` and `enableTime`
  pick a date, a time or both. With `select` too, it's an `invalidAnnotation` problem (a new `ProblemCode`).
- **Constraints read literals anywhere inside** (`{ "items": { "enum": ... } }`), and take two new forms:
  `{ "@prop": "/variant", "cases": { "mutuallyExclusive": 1 } }` maps a literal through cases, and
  `{ "@props": "/options/*/value" }` collects every literal a pointer reaches. A keyword whose literals reach nothing
  usable is left out.
- **Types that refine each other merge.** Two uses of a path whose types differ but share a value are no longer
  `conflictingTypes`. A bare type (`{ "type": "string" }`) gives way to a narrower one within it (a text field's string
  and `formatDate`'s date), and any other pair holds as `allOf`. `integer` is within `number`. Types no value has, a
  string and a number, still conflict.
- **Problems for input the renderer would refuse or never finish**, each a new `ProblemCode`: `invalidComponent` (a
  component without a string `id` and `component`), `duplicateId` (an id defined twice; the last definition is used,
  as the renderer's upsert does), `recursiveTemplate` (a template that repeats itself inside itself), `tooDeep` (more
  than 100 levels of nesting, a path more than 100 keys deep, or templates that repeat components more than 100,000
  times in all), `invalidCheck` (a check whose args the renderer refuses, so it always fails: a `length` with no bounds,
  a `regex` pattern it won't run), `invalidExpression` (a `formatString` template the renderer can't read, an event
  with no name, or a context key it refuses) and `forbiddenKey` (a path, event, context or field key of `__proto__`,
  `constructor` or `prototype`). Like every problem, they throw by default.
- **`formatString` templates are read**: each `${/path}` and `${call(...)}` inside one is walked, parsed as web_core
  parses them. A path a template only shows holds anything, since the renderer turns it into text.
- **Annotations are checked** against the extension's schema, in a sidecar and in a catalog alike: a piece it refuses
  (a misspelled key, a `mode` of `edit`, a `type` of `5`) is left out and reported as an `invalidAnnotation` problem,
  instead of mistyping a path or crashing the walk.

### Changed

- The package is built with TypeScript 6.0, and its declarations come from it.
- **Breaking**: checks constrain `submit` and the contexts of the events their own component sends, not `populate`. A
  form starts out unfilled, so an empty field that a `length`, `regex` or `email` check would refuse is valid data to
  populate it with. A Button's `@checks` disable it until they pass, so its event's context is held to them; another
  component's checks don't stop the event, so they don't apply to its context. Constraints from an annotation's
  `constraints` still apply to all three.
- **Breaking**: a pointer to a top-level prop the surface leaves out reaches the prop's catalog `default`, in
  `select`, `when` and `@prop` (and a call's args, against the function's). A component that omitted a defaulted
  prop used to fall to the annotation's `default` type; it now picks as the catalog's default says.
- **Breaking**: checks say what the renderer's checks say, as web_core 0.17 runs them. `required` refuses `null`, `""`
  and `[]` as well as a missing value (`{ "not": { "enum": [null, "", []] } }`). `email` is the renderer's own email
  pattern, not `format: "email"`. `length` takes only a string (a list never passes it), `numeric` only a number, and
  `email` and `regex` a string; that type holds whatever `and`, `or` or `not` surrounds the check, since the renderer
  fails the whole rule when an argument fails. Every check fails on a missing value, so a path any check reads is
  required in `submit`, not only one a `required` check names. `regex` adds `maxLength: 4096`, the longest value the
  renderer tests, and a pattern the renderer won't run (longer than 256 characters, outside its dialect, or one its
  safety rules call exponential) is an `invalidCheck` problem, as are `length` and `numeric` with neither bound and a
  literal arg of the wrong kind (a `max` of `"9"`).
- **Breaking**: `and`, `or` and `not` are read for each value they check: `or` is `anyOf`, `not` is `not`. A part
  testing another path, or with bound args, allows anything. "Empty, or valid" (`or(not(required(x)), check(x))`)
  accepts `null`, `""` and `[]` as well as a valid value.
- **Breaking**: an event's context is typed as the renderer sends it. A bound key is required only when the sender's
  own checks require it, since the renderer leaves out a value the data model doesn't have; a literal key is always
  required. A list or object holding bindings is resolved (a missing value is `null` in a list), and a `@@x` key is
  sent as `@x`. A path only an event sends is no longer required in `populate`.
- **Breaking**: a `conflictingTypes` problem is reported once per path, naming the first five uses on each side.
- An annotation without a `mode` keeps the walk's own reading: an input's `value` is `readWrite`, anything else
  `read`. It used to make an input's `value` read-only.
- **Breaking**: a path with a numeric key (`/rows/0/name`) types a list, as the renderer builds one, not an object with
  a `"0"` property. Another use of the same path as a map keeps it a map.

### Fixed

- A path inside a literal object whose schema is a `oneOf` or `anyOf` (an Icon's `{ "svgPath": { "@path": "/shape" } }`)
  is read, and so is one inside a literal given to an annotated prop or function arg. Both were skipped.
- A binding inside a literal list given to a bindable prop (a DataList's `items`, `anyOf: [<list of facts>,
  DataBinding]`) is typed by the catalog, as one in a plain list is. It was skipped.
- A bindable prop written as a `oneOf` union, as the basic catalog writes `Icon.name`
  (`oneOf: [<icon names>, { svgPath }, DataBinding]`), can be bound. Only `anyOf` was read as a union, so binding it
  was an `unexpectedBinding` problem. A literal written out for such a prop, in either form, still has the paths
  inside it read.
- A boolean schema no longer crashes the walk: `true` allows anything, as `{}` does, and a prop whose schema is `false`
  is undeclared. A literal array whose `items` is `true` has the paths inside it read.
- A recursive template, a deeply nested surface, or a component that is `null` or not an object no longer crashes the
  walk; each is a problem instead.
- Large surfaces derive in linear time. Merging copied every source list and object on each merge, so 40,000 bound
  components took 45 seconds; they now take about 0.2.
- An annotation's `allOf` is kept beside the `allOf` that merging types builds, instead of being overwritten.
- A template over plain values (a list of strings) can bind each item with `""` or `"."`, as the renderer reads them.
- The schemas returned share no objects with each other or with the library's internals, so changing one changes
  nothing else.
- An event's context reading one of a map's entries (`/byId/abc`) is typed as the map's record; it was `{}`.
- A path to one of a map's entries by its key (`/byId/abc/name`) no longer makes every entry need `name`, as a path by
  index (`/rows/0/name`) doesn't.
- A component the root doesn't reach is walked after the ones it does, and a template's item component is walked
  inside its template, whatever order the components come in.
- A path by index into a list an annotation types (`/topics/0` beside a ChoicePicker's `/topics`) types its items; it
  was a `conflictingTypes` problem. Fields of its items read before the list (`/topics/0/name`) are reported once, at
  `/topics/*`; the list was reported again at `/topics`.
- A path with a literal `*` key (`/a/*/b`) is a property named `*`, as the renderer reads it, not an array's items. A
  template over a path with an escaped key (`/a~1b`) keeps the key whole in its items' paths.
- Templates that branch into the same components no longer take exponential time: the walk stops at 100,000
  component visits, with a `tooDeep` problem. One event sent from thousands of components derives in linear time.
- A catalog whose references lead back to themselves, a component or function defined as something other than a
  schema, a catalog without components, components that aren't a list, and a sidecar that isn't one no longer crash
  the walk. Nor does a union branch that isn't a schema (`anyOf: [null, ...]`), which declares nothing.

## [0.3.0] - 2026-12-04

### Added

- **`eventContextsDiffer`**: one event name sent with contexts of different keys, or a key holding different types,
  is a problem, since a handler takes one shape. Contexts that differ only in literal values are one shape. Under
  `problems: "collect"` the event's schema still accepts any of them.
- **`templates`** in a component's annotation names, for a `ChildList` prop, the bound prop whose records its template
  repeats over (`{ "rowActions": "rows" }`): a table's row actions as an A2UI template. A template path that isn't
  where the records are (`/jobs/data` for a page at `/jobs`) is a `templatePathMismatch` problem naming the path to
  write.

### Changed

- **Breaking**: the extension's key is `com_jwcarman_valueSchema`, not `valueSchema`, on the catalog and on each
  component (`metadata.extensions.com_jwcarman_valueSchema`). A2UI v1.0 requires a third-party extension's key to be
  prefixed by its owner. A catalog still using `valueSchema` is read as having no annotations.

### Fixed

- An event context reading a path that a conflicting use kept out of the data model is typed `{}` instead of failing.

## [0.2.0] - 2026-12-04

### Added

- **Maps by id**: a container value type may hold its records under `additionalProperties`, giving
  `{ "type": "object", "additionalProperties": <record> }`. Paths to a map's entries type its items.
- **`select` fallbacks**: `select` may be a list of pointers, the first that reaches a value picking (a series' own
  `format`, else its chart's).

### Changed

- A nullable value whose type is a list gets `"null"` added to the list (`{ "type": ["string", "number", "null"] }`)
  instead of an `anyOf` beside `{ "type": "null" }`.

### Fixed

- A nullable value with an `enum` or `const` accepts null: it is now offered beside them in an `anyOf`, where `"null"`
  was added to its type and the `enum` still turned null away.
- A prop declared as `anyOf` several Dynamic types (a Stat's value: a string or a number) is bindable, holding any of
  them; it was reported as `unexpectedBinding`.
- A `cases` key named like an Object prototype member (`constructor`) no longer matches the prototype's.

## [0.1.0] - 2026-12-04

### Added

- **`surfaceSchema(catalog, components, options)`** derives JSON Schema 2020-12 for an A2UI v1.0 surface's data
  model: `populate` (every bound path), `submit` (the paths inputs edit) and `events` (each event's context), with
  `unresolved` listing the paths nothing types.
- **The `valueSchema` catalog extension**: named value types and per-component `binds` annotations (a fixed type, a
  type picked by another prop, records with named fields, records in a container), with its JSON Schema published at
  https://jwcarman.github.io/a2ui-surface-schema/schema/value-schema.schema.json.
- **Sidecars**: the same annotations kept beside a catalog you don't own, keyed by `catalogId`.
- **Inference** from A2UI's common types when a catalog has no annotations, plus function return types and the
  standard checks as constraints (including an optional field's "empty, or valid" check,
  `or(not(required(x)), check(x))`).
- **Unexpected input fails loudly**: a `SurfaceSchemaError` listing every problem by code, or
  `{ problems: "collect" }` to decide for yourself.
