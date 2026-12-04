# The valueSchema Extension

A catalog says what its bindable props hold under `metadata.extensions.com_jwcarman_valueSchema`. A2UI v1.0 lets any
catalog carry extensions there, and requires a third-party extension's key to start with an identifier for whoever
owns it (`a2ui_` is reserved for A2UI's own), so the key is the reversed domain `com_jwcarman_` and then
`valueSchema`. These pages call it the valueSchema extension for short.

The extension's own JSON Schema is published at
[`https://jwcarman.github.io/a2ui-surface-schema/schema/value-schema.schema.json`](../schema/value-schema.schema.json).
Its `$defs` describe each part: `CatalogExtension`, `ComponentExtension` and `Sidecar`.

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
annotation replaces inference for that prop. There are four patterns.

### A fixed type

The prop always holds one type. `mode` says how the component uses the path: `read` (the default) shows it,
`readWrite` shows and edits it, and `write` only edits it. `constraints` adds JSON Schema keywords; a value of
`{"@prop": "<pointer>"}` takes it from one of the component's literal props, and is left out when that prop is
missing or bound.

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

## Sidecars

The same annotations can live outside the catalog, in a file keyed by `catalogId`:

```json
{
  "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
  "types": { "phone": { "type": "string", "pattern": "^\\+[0-9]{7,15}$" } },
  "components": {
    "DateTimeInput": { "binds": { "value": { "type": "dateTime", "mode": "readWrite" } } }
  }
}
```

See [Sidecars](type-sources.md#sidecars) for how one is used.
