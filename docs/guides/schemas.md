# The Three Schemas

`surfaceSchema` walks the surface from `root` through every child and template, then visits any component nothing
listed. Each binding it finds is a *use* of a path: a component shows it, an input edits it, a check constrains it, or
an event reads it. All the uses of a path are merged into one node, and the tree of nodes is written out three ways.

## Populate

What the data model must hold for the surface to render completely. Use it to check what the agent sends in
(`updateDataModel`), or as the input schema of a tool that fills in a saved surface.

- Every bound path is there.
- A key is **required** when something shows it and nothing edits it, or when it holds such a thing. A path that only
  inputs edit is optional: the renderer creates it as the user types.
- A path only an event sends is optional: the renderer leaves a value the data model doesn't have out of the
  context.
- A template's list is required, even when its items bind nothing.
- An index in a path (`/items/0/name`) reads a list, as the renderer builds one for it. Only that item is known to
  hold `name`, so the list's other items needn't; a template over the same list can still require it.
- Checks don't apply here. A field starts out unfilled (an empty name, a half-typed email), and the data that
  populates a surface is that starting state. Checks hold on what the user sends: submit and events.
- Constraints from an annotation do apply, since they say what the value is (a Slider's `minimum`), not what the user
  must enter.

## Submit

What the paths the user edits hold when they act. Use it to check a whole form's values on the server.

- Only paths some input edits are here, with the objects and arrays that hold them.
- A key is **required** when a check reads it, or when it holds such a key: every check fails on a value that isn't
  there, as the renderer runs them.
- Checks become JSON Schema keywords, as web_core runs them: `required` turns away `null`, `""` and `[]`; `email` is
  the renderer's own email pattern; `length` is `minLength`/`maxLength`; `numeric` is `minimum`/`maximum`; `regex` is
  `pattern`, on at most 4096 characters. See [Checks](type-sources.md#checks).
- A check also needs the value it takes: `email`, `regex` and `length` a string, `numeric` a number. The renderer
  fails the whole rule when an argument fails, even inside an `or` or a `not`, so that type holds whatever the logic
  around the check.
- `and`, `or` and `not` are read for one value at a time: `and` is every part, `or` is `anyOf`, `not` is `not`.
  `or(not(required(x)), check(x))`, "empty, or valid", is how an optional field keeps its check without blocking an
  empty value: `x` is one of `null`, `""` and `[]`, or passes the check. A part that tests another path, or whose
  arguments are bound and only known when it runs, could go either way, so it allows anything here: `or(required(a),
  required(b))` asks nothing more of either.

## Events

One schema per event name, for the `context` the renderer sends when the user acts. Use it to check each action that
comes back.

- The schema has the context's keys and no others (`additionalProperties: false`). The renderer leaves out a value
  the data model doesn't have, so a bound key is required only when the sender's own checks require it; a literal is
  always sent, so it's required.
- A bound value is typed by everything the surface does with that path, so `{"@path": "/contact/name"}` is a string
  when a text field edits it.
- A bound value carries the sending component's own checks: a Button's `@checks` disable it until they pass, so a
  `length` check on the Save button gives the context's `name` its `maxLength`. Another component's checks don't stop
  the event, so they don't apply here; they hold in submit.
- A literal is that exact value (`const`). A list or an object holding bindings is resolved as the renderer resolves
  it: each binding typed, a missing value left out of an object and sent as `null` in a list, and a key written
  `@@x` sent as `@x`. A key starting with one `@` that isn't `@path` or `@call` makes the renderer refuse the event:
  an `invalidExpression` problem.
- A function call is typed by its catalog definition's `returnType` (`string`, `number`, `boolean`, `array` or
  `object`). `@index` is a non-negative integer.
- An event name sent from two places with different contexts gets `anyOf` of both. The same context sent twice is one
  schema. An event with no name is refused by the renderer: an `invalidExpression` problem.
- A handler takes one shape of context, so contexts of different keys, or a key holding different types, are an
  `eventContextsDiffer` problem. Contexts that differ only in their literal values (`{ "page": 1 }` and
  `{ "page": 2 }`) are one shape, and so are an untyped value and a typed one, or an integer and a number.

An action that is a `functionCall` runs on the client and sends no event, so it gets no schema here, but the paths its
arguments read are still typed.

## How uses of a path merge

Two uses of one path must allow some value in common. Where they don't (a string here, a number there), the walk
reports a `conflictingTypes` problem and keeps the first use's type. Otherwise:

| Uses | Result |
| --- | --- |
| a type and `{}` (anything) | the type |
| a bare type (`{ "type": "string" }`) and a narrower one within it (a date, an enum of strings, an integer within a number) | the narrower one |
| two other types some value has (`{ "type": "integer" }` and `{ "type": "number", "minimum": 1 }`) | both, as `allOf`, the first use's first |
| an object and an object | their keys, each merged in turn |
| an array and an array | their items, merged |
| a map and paths to some of its entries (`/byId/abc/name`) | the map, each entry merged into its items; only that entry is known to hold `name`, so the others needn't |
| a map and an array | a conflict |
| an object or an array, and `{}` | the object or array |
| two bounds (`minimum`, `maxLength`, ...) | the tighter one |
| any other differing constraint | both, under `allOf` |
| a nullable use and a non-nullable one | not nullable; a use typed `{}` doesn't count |

A path is required in populate if any use needs it, and edited if any use edits it.
