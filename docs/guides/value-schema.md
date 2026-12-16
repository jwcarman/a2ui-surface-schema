# The valueSchema Extension

A catalog says what its bindable props hold under `metadata.extensions.com_jwcarman_valueSchema`. A2UI v1.0 lets any
catalog carry extensions there, and requires a third-party extension's key to start with an identifier for whoever
owns it (`a2ui_` is reserved for A2UI's own), so the key is the reversed domain `com_jwcarman_` and then
`valueSchema`. These pages call it the valueSchema extension for short.

The extension's own JSON Schema is published at
[`https://jwcarman.org/a2ui-surface-schema/schema/value-schema.schema.json`](../schema/value-schema.schema.json),
which is also its `$id`. Its `$defs` describe each part: `CatalogExtension`, `ComponentExtension`, `FunctionExtension`
and `Sidecar`.

!!! warning "The old `$id` is deprecated"

    Up to 0.4.0 the schema's `$id` was
    `https://jwcarman.github.io/a2ui-surface-schema/schema/value-schema.schema.json`. That URL still redirects to the
    file, but a schema has one `$id`: code that registers the bundled file (Ajv's `addSchema`, for example) and then
    refers to it by the old `$id` must use the new one.

## Value types

Value types are named JSON Schema fragments, declared once per catalog:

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

These are the defaults. A catalog's own types add to them and may replace them.

| Name | JSON Schema |
| --- | --- |
| `any` | `{}` |
| `text` | `{ "type": "string" }` |
| `id` | `{ "type": "string" }` |
| `email` | `{ "type": "string", "format": "email" }` |
| `url` | `{ "type": "string", "format": "uri" }` |
| `date` | `{ "type": "string", "format": "date" }` |
| `time` | `{ "type": "string", "pattern": "^\\d{2}:\\d{2}(:\\d{2})?$" }` (no zone) |
| `dateTime` | `{ "type": "string", "format": "date-time" }` |
| `number` | `{ "type": "number" }` |
| `integer` | `{ "type": "integer" }` |
| `boolean` | `{ "type": "boolean" }` |
| `textList` | `{ "type": "array", "items": { "type": "string" } }` |

Money isn't a default, because catalogs disagree on its shape: roux uses `{minorUnits, currency}`, while others use a
plain number with the currency set elsewhere.

Wherever an annotation takes a type, it takes a **type reference**: a value type's name (`"date"`), an array of one
(`{ "array": "date" }`), or an inline JSON Schema (`{ "type": "string", "maxLength": 3 }`). A name no value type
answers to is an `unknownValueType` problem.

## Annotations

Each component lists its bindable props under its own `metadata.extensions.com_jwcarman_valueSchema.binds`. An
annotation replaces inference for that prop when it's bound to a path or a call; a literal is walked as the catalog
declares it, so a path inside it (an icon's `{ "svgPath": { "@path": "/shape" } }`) is still read. There are four
patterns.

### A fixed type

The prop always holds one type. `mode` says how the component uses the path: `read` shows it, `readWrite` shows
and edits it, and `write` only edits it. Without one, an input's `value` (a component that takes `@checks`) is
`readWrite`, and anything else `read`. `constraints` adds JSON Schema keywords, which may read the
component's literal props anywhere inside:

- `{"@prop": "<pointer>"}` takes one literal prop.
- `{"@prop": "<pointer>", "cases": {...}}` takes the value its case maps the prop to.
- `{"@props": "<pointer with *>"}` collects every string, number or boolean the pointer reaches, as a list without
  duplicates.

A keyword is left out when any literal it reads is missing, bound, or has no case: a ChoicePicker that limits its
values to its options and allows one when it's `mutuallyExclusive`, without either when the options are bound:

```json
"constraints": { "items": { "enum": { "@props": "/options/*/value" } },
                 "maxItems": { "@prop": "/variant", "cases": { "mutuallyExclusive": 1 } } }
```

```json
"NumberField": {
  "properties": { "value": { "$ref": "common_types.json#/$defs/DynamicValue" },
                  "min": { "type": "number" }, "max": { "type": "number" } },
  "metadata": { "extensions": { "com_jwcarman_valueSchema": { "binds": {
    "value": { "type": "number", "nullable": true, "mode": "readWrite",
               "constraints": { "minimum": { "@prop": "/min" }, "maximum": { "@prop": "/max" } } }
  } } } }
}
```

### A type picked by another prop

`select` points at one of the component's literal props, and `cases` maps its value to a type. When nothing matches
(no case, or the prop is missing or bound), `default` is used, or `{}` without one.

`select` may also be a list of pointers, tried in turn: the first that reaches a value picks. A chart's series can then
take its own `format`, or its chart's when it has none: `"select": ["/series/*/format", "/format"]`.

```json
"binds": { "value": { "select": "/format", "cases": { "money": "money", "percent": "number" }, "default": "number" } }
```

### A type picked by more than one prop

`when` is `select` for more than one prop: an ordered list of rules, each naming the literal values it needs under
`match`. The first rule whose values all match gives its `type`; when none does, `default` is used, or `{}` without one.
A DateTimeInput picks a date, a time, or both by two flags:

```json
"binds": { "value": { "mode": "readWrite", "when": [
  { "match": { "/enableDate": true, "/enableTime": true }, "type": "dateTime" },
  { "match": { "/enableTime": true }, "type": "time" }
], "default": "date" } }
```

Put the most specific rule first: with both flags set, the first rule picks, before the second can. An annotation
with both `when` and `select` is an `invalidAnnotation` problem. A field rule takes `when` too, its `*`s taking the
same items as its `name`'s.

### Values inside a literal

A key starting with `/` is a pointer into the component's literal props, `*` taking each array item, instead of a
prop's name. It types each binding it reaches, and its `select`, `cases` and `when` pointers' `*`s take the same item
as the key's, as a field rule's take its `name`'s. A value written out where a binding could be is walked as the
catalog declares it. A DataList whose facts each say how their value reads:

```json
"binds": { "/items/*/value": { "select": "/items/*/format",
                               "cases": { "money": "money", "phone": "phone" }, "default": "text" } }
```

A list bound as a whole has no items for the key to reach, and is typed as the catalog declares it.

### Catalog defaults

A pointer to a top-level prop the surface leaves out reaches that prop's `default` in the catalog, when the catalog
declares one. So a ChoicePicker whose `variant` defaults to `mutuallyExclusive` picks as if the surface had said so.
This holds for `select`, `when` and `@prop`, and for a call's args against the function's declared args. A bound prop
still reaches nothing.

### Records with named fields

A generic component, such as a table, shows records whose fields its literal props name. `fields` lists where the
names are: each rule's `name` is a pointer into the component, `*` taking each array item. A rule types its fields
like an annotation does (`type`, or `select`/`cases`/`default`), and a `select` pointer's `*`s take the same items as
its `name`'s, so each column's `format` types that column's `field`.

```json
"binds": { "rows": { "container": "array", "fields": [
  { "name": "/columns/*/field", "select": "/columns/*/format",
    "cases": { "money": "money", "date": "date" }, "default": "text", "nullable": true },
  { "name": "/actions/*/when", "type": "boolean" },
  { "name": "/actions/*/context/*" }
] } }
```

Every named field is required in each record unless its rule says `"optional": true`. A rule with no type (the last
one above) still makes the field required, typed by any other use of it.

### Records in a container

`container` says how the records are held:

- `one`: the path is a single record (the default);
- `array`: an array of records;
- a value type whose schema marks the record's place with `{"$record": true}`. The record may sit under `items` (an
  array), a `properties` key (a page), or `additionalProperties` (a map by id: `{ "type": "object",
  "additionalProperties": { "$record": true } }`).

With the `page` type from above, `"container": "page"` makes the path hold
`{ "data": [record, ...], "pagination": {...} }`, with `data` and `pagination` required because the type requires them.

## Templates over another prop's records

A table's row actions are best written the A2UI way: a `ChildList` template, one copy per row, whose relative paths
(and `@index`) read that row. The surface then names the rows twice, once in the bound prop and once in the template's
`path`, and a path that misses them is easy to write. `templates` names, for a `ChildList` prop, the bound prop whose
records its template repeats over:

```json
"DataTable": {
  "properties": { "rows": { "$ref": "common_types.json#/$defs/DynamicValue" },
                  "columns": { "type": "array" },
                  "rowActions": { "$ref": "common_types.json#/$defs/ChildList" } },
  "metadata": { "extensions": { "com_jwcarman_valueSchema": {
    "binds": { "rows": { "container": "page", "fields": [ { "name": "/columns/*/field", "default": "text" } ] } },
    "templates": { "rowActions": "rows" }
  } } }
}
```

The template must repeat over where the records are: the bound path itself, or, for a container, the array inside it
that holds them (`/jobs/data` for a page bound to `/jobs`). Anywhere else is a `templatePathMismatch` problem, whose
message names the path to write. Nothing is checked when the prop isn't bound, the template is a list of ids, or the
container holds no array of records.

```json
{ "id": "jobs", "component": "DataTable", "rows": { "@path": "/jobs" },
  "columns": [ { "header": "Customer", "field": "customer" } ],
  "rowActions": { "componentId": "complete", "path": "/jobs/data" } },
{ "id": "complete", "component": "Button", "child": "complete-label",
  "action": { "event": { "name": "completeJob", "context": { "id": { "@path": "id" } } } } }
```

## Function arguments

A function's `args` take annotations too, under the function's own `metadata.extensions.com_jwcarman_valueSchema`, or
a sidecar's `functions`. An annotated arg is typed by it instead of by the arg's declared type, which helps most where
that is a `DynamicValue`:

```json
"formatDate": {
  "properties": { "@call": { "const": "formatDate" },
                  "args": { "properties": { "value": { "$ref": "common_types.json#/$defs/DynamicValue" },
                                            "format": { "$ref": "common_types.json#/$defs/DynamicString" } } } },
  "metadata": { "extensions": { "com_jwcarman_valueSchema": { "args": { "value": { "type": "date" } } } } }
}
```

With that, `{"@call": "formatDate", "args": {"value": {"@path": "/due"}}}` makes `/due` a date. An arg's `select`,
`cases` and `@prop` pointers read the call's own literal args, not the component's props: `"select": "/decimals"`
reads the call's `decimals`.

## Sidecars

The same annotations can live outside the catalog, in a file keyed by `catalogId`:

```json
{
  "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
  "types": { "phone": { "type": "string", "pattern": "^\\+[0-9]{7,15}$" } },
  "components": {
    "DateTimeInput": { "binds": { "value": { "type": "dateTime", "mode": "readWrite" } } }
  },
  "functions": {
    "formatDate": { "args": { "value": { "type": "date" } } }
  }
}
```

See [Sidecars](type-sources.md#sidecars) for how one is used.
