# Getting Started

## Install

```sh
npm install @jwcarman/a2ui-surface-schema
```

The library is ESM only and has no runtime dependencies. You'll want a JSON Schema validator to use its output;
these docs use [Ajv](https://ajv.js.org).

## A worked example

Take a contact form drawn from A2UI's basic catalog: a heading, two text fields with checks, and a Save button that
sends an event.

```json
[
  { "id": "root", "component": "Column", "children": ["title", "name", "email", "save"] },
  { "id": "title", "component": "Text", "text": { "@path": "/contact/displayName" } },
  { "id": "name", "component": "TextField", "label": "Name", "value": { "@path": "/contact/name" },
    "@checks": [{ "condition": { "@call": "required", "args": { "value": { "@path": "/contact/name" } } },
                  "message": "Name is required" }] },
  { "id": "email", "component": "TextField", "label": "Email", "value": { "@path": "/contact/email" },
    "@checks": [{ "condition": { "@call": "email", "args": { "value": { "@path": "/contact/email" } } },
                  "message": "Not an email" }] },
  { "id": "saveLabel", "component": "Text", "text": "Save" },
  { "id": "save", "component": "Button", "child": "saveLabel",
    "action": { "event": { "name": "save",
                           "context": { "id": { "@path": "/contact/id" }, "name": { "@path": "/contact/name" } } } } }
]
```

Pass the catalog document and the components:

```ts
import { surfaceSchema } from "@jwcarman/a2ui-surface-schema";

const { populate, submit, events, unresolved } = surfaceSchema(catalog, components);
```

**`populate`** has every bound path. `displayName` is shown and nothing edits it, so it's required. `name` and
`email` are edited by the text fields, so the renderer creates them and they're optional. `id` is only sent by the
event, and the renderer sends an event without a value that's missing, so it's optional too.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "contact": {
      "type": "object",
      "properties": {
        "displayName": { "type": "string" },
        "name": { "type": "string" },
        "email": { "type": "string" },
        "id": {}
      },
      "required": ["displayName"]
    }
  },
  "required": ["contact"]
}
```

**`submit`** has only what the user edits, held to the checks as the renderer runs them. The `required` check
makes `name` required and turns away `null`, `""` and `[]`. The `email` check adds the renderer's own email pattern,
and makes `email` required too: the renderer's email check fails a value that isn't there. Checks hold here and not in
`populate`, since a form starts out unfilled.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "contact": {
      "type": "object",
      "properties": {
        "name": { "type": "string", "not": { "enum": [null, "", []] } },
        "email": { "type": "string", "pattern": "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$" }
      },
      "required": ["name", "email"]
    }
  },
  "required": ["contact"]
}
```

**`events.save`** is the context the renderer sends when Save is pressed: `id` and `name`, and nothing else. Either
may be missing, since the renderer leaves out a value the data model doesn't have.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": { "id": {}, "name": { "type": "string" } },
  "additionalProperties": false
}
```

**`unresolved`** is `["/contact/id"]`: nothing in the surface says what type `id` holds, so it accepts anything. An
annotation would pin it down; see [Where Types Come From](type-sources.md).

## Validating

The schemas are JSON Schema 2020-12, so use Ajv's 2020 build. A `format` (a date's, from the basic catalog's
sidecar) needs `ajv-formats`.

```ts
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

const ajv = addFormats(new Ajv2020({ allErrors: true }));
const checkSave = ajv.compile(events.save);

// When the renderer sends an action:
if (action.name === "save" && !checkSave(action.context)) {
  throw new Error(ajv.errorsText(checkSave.errors));
}
```

Derive the schemas once per surface, when the agent sends `updateComponents`, and keep the compiled validators
beside the surface.

## When the surface is wrong

If the surface has something unexpected in it, such as a component the catalog doesn't define, `surfaceSchema`
throws a `SurfaceSchemaError` that lists every problem it found. See [Unexpected Input](problems.md) for the codes,
and for how to collect problems instead of throwing.
