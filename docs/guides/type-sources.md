# Where Types Come From

Each bound path is typed by the strongest source that says anything about it:

1. **The catalog's own annotations**: `metadata.extensions.com_jwcarman_valueSchema` on the component. See
   [The valueSchema Extension](value-schema.md).
2. **A sidecar**: the same annotations kept in a separate file, for a catalog you don't own.
3. **Inference** from the A2UI common type the prop is declared with.
4. **Nothing**: the path is typed `{}` (anything) and listed in `unresolved`.

Annotations aren't needed for the walk to work. They're for steering it: a date instead of a string, money instead of
anything, the fields of a table's rows, and which paths an input edits.

## Inference

With no annotation, a prop's catalog schema decides:

| Prop schema | The bound path holds |
| --- | --- |
| `DynamicString` | a string |
| `DynamicNumber` | a number |
| `DynamicBoolean` | a boolean |
| `DynamicStringList` | an array of strings |
| `DynamicValue`, `DataBinding` | anything (`{}`) |
| `anyOf` of several Dynamic types | any of them (`DynamicString` or `DynamicNumber` is `{"type": ["string", "number"]}`) |
| a schema with no type keywords at all | anything (`{}`) |
| `ChildList` as a template, `{"componentId", "path"}` | an array; the template's relative paths type its items, and `""` or `"."` binds an item itself |
| `Child`, `ComponentId` | nothing; the walk follows the child |
| `Action` | nothing itself; its event context and function call are walked |
| a literal schema (`type`, `enum`, `properties`, ...) | a binding there is an `unexpectedBinding` problem |

Every component also takes A2UI's common props: `@accessibility.label` and `.description` bind strings and
`.hidden` binds a boolean.

A component that takes `@checks` (it includes `Checkable`) is an input: its `value` prop is taken as **edited by the
user**. Every other binding is taken as **shown**. An annotation without a `mode` keeps this reading.

Local references (`#/$defs/...`) and `allOf` parts are followed. A catalog serialized from code (web_core's
`Catalog.toJson`) writes a bindable prop as `anyOf: [<literal type>, DataBinding, FunctionCall]`; the literal type is
what the path holds. A `oneOf` reads the same, as the basic catalog writes `Icon.name`; with more than one literal
type, the path is left untyped. An inline `anyOf: [{ event }, { functionCall }]` is read as an `Action`.

## Function calls

A prop bound to a function call (`{"@call": "formatCurrency", "args": {...}}`) has its arguments walked against the
function's definition in the catalog, so the path passed to `formatCurrency`'s `value` is a number. A function the
catalog doesn't define is an `unknownFunction` problem. `@index` is built in: its arguments are numbers, and it may
only be called inside a template.

An argument declared as a `DynamicValue` (the basic catalog's `formatDate` takes one) says nothing about its path. An
annotation on the function's `args` pins it down; see [Function arguments](value-schema.md#function-arguments).

## Checks

The standard checks name the path they check in their `value` argument, and add constraints to it in submit, and in
the events of the component that holds them; not in populate, since a field starts out unfilled. Each is read as
A2UI's own validators (web_core's) run it:

| Check | JSON Schema |
| --- | --- |
| `required` | not `null`, `""` or `[]` (`not: { enum: [null, "", []] }`) |
| `email` | a string matching the renderer's email pattern, `^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$` |
| `length` | a string, with `minLength` and `maxLength` |
| `numeric` | a number, with `minimum` and `maximum` |
| `regex` | a string, with `pattern` and `maxLength: 4096` |

Every check fails on a value that isn't there, so the path it checks is required in submit. The renderer fails a whole
rule when one of its checks can't take its argument, even inside an `or` or a `not`: `length` takes only a string (a
list never passes it), `numeric` only a number. So the type a check takes holds on its path whatever the logic around
it. `length` counts a string's UTF-16 units where JSON Schema counts characters; they differ only for characters past
U+FFFF, such as emoji.

A check whose own arguments the renderer refuses fails every time; that's an `invalidCheck` problem, and the check adds
no constraint:

- `length` or `numeric` with neither a `min` nor a `max`, or bounds that aren't finite numbers (for `length`, whole
  numbers of 0 or more);
- `regex` with no pattern, or one that isn't a literal string;
- a pattern longer than 256 characters, one outside the renderer's regular expression dialect (a backreference
  `\1`, a lookbehind, a named group, `\p{...}`), one that could take exponential time (a repeat inside a repeat,
  `^(a+)+$`; repeated branches that start alike, `(a|ab)*`; repeats that match the same characters, `a*a*`). These
  are the renderer's own rules, read the way web_core reads them.

A bound argument (`"min": {"@path": ...}`) isn't known until the check runs, so it adds no constraint either.

A check's `condition` bound straight to a path (`{"@path": "/form/valid"}`) makes that path what the spec says a
condition is: a boolean, or a validation result `{ "valid": boolean, "message"?: string }`.

The walk refuses the patterns the renderer refuses, but those rules catch the usual exponential shapes, not every slow
one, and a validator on your server runs whatever the schema holds. When patterns come from an agent, give your
validator a linear-time regex engine: Ajv takes one as its `code.regExp` option
(`new Ajv({ code: { regExp: re2 } })`, with the `re2` package).

## formatString

A `formatString` call's template is read as the renderer reads it: each `${/path}` and each `${call(...)}` inside it
is walked like any other binding or call. Anything a template shows is turned into text, so a path it shows holds
anything (and is listed in `unresolved` unless something else types it). A template the renderer can't read (an
unclosed `${`, a call it can't parse, more than its limits of length or depth) is an `invalidExpression` problem.

## Sidecars

For a catalog you don't own, keep the annotations in a sidecar file and pass it in:

```ts
const sidecar = {
  catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
  types: { phone: { type: "string", pattern: "^\\+[0-9]{7,15}$" } },
  components: {
    DateTimeInput: { binds: { value: { type: "dateTime", mode: "readWrite" } } },
  },
  functions: {
    formatDate: { args: { value: { type: "date" } } },
  },
};

surfaceSchema(catalog, components, { sidecar });
```

A sidecar is used only when its `catalogId` matches the catalog's; otherwise it's ignored and a `sidecarMismatch`
problem is reported. A sidecar, or an annotation in a catalog, is read as the extension's schema reads it: a piece the
schema refuses (a misspelled key, a `mode` of `edit`) is left out and reported as an `invalidAnnotation` problem. Where the catalog annotates a prop (or a function's arg) too, the catalog's annotation wins.

For A2UI's basic catalog, this package ships a sidecar: `BASIC_CATALOG_SIDECAR`. See
[The Basic Catalog](basic-catalog.md). The catalog's value types
win over the sidecar's in the same way.
