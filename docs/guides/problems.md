# Unexpected Input

A surface an agent wrote is untrusted, so unexpected input fails loudly. `surfaceSchema` walks the whole surface
first, then throws one `SurfaceSchemaError` that lists every problem it found, not just the first.

```text
SurfaceSchemaError: The surface has 2 problems:
- [unknownComponent] chart is a "PieChart", which the catalog doesn't define.
- [conflictingTypes] /total is used as {"type":"string"} (title) and as {"type":"number"} (amount); keeping the first.
```

The error's `problems` property holds them as objects:

```ts
interface Problem {
  code: ProblemCode;
  component?: string; // the component it was found on, when there is one
  path?: string;      // the data-model path, when there is one
  message: string;
}
```

## The codes

| Code | Found |
| --- | --- |
| `conflictingTypes` | one path used as two types no value has (a string here, a boolean there) |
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
| `invalidAnnotation` | an annotation that says one thing two ways (`when` and `select`) |

## Deciding for yourself

Pass `{ problems: "collect" }` and nothing is thrown. `problems` comes back beside schemas made as well as the input
allows, and you choose which codes matter:

```ts
import { surfaceSchema, SurfaceSchemaError } from "@jwcarman/a2ui-surface-schema";

const result = surfaceSchema(catalog, components, { problems: "collect" });
const fatal = result.problems.filter((problem) => problem.code !== "undeclaredProp");
if (fatal.length > 0) throw new SurfaceSchemaError(fatal);
```

What "as well as the input allows" means for each code:

- `conflictingTypes`: the path keeps the type of its first use.
- `unknownComponent`, `missingChild`: the component is skipped, along with its children.
- `undeclaredProp`, `unexpectedBinding`: the prop is skipped.
- `outsideTemplate`, `emptyPath`: the binding is skipped.
- `unknownFunction`: the call's arguments are still walked, typed `{}`, and its return is `{}`.
- `unknownValueType`: the type is `{}`.
- `sidecarMismatch`: the sidecar is ignored.
- `eventContextsDiffer`: the event's schema accepts any of its contexts (`anyOf`).
- `templatePathMismatch`: the template is still walked over the path it names.
