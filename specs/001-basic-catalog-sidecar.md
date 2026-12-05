# 001: A sidecar for the A2UI basic catalog

**Status:** done, released in 0.4.0.

## Intent

Ship a sidecar for the A2UI v1.0 basic catalog
(`https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json`), so a surface built from it gets precise schemas
with no annotation work. Test the sidecar against the examples A2UI publishes with the catalog, so they serve as the
golden corpus.

The sidecar needs three library changes first: typed function arguments, a type picked by more than one literal, and
constraints taken from a list of literals. It also needs one fix: a check's constraints apply to `submit` only.

## Where we start

Measured on 2026-12-05 with 0.3.0 and no sidecar, over the 43 examples in `@a2ui/web_core`
(`src/v1_0/schemas/catalogs/basic/examples/`):

- 9 unresolved paths, all a date passed to `formatDate` (its `value` arg is a `DynamicValue`).
- 7 `unexpectedBinding` problems, all `Icon.name` bound to a path. The catalog allows the binding (its `oneOf` has a
  `DataBinding` branch), but the library read only `anyOf` as a bindable union. Fixed in the library; see the open
  questions.
- Of the 35 examples with an `updateDataModel`, 32 pass their `populate` schema. The 3 that fail are:
  - `login-form`, `advanced-form-validator`: a field that starts empty fails its check (`minLength`, `pattern`).
  - `child-list-template`: a number shown in a `Text`.

## The corpus

**R1.** Add `@a2ui/web_core` (0.17.0, Apache-2.0) as a dev dependency. Version 0.17.0 ships
`src/v1_0/schemas/catalogs/basic/catalog.json` and its `examples/`. The tests read both from `node_modules`, and
nothing is copied into this repo.

**R2.** A corpus test (`test/basic-catalog.test.ts`) runs every example. It collects the components of every
`updateComponents` message and calls `surfaceSchema(catalog, components, { sidecar: BASIC_CATALOG_SIDECAR })` with
problems thrown. For each example:

- it throws nothing;
- `unresolved` is `[]`;
- when the example has `updateDataModel` messages, the data they build (a `path` of `/` or none sets the root;
  otherwise the value goes at that path) validates against `populate`, using Ajv 2020 with `ajv-formats`.

The test lists examples by reading the directory, so an example added upstream is covered when the dependency is
bumped.

**R3.** A test asserts that the enum in the sidecar's `icon` type equals the enum in the catalog's `Icon.name`.
Upstream drift then fails the build instead of going unnoticed.

## Library changes

### Typed function arguments

**R4.** A sidecar takes `functions`, and a catalog function takes `metadata.extensions.com_jwcarman_valueSchema`. Both
have the same shape: `{ "args": { "<arg>": BindAnnotation } }`. An annotated arg replaces inference for that arg, just
as `binds` does for a prop. The function's own annotation wins over the sidecar's, arg by arg.

```json
"functions": { "formatDate": { "args": { "value": { "type": "temporal" } } } }
```

Given `{"@call": "formatDate", "args": {"value": {"@path": "/date"}}}`, `populate.properties.date` is the `temporal`
schema, and `/date` is no longer unresolved.

**R5.** An annotation's `select`, `cases`, `when` and `constraints` (`@prop`) point into the call's `args`, not into
the component, because args are the call's literals. Example: `{"/format": ...}` reads `args.format`.

**R6.** `ComponentExtension`'s sibling `FunctionExtension` is exported from `types.ts`. `Sidecar.functions` and
`CatalogDocument.functions[*].metadata` are typed. `schema/value-schema.schema.json` gains `$defs/FunctionExtension`
and `Sidecar.properties.functions`.

### A type picked by more than one literal

**R7.** An annotation (and a `FieldRule`) may take `when`: an ordered list of `{ "match": { "<pointer>": literal, ... },
"type": TypeRef }`. The first rule whose every pointer reaches a value equal to its literal picks the type. When no rule
matches, `default` applies, as with `cases`. Giving both `when` and `select` is an `invalidAnnotation` problem (a new
`ProblemCode`).

```json
"value": { "mode": "readWrite", "when": [
  { "match": { "/enableDate": true, "/enableTime": true }, "type": "dateTimeInput" },
  { "match": { "/enableTime": true }, "type": "timeInput" }
], "default": "dateInput" }
```

Given `enableDate: true, enableTime: true`, the result is `dateTimeInput`. Given `enableTime: true` alone, it is
`timeInput`. Given `enableDate: true` alone, or neither, it is `dateInput`. This matches web_core 0.17.0, which treats an
unset `enableDate` as `!enableTime`, so a DateTimeInput with neither flag is a date picker.

**R8.** A pointer that names a top-level prop the component leaves out reaches that prop's catalog `default`, when the
catalog declares one. This applies to `select`, `when` and `@prop`. Example: ChoicePicker's `variant` defaults to
`mutuallyExclusive`, so `{"@prop": "/variant"}` reaches `"mutuallyExclusive"` when the surface omits `variant`. A
bound prop still reaches nothing.

### Constraints from a list of literals

**R9.** `@prop` resolves anywhere inside `constraints`, not only as a keyword's whole value. This makes
`{ "items": { "enum": { "@prop": "..." } } }` work.

**R10.** A new `{ "@props": "<pointer with *>" }` collects the string, number and boolean literals that every match
reaches into an array, in order and without duplicates. If any match is bound or a call, or none matches, the keyword
that holds it is left out. Given options with values `"a"` and `"b"`,
`{ "items": { "enum": { "@props": "/options/*/value" } } }` gives `{ "items": { "enum": ["a", "b"] } }`.

**R11.** `@prop` takes an optional `cases` map. The reached literal is looked up in it, and a literal with no case
leaves the keyword out. `{ "maxItems": { "@prop": "/variant", "cases": { "mutuallyExclusive": 1 } } }` gives
`maxItems: 1` for `mutuallyExclusive` (or an omitted `variant`, per R8), and nothing for `multipleSelection`.

### Checks constrain what is submitted

**R12.** A constraint that comes from a `@checks` rule (`required`, `regex`, `length`, `numeric`, `email`) applies to
`submit` only. A constraint from an annotation's `constraints` applies to both. Leaves keep the two sets apart, and
merging two uses merges each set as `mergeConstraints` does today. Example: for `login-form`, `populate.properties.password`
is `{ "type": "string" }`, while `submit.properties.password` keeps `minLength: 8`.

This is a breaking change to `populate` output. The data that populates a surface is its starting state, and an empty
field the user hasn't filled in yet is valid.

### Types that refine each other

**R17.** Two uses of a path whose types differ but allow a value in common don't conflict; both hold:

- When one is a bare type (only `type`, such as `{ "type": "string" }`) and every type the other allows is within it,
  the other is kept. `integer` is within `number`. Example: a DateTimeInput's `{ "type": "string" }` and
  `formatDate`'s `temporal` on `/event/date` give `temporal`.
- Otherwise both are kept as `{ "allOf": [a, b] }`, the earlier use first. Example: `{ "type": "integer" }` and
  `{ "type": "number", "minimum": 1 }` give `allOf` of the two.
- A schema's types are its `type` (one or a list), its `const`'s or `enum`'s value types, or the union of its `anyOf`
  or `oneOf` members' types. A schema with none of those is unknown, and an unknown type allows a value in common with
  anything.
- Types that share no value, such as a string and a number, are still `conflictingTypes`.

Found by the corpus: `live-invitation-builder` edits `/event/date` with a DateTimeInput and shows it with `formatDate`.

## The sidecar

**R13.** `src/sidecars/basic-v1_0.json`, valid against `$defs/Sidecar`, holds:

| Value type | Schema |
| --- | --- |
| `temporal` | `{ "anyOf": [ date, <dateTimeInput's pattern> ] }`: a timestamp's zone is optional, since a DateTimeInput writes local time and `formatDate` may show it |
| `dateInput` | `{ "anyOf": [ date, { "const": "" } ] }` |
| `timeInput` | `{ "anyOf": [ time, { "const": "" } ] }` |
| `dateTimeInput` | `{ "anyOf": [ { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?(Z\|[+-]\\d{2}:\\d{2})?$" }, { "const": "" } ] }`: the zone is optional |
| `icon` | `{ "anyOf": [ { "type": "string", "enum": [...] }, { "type": "object", "required": ["svgPath"], "properties": { "svgPath": { "type": "string" } }, "additionalProperties": false } ] }`: the enum is the catalog's list, inline, since one value type can't name another |
| `displayable` | `{ "type": ["string", "number", "boolean"] }` |

| Component.prop | Annotation |
| --- | --- |
| `Text.text` | `{ "type": "displayable" }` |
| `Icon.name` | `{ "type": "icon" }`, so a bound name is typed |
| `Image.url`, `Video.url`, `Video.posterUrl`, `AudioPlayer.url` | `{ "type": "url" }` |
| `DateTimeInput.value` | R7's `when` example |
| `Slider.value` | `{ "type": "number", "mode": "readWrite", "constraints": { "minimum": { "@prop": "/min" }, "maximum": { "@prop": "/max" } } }` (`min` defaults to 0 per R8) |
| `ChoicePicker.value` | `{ "type": "textList", "mode": "readWrite", "constraints": { "items": { "enum": { "@props": "/options/*/value" } }, "maxItems": { "@prop": "/variant", "cases": { "mutuallyExclusive": 1 } } } }` |
| `formatDate` arg `value` | `{ "type": "temporal" }` |

The `""` in the `*Input` types follows the catalog's own instruction for `DateTimeInput.value`: "If not yet set,
initialize with an empty string."

The `*Input` types follow what web_core 0.17.0's `DateTimeInput` writes. A date picker writes `YYYY-MM-DD`, and a time
picker writes `HH:MM`. With both, a picked time writes `<date>T<HH:MM>:00`, which is local and has no zone. A picked
date keeps whatever time part the value already had, so a zoned value such as `2025-07-15T19:00:00Z` stays zoned.
`dateTimeInput` therefore takes an optional zone and can't be the default `dateTime` type, whose `format: date-time`
requires one. web_core also reads a full ISO timestamp into a date-only or time-only picker by cutting it down, but the
schema asks for the form the picker writes back.

**R14.** The package exports `BASIC_CATALOG_SIDECAR` (typed `Sidecar`) from its entry point, and
`"./sidecars/basic-v1_0.json"` in `exports` serves the JSON file. The JSON file is the source: it lives in
`src/sidecars/`, the export imports it (`with { type: "json" }`), and the build copies it into `dist/sidecars/`.

## Docs and release

**R15.** A new guide, `docs/guides/basic-catalog.md` (in `mkdocs.yml`), shows the one-line use and lists what the
sidecar types. `value-schema.md` documents `functions`, `when`, `@props`, `@prop` with `cases`, and the default
fallback. `problems.md` documents `invalidAnnotation`. The CHANGELOG's `[Unreleased]` lists the additions, plus R8 and
R12 under Changed (Breaking).

**R16.** `npm test`, lint, typecheck and `npm run mutate` pass, with Stryker at 100%.

## Done when

- The R2 corpus test passes for all 43 examples: no problems, nothing unresolved, and all 35 data models valid.
- A surface using the basic catalog needs only `{ sidecar: BASIC_CATALOG_SIDECAR }` to get there.
- R16 holds.

## Open questions

1. **R8 for chakra:** settled. chakra's value-schema tests (17) pass against R8 unchanged.
2. **Binding `Icon.name`:** settled, not an upstream issue. The catalog does allow binding it: `name` is
   `oneOf: [<icon names>, { svgPath }, DataBinding]`. The `unexpectedBinding` problems came from the library reading
   only `anyOf` as a bindable union; it now reads `oneOf` the same way. The sidecar's annotation still narrows a
   bound name to the catalog's icons or `{svgPath}`.
