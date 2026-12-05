# API

Everything is exported from the package root:

```ts
import { surfaceSchema, SurfaceSchemaError, DEFAULT_VALUE_TYPES } from "@jwcarman/a2ui-surface-schema";
import type { SurfaceSchema, Options, Problem, CatalogDocument, SurfaceComponent } from "@jwcarman/a2ui-surface-schema";
```

## `surfaceSchema`

```ts
function surfaceSchema(
  catalog: CatalogDocument,
  components: SurfaceComponent[],
  options?: Options,
): SurfaceSchema;
```

Derives the schemas for one surface.

- `catalog`: an A2UI v1.0 catalog document, as JSON.
- `components`: the surface's components, as an `updateComponents` message sends them, each id once. For a surface
  sent in several messages, apply them by id first, as the renderer does: a later component replaces an earlier one.
- `options`: see [`Options`](#options).

Throws a [`SurfaceSchemaError`](#surfaceschemaerror) if it finds any unexpected input, unless
`options.problems` is `"collect"`. It never changes its arguments.

## `SurfaceSchema`

What `surfaceSchema` returns. Each schema carries
`"$schema": "https://json-schema.org/draft/2020-12/schema"`.

| Property | Type | Holds |
| --- | --- | --- |
| `populate` | `JsonSchema` | every path the surface binds; see [Populate](../guides/schemas.md#populate) |
| `submit` | `JsonSchema` | the paths the user edits; see [Submit](../guides/schemas.md#submit) |
| `events` | `Record<string, JsonSchema>` | each event's context, by event name; see [Events](../guides/schemas.md#events) |
| `unresolved` | `string[]` | paths typed `{}` because nothing says more, as JSON Pointers (`/rows/*/id`) |
| `problems` | `Problem[]` | unexpected input, when collected; otherwise always empty |

## `Options`

| Option | Type | Default | Does |
| --- | --- | --- | --- |
| `sidecar` | `Sidecar` | none | annotations for a catalog that has none of its own (or only some); see [Sidecars](../guides/type-sources.md#sidecars) |
| `problems` | `"throw"` or `"collect"` | `"throw"` | `"collect"` returns problems instead of throwing; see [Unexpected Input](../guides/problems.md) |

## `SurfaceSchemaError`

```ts
class SurfaceSchemaError extends Error {
  readonly problems: Problem[];
  constructor(problems: Problem[]);
}
```

Thrown with every problem the walk found. Its `message` lists them, one line each, as `- [code] message`. You can
throw one yourself from collected problems.

## `Problem` and `ProblemCode`

```ts
interface Problem {
  code: ProblemCode;
  component?: string;
  path?: string;
  message: string;
}

type ProblemCode =
  | "conflictingTypes" | "unknownComponent" | "missingChild" | "undeclaredProp" | "unexpectedBinding"
  | "outsideTemplate" | "emptyPath" | "unknownFunction" | "unknownValueType" | "sidecarMismatch"
  | "eventContextsDiffer" | "templatePathMismatch" | "invalidAnnotation" | "invalidComponent" | "duplicateId"
  | "recursiveTemplate" | "tooDeep" | "invalidCheck" | "forbiddenKey" | "invalidExpression";
```

[Unexpected Input](../guides/problems.md) says what each code means.

## `DEFAULT_VALUE_TYPES`

```ts
const DEFAULT_VALUE_TYPES: Readonly<Record<string, JsonSchema>>;
```

The value types every catalog starts with; see [Value types](../guides/value-schema.md#value-types).

## `BASIC_CATALOG_SIDECAR`

```ts
const BASIC_CATALOG_SIDECAR: Sidecar;
```

The sidecar for A2UI's v1.0 basic catalog, also published as JSON at
`@jwcarman/a2ui-surface-schema/sidecars/basic-v1_0.json`; see [The Basic Catalog](../guides/basic-catalog.md).

## Input types

```ts
/** A JSON Schema (2020-12) fragment. */
type JsonSchema = { [keyword: string]: unknown };

/** An A2UI v1.0 catalog document (the parts this library reads). */
interface CatalogDocument {
  catalogId: string;
  components: Record<string, JsonSchema & { metadata?: { extensions?: { com_jwcarman_valueSchema?: ComponentExtension } } }>;
  functions?: Record<string, JsonSchema & { metadata?: { extensions?: { com_jwcarman_valueSchema?: FunctionExtension } } }>;
  $defs?: Record<string, JsonSchema>;
  metadata?: { extensions?: { com_jwcarman_valueSchema?: CatalogExtension } };
}

/** One component of a surface, as `updateComponents` sends it. */
interface SurfaceComponent {
  id: string;
  component: string;
  [prop: string]: unknown;
}
```

## Extension types

These describe [the valueSchema extension](../guides/value-schema.md); its published JSON Schema says the same.

```ts
/** A value type's name, `{ array: <ref> }`, or an inline JSON Schema. */
type TypeRef = string | { array: TypeRef } | JsonSchema;

type Mode = "read" | "write" | "readWrite";

/** `metadata.extensions.com_jwcarman_valueSchema` on the catalog. */
interface CatalogExtension {
  version?: string;
  types?: Record<string, JsonSchema>;
}

/** `metadata.extensions.com_jwcarman_valueSchema` on a component. */
interface ComponentExtension {
  binds?: Record<string, BindAnnotation>;
  /** A ChildList prop whose template repeats over a bound prop's records, by name: { "rowActions": "rows" }. */
  templates?: Record<string, string>;
}

/** `metadata.extensions.com_jwcarman_valueSchema` on a function: its args' annotations, by arg name. */
interface FunctionExtension {
  args?: Record<string, BindAnnotation>;
}

/** What one bindable prop's path holds. */
interface BindAnnotation {
  type?: TypeRef;
  select?: string | string[];
  cases?: Record<string, TypeRef>;
  when?: WhenRule[];
  default?: TypeRef;
  nullable?: boolean;
  mode?: Mode;
  constraints?: Record<string, unknown>;
  fields?: FieldRule[];
  container?: TypeRef;
}

/** One field of the records a generic component shows. */
interface FieldRule {
  name: string;
  type?: TypeRef;
  select?: string | string[];
  cases?: Record<string, TypeRef>;
  when?: WhenRule[];
  default?: TypeRef;
  nullable?: boolean;
  optional?: boolean;
}

/** The type a rule gives when every pointer reaches the literal it names; the first that matches picks. */
interface WhenRule {
  match: Record<string, string | number | boolean | null>;
  type: TypeRef;
}

/** Annotations kept beside a catalog you don't own. */
interface Sidecar extends CatalogExtension {
  catalogId: string;
  components?: Record<string, ComponentExtension>;
  functions?: Record<string, FunctionExtension>;
}
```
