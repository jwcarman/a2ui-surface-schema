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
user**. Every other binding is taken as **shown**.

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

The standard checks name the path they check in their `value` argument, and add constraints to it in submit and in
events, not in populate (a field starts out unfilled):

| Check | JSON Schema |
| --- | --- |
| `required` | the key is required in submit, and isn't `null`, `""` or `[]` (`not: { enum: [null, "", []] }`) |
| `email` | `format: "email"` |
| `length` | `minLength`, `maxLength` for a string, `minItems`, `maxItems` for a list (both when the type isn't known) |
| `numeric` | `minimum`, `maximum` |
| `regex` | `pattern`, with `maxLength: 4096` |

Each reads its arguments as A2UI's own validators (web_core's) do: `required` turns away an empty value, not only a
missing one; `length` counts a list's items as well as a string's characters; and `regex` reads its pattern with the
`u` flag and doesn't match a value over 4096 characters. An argument the check can't be read from is an `invalidCheck`
problem, and the check adds nothing: a pattern that isn't a regular expression or is longer than 256 characters (the
renderer's limit), or a length that isn't a whole number of 0 or more. A bound argument (`"min": {"@path": ...}`) isn't
known until the user acts, so it adds nothing either.

A check's `condition` bound straight to a path (`{"@path": "/form/valid"}`) makes that path a boolean.

A `pattern` comes from the surface, so an agent can write one that takes a backtracking regex engine exponential time
(`^(a+)+$`). The renderer refuses such patterns, but a validator on your server runs whatever the schema holds. When
patterns come from an agent, give your validator a linear-time regex engine: Ajv takes one as its `code.regExp`
option (`new Ajv({ code: { regExp: re2 } })`, with the `re2` package).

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
problem is reported. Where the catalog annotates a prop (or a function's arg) too, the catalog's annotation wins.

For A2UI's basic catalog, this package ships a sidecar: `BASIC_CATALOG_SIDECAR`. See
[The Basic Catalog](basic-catalog.md). The catalog's value types
win over the sidecar's in the same way.
