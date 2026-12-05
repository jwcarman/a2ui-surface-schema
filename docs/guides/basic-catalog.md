# The Basic Catalog

A2UI's v1.0 basic catalog (`https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json`) carries no valueSchema
annotations, and a few of its props say less than the data they show. This package ships a sidecar for it:

```ts
import { BASIC_CATALOG_SIDECAR, surfaceSchema } from "@jwcarman/a2ui-surface-schema";

const { populate, submit, events } = surfaceSchema(catalog, components, { sidecar: BASIC_CATALOG_SIDECAR });
```

The same sidecar is published as JSON, for a server that isn't written in JavaScript:
`@jwcarman/a2ui-surface-schema/sidecars/basic-v1_0.json`.

## What it types

| Where | Without the sidecar | With it |
| --- | --- | --- |
| `Text.text` | a string | a string, number or boolean, since a `Text` shows any of them (`"quantity": 3`) |
| `Icon.name` | anything (`{}`), so a bound path is unresolved | one of the catalog's icon names, or `{ "svgPath": "..." }` |
| `formatDate`'s `value` | anything (`{}`), so the path is unresolved | a timestamp `formatDate` reads: a date (`2025-12-28`), with a time after `T` or a space (`2025-12-15 10:15:00`) and a zone (`Z`, `+05:30` or `+0530`) optional; or `""`, which it shows as nothing |
| `DateTimeInput.value` | a string | what the picker writes: a date (`2025-07-15`), a time (`19:00`), or both (`2025-07-15T19:00:00`, the zone optional) by `enableDate` and `enableTime`; or `""`, as an unset picker holds. A combined picker with its date cleared writes `T19:00:00`, and with its time cleared `2025-07-15T:00`; both are taken |
| `Slider.value` | a number | a number from `min` (0 when left out) to `max` |
| `ChoicePicker.value` | a list of strings | a list of the options' values, at most one when `variant` is `mutuallyExclusive` (the default) |

Everything else is inferred from the catalog as usual; see [Where Types Come From](type-sources.md).

## How it's tested

The sidecar is tested against every example A2UI publishes with the catalog, as `@a2ui/web_core` ships them. Each
example must derive with no problems, and nothing unresolved but the paths a `formatString` template only shows as
text, and the data it populates its surface with must pass its `populate` schema. `formatDate`'s type is checked
against web_core's own timestamp parser. It takes the ISO forms every JavaScript engine reads, not the looser ones
only V8 accepts, and it can't tell a leap year, so it takes `2023-02-29`, which `formatDate` shows as nothing. A test also fails if the catalog's list of icon names changes, so the sidecar can't fall behind it.
