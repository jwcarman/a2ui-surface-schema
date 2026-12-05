---
hide:
  - navigation
  - toc
---

<div class="jw-hero" markdown>

# ![](assets/favicon.svg){ .surface-schema-hero__mark } a2ui-surface-schema

<p class="jw-hero__tagline">Derive JSON Schema for an A2UI surface's data model from its catalog.</p>

A2UI v1.0 · JSON Schema 2020-12 · TypeScript · no runtime dependencies

<p class="jw-hero__actions">
  <a class="md-button md-button--primary" href="guides/getting-started/">Get started</a>
  <a class="md-button" href="https://github.com/jwcarman/a2ui-surface-schema">View on GitHub</a>
</p>

</div>

An [A2UI](https://a2ui.org) surface is put together at runtime: an agent picks components from a catalog and binds
their props to paths in a data model (`{"@path": "/contact/name"}`). Nothing says up front what that data model must
look like. This library reads the surface and the catalog and answers that question as JSON Schema, so you can check
what flows through the surface on your server.

```ts
import { surfaceSchema } from "@jwcarman/a2ui-surface-schema";

const { populate, submit, events } = surfaceSchema(catalog, surface.components);

ajv.validate(populate, dataModel);                    // what the agent sends in
const event = Object.hasOwn(events, action.name) ? events[action.name] : undefined;
event !== undefined && ajv.validate(event, action.context);    // what the user sends back
```

## What you get

<div class="grid cards" markdown>

-   **Populate**

    ---

    Every path the surface binds, typed. A path a component shows is required; a path only an input edits is
    optional, since the renderer creates it.

-   **Submit**

    ---

    Only the paths the user edits, held to the form's checks as the renderer runs them: `required`, `email`,
    `length`, `numeric` and `regex` become `not`, `pattern`, `minLength`, `minimum` and `pattern`, and a path a
    check reads is required.

-   **Events**

    ---

    One schema per event name for the context the renderer sends back: its keys and no others, each typed as the
    data model types it and held to the sender's own checks, a literal as that value, a function call by its return
    type.

-   **Works on any catalog**

    ---

    With no annotations at all, types are inferred from A2UI's common types (`DynamicString`, `DynamicNumber`, ...).
    A catalog's `valueSchema` annotations, or a sidecar file for a catalog you don't own, tighten them.

-   **Loud on bad input**

    ---

    A surface an agent wrote is untrusted. An unknown component, a missing child or a path used as two types throws
    a `SurfaceSchemaError` listing every problem, or comes back in a list if you'd rather decide.

-   **Plain JSON Schema**

    ---

    The output is standard JSON Schema 2020-12, so any validator works: Ajv in JavaScript, networknt or everit on
    the JVM, `jsonschema` in Python.

</div>

## Why

A2UI's own `@checks` run in the browser, one field at a time. That's good for the person filling in a form, but your
server can't trust it. With the schemas this library derives, the server checks the whole data model going in and
every action coming back.

A surface you keep (a saved composite) can also publish its populate schema as a tool's input schema. An agent that
fills it in then needs only the schema, not the whole catalog.

!!! note "Status"

    Published on npm as `@jwcarman/a2ui-surface-schema`, before 1.0: a minor version may change the API, and it may well
    change once the first real catalog (roux's) adopts the `valueSchema` extension.
