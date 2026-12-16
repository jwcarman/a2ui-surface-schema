<p align="center">
  <a href="https://jwcarman.org/a2ui-surface-schema/">
    <img src="https://jwcarman.org/a2ui-surface-schema/assets/favicon.svg" alt="a2ui-surface-schema logo" width="160">
  </a>
</p>

# a2ui-surface-schema

[![npm](https://img.shields.io/npm/v/@jwcarman/a2ui-surface-schema)](https://www.npmjs.com/package/@jwcarman/a2ui-surface-schema)
[![Docs](https://img.shields.io/badge/docs-jwcarman.org-3a4bc7)](https://jwcarman.org/a2ui-surface-schema/)
[![CI](https://github.com/jwcarman/a2ui-surface-schema/actions/workflows/ci.yml/badge.svg)](https://github.com/jwcarman/a2ui-surface-schema/actions/workflows/ci.yml)
[![CodeQL](https://github.com/jwcarman/a2ui-surface-schema/actions/workflows/codeql.yml/badge.svg)](https://github.com/jwcarman/a2ui-surface-schema/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/jwcarman/a2ui-surface-schema/badge)](https://scorecard.dev/viewer/?uri=github.com/jwcarman/a2ui-surface-schema)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=jwcarman_a2ui-surface-schema&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=jwcarman_a2ui-surface-schema)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=jwcarman_a2ui-surface-schema&metric=coverage)](https://sonarcloud.io/summary/new_code?id=jwcarman_a2ui-surface-schema)
[![Maintainability Rating](https://sonarcloud.io/api/project_badges/measure?project=jwcarman_a2ui-surface-schema&metric=sqale_rating)](https://sonarcloud.io/summary/new_code?id=jwcarman_a2ui-surface-schema)
[![Mutation score: 100%](https://img.shields.io/badge/mutation%20score-100%25-brightgreen?logo=stryker)](#development)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![A2UI v1.0](https://img.shields.io/badge/A2UI-v1.0-6f42c1)](https://a2ui.org)

Derive a JSON Schema for an [A2UI](https://a2ui.org) surface's data model from its catalog.

**Documentation: [jwcarman.org/a2ui-surface-schema](https://jwcarman.org/a2ui-surface-schema/)**

An A2UI surface is composed at runtime: the agent picks components from a catalog and binds their props to paths in
a data model (`{"@path": "/contact/name"}`). This library walks the surface and answers one question: what shape must
the data model have? You get three kinds of JSON Schema:

- **populate**: every path the surface binds. A path a component shows is required; a path only an input edits is
  optional, since the renderer creates it.
- **submit**: only the paths the user edits, as they stand when the user acts. A path a check reads is required, and
  checks become constraints here, as the renderer runs them (not in populate, since a form starts out unfilled).
- **events**: one per event name, for the context the renderer sends back when the user acts. Each has the context's
  keys and no others: a bound value typed as the surface's data types it and held to the sending component's own
  checks, a literal as that exact value, a function call by its declared return type. The renderer leaves out a value
  the data model doesn't have, so a bound key is required only when the sender's checks require it. A name sent from two places with different contexts accepts either, but a
  handler takes one shape, so contexts of different keys or types are a problem (`eventContextsDiffer`).

Use them to validate what flows through a surface on your server: the agent's `updateDataModel` payloads going in
(populate), and the action contexts coming back (events). A2UI's own `@checks` check one field at a time on the client; this
checks the whole model where trust matters. A surface you keep (a saved composite) can also publish its populate
schema as a tool's input schema, so a filling agent needs only the schema, not the catalog.

```ts
import { surfaceSchema } from "@jwcarman/a2ui-surface-schema";

const { populate, submit, events, unresolved } = surfaceSchema(catalog, surface.components);

// When an action arrives from the renderer. Its name comes from the client, so look it up as an own key: a name
// like "toString" would otherwise find Object's.
const event = Object.hasOwn(events, action.name) ? events[action.name] : undefined;
if (event === undefined || !ajv.validate(event, action.context)) refuse(action);
```

`catalog` is an A2UI v1.0 catalog document, `surface.components` the components of an `updateComponents` message.
The schemas are plain JSON Schema 2020-12, so any validator works ([Ajv](https://ajv.js.org) in JavaScript,
networknt or everit on the JVM). `unresolved` lists the paths whose type nothing pins down; an annotation would
tighten each.

For the whole loop, the server code that checks the agent's data on the way out and the user's action on the way
back, see the [end-to-end example](examples/end-to-end) (`npm run example`).

## Unexpected input

A surface the agent wrote is untrusted, so unexpected input fails loudly. `surfaceSchema` walks the whole surface,
then throws a `SurfaceSchemaError` listing every problem it found, each with a `code`:

| Code | Found |
| --- | --- |
| `conflictingTypes` | one path used as two types no value has (a string here, a boolean there); once per path |
| `unknownComponent` | a component the catalog doesn't define |
| `missingChild` | a child id the surface doesn't define |
| `undeclaredProp` | a prop the component's schema doesn't declare |
| `unexpectedBinding` | a binding where the catalog wants a literal |
| `outsideTemplate` | a relative path, or `@index`, outside a template |
| `emptyPath` | a path that names nothing (`""`, `"/"`) |
| `unknownFunction` | a function call the catalog doesn't define |
| `unknownValueType` | an annotation's type that no value type answers to |
| `sidecarMismatch` | a sidecar for a different catalog |
| `eventContextsDiffer` | one event name sent with contexts of different keys or types |
| `templatePathMismatch` | a template repeating over somewhere other than the records it's declared to repeat over |
| `invalidAnnotation` | an annotation or sidecar piece the extension's schema refuses, or one that says one thing two ways (`when` and `select`) |
| `invalidComponent` | components that aren't a list, or an entry in it that isn't an object with a string `id` and `component` |
| `duplicateId` | two components with one id |
| `recursiveTemplate` | a template that repeats a component inside itself |
| `tooDeep` | components, values or calls nested more than 100 deep, a path of more than 100 keys, or templates that repeat components more than 100,000 times in all |
| `invalidCheck` | a check whose arguments the renderer refuses, so it always fails: a pattern it won't run, a `length` with no bounds |
| `invalidExpression` | a `formatString` template the renderer can't read, an event with no name, or a context key it refuses (`@x`) |
| `forbiddenKey` | `__proto__`, `constructor` or `prototype` as a path's key, a field's name, an event's name or a context's key |

To decide for yourself, pass `{ problems: "collect" }`: nothing is thrown, `problems` comes back beside schemas made
as well as the input allows, and you can be as loud as you like about the codes that matter to you.

```ts
const result = surfaceSchema(catalog, components, { problems: "collect" });
const fatal = result.problems.filter((problem) => problem.code !== "undeclaredProp");
if (fatal.length > 0) throw new SurfaceSchemaError(fatal);
```

## Where types come from

Each bound path is typed by the strongest source that says anything about it:

1. **The catalog's own annotations**: `metadata.extensions.com_jwcarman_valueSchema` on a component (below).
2. **A sidecar**: the same annotations kept in a separate file, keyed by `catalogId`, for a catalog you don't own.
   Pass it as `surfaceSchema(catalog, components, { sidecar })`. For A2UI's basic catalog, this package ships one:
   `{ sidecar: BASIC_CATALOG_SIDECAR }`.
3. **Inference** from the A2UI common type the prop is declared with:

   | Prop schema | Path holds |
   | --- | --- |
   | `DynamicString` | string |
   | `DynamicNumber` | number |
   | `DynamicBoolean` | boolean |
   | `DynamicStringList` | array of strings |
   | `DynamicValue` | anything (`{}`) |
   | `ChildList` template `{componentId, path}` | an array; the template's relative paths type its items |

   An input's `value` (a component that takes `@checks`) is taken as edited by the user; everything else as shown.
   An annotation without a `mode` keeps this reading.

   A catalog serialized from code (web_core's `Catalog.toJson`, as a2ui-chakra's is) writes a bindable prop as
   `anyOf: [<literal type>, DataBinding, FunctionCall]`; the literal type is what the path holds. A `oneOf` reads the
   same. An inline `anyOf: [{ event }, { functionCall }]` is read as an `Action`.

4. **Anything else** stays `{}` and is listed in `unresolved`.

Wherever the type comes from, function calls are typed by their catalog definitions (the path passed to
`formatCurrency`'s `value` is a number), a `formatString` template's paths and calls are walked, and the standard
checks add constraints as web_core runs them. Each makes the path it checks required in `submit`; `and`, `or` and
`not` are read for one value at a time:

| Check | JSON Schema |
| --- | --- |
| `required` | not `null`, `""` or `[]` |
| `email` | a string matching the renderer's email pattern |
| `length` | a string, with `minLength`, `maxLength` |
| `numeric` | a number, with `minimum`, `maximum` |
| `regex` | a string, with `pattern`, in the renderer's regular expression dialect and safety rules |

So annotations aren't needed for the walk to work. They tighten it: a date instead of a string, money instead of
anything, the fields of a table's rows, and which paths an input edits.

## The `valueSchema` extension

Its key is `com_jwcarman_valueSchema`: A2UI v1.0 requires a third-party extension's key to be prefixed by its owner.
The extension's own schema is [`schema/value-schema.schema.json`](schema/value-schema.schema.json), also served at
`https://jwcarman.org/a2ui-surface-schema/schema/value-schema.schema.json`, which is its `$id`. The old `$id`,
`https://jwcarman.github.io/a2ui-surface-schema/schema/value-schema.schema.json`, is deprecated: that URL still
redirects to the file, but code that refers to the schema by the old `$id` string must use the new one.

**Value types**, once per catalog. Each is a JSON Schema fragment. The defaults are `text`, `id`, `email`, `url`,
`date`, `time`, `dateTime`, `number`, `integer`, `boolean`, `textList` and `any`; a catalog adds its own and may
override them. Money isn't a default, because catalogs disagree on its shape.

```json
"metadata": { "extensions": { "com_jwcarman_valueSchema": {
  "version": "1",
  "types": {
    "money": { "title": "Money", "type": "object", "required": ["minorUnits", "currency"],
               "properties": { "minorUnits": { "type": "integer" }, "currency": { "type": "string" } } },
    "page": { "type": "object", "required": ["data", "pagination"],
              "properties": { "data": { "type": "array", "items": { "$record": true } },
                              "pagination": { "type": "object" } } }
  }
} } }
```

**Annotations**, per component, under its `metadata.extensions.com_jwcarman_valueSchema.binds`, one per bindable
prop. There are four patterns.

A fixed type, with the user editing it and constraints taken from the component's props:

```json
"binds": { "value": { "type": "number", "nullable": true, "mode": "readWrite",
                      "constraints": { "minimum": { "@prop": "/min" }, "maximum": { "@prop": "/max" } } } }
```

A type picked by a sibling literal prop (a Stat's `format`):

```json
"binds": { "value": { "select": "/format", "cases": { "money": "money" }, "default": "number" } }
```

The fields of a generic component's records (a table's columns name them). `*` takes each array item, and a
`select` pointer's `*`s take the same items as its `name`'s. `container` says how the records are held: `one`, `array`,
or a value type whose schema marks the record with `{"$record": true}`.

```json
"binds": { "rows": { "container": "page", "fields": [
  { "name": "/columns/*/field", "select": "/columns/*/format",
    "cases": { "money": "money", "date": "date" }, "default": "text", "nullable": true },
  { "name": "/actions/*/when", "type": "boolean" },
  { "name": "/actions/*/context/*" }
] } }
```

A field with no type (the last rule) must be present, typed by any other use of it.

**Templates over another prop's records**: a table's row actions as a `ChildList` template, one copy per row, whose
relative paths read that row. `templates` names the prop its template must repeat over, so a path that misses the
rows is a `templatePathMismatch` problem:

```json
"com_jwcarman_valueSchema": { "binds": { "rows": { "container": "page", "fields": [ ... ] } },
                              "templates": { "rowActions": "rows" } }
```

With `rows` bound to `/jobs`, the template must be `{ "componentId": ..., "path": "/jobs/data" }`.

When two uses of a path meet, they must agree on the type; a leaf is nullable only if every use allows null; bounds
keep the tighter value; and an untyped use (`{}`) takes the other's type.

## Status

Published on npm; the latest release is in the [changelog](CHANGELOG.md). Before 1.0 a minor version may change the
API, and it may well change once the first real catalog (roux's) adopts the `valueSchema` extension. Not yet done:

- parity with roux's `surfaceTypes` test suite;
- a validation helper wrapping a validator around the schemas.

## Development

`npm run check` runs what CI runs: the format check, typecheck, lint and tests. `npm run mutate` runs Stryker
mutation testing locally (it isn't part of CI); it fails below a score of 100, and the few mutants that can't change
any output are marked in the source with a `Stryker disable` comment that says why.

See [CONTRIBUTING.md](CONTRIBUTING.md) to contribute, and [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

Apache-2.0.
