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
| `invalidComponent` | an entry in the components list that isn't an object with a string `id` and `component` |
| `duplicateId` | two components with one id |
| `recursiveTemplate` | a template that repeats a component inside itself |
| `tooDeep` | components, values or calls nested more than 100 deep, or a path of more than 100 keys |
| `invalidCheck` | a check whose arguments can't be read: a pattern that isn't a regular expression, a bad length |
| `forbiddenKey` | `__proto__`, `constructor` or `prototype` as a path's key, a field's name, an event's name or a context's key |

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
- `invalidComponent`: the entry is skipped.
- `duplicateId`: the last definition is used, as the renderer replaces a component by id. To derive a surface sent in
  several `updateComponents` messages, apply them by id first.
- `recursiveTemplate`: the template's list is typed, but not the component repeated inside itself.
- `tooDeep`: the walk goes no deeper there (a component it doesn't reach is still walked from the top, as any is); a
  path that long is skipped.
- `invalidCheck`: the check adds nothing.
- `forbiddenKey`: the path, field, event or context key is skipped.

A surface the agent wrote can hold anything, so whatever it holds is a problem: `surfaceSchema` doesn't throw anything
else, and its time grows with the surface's size.
