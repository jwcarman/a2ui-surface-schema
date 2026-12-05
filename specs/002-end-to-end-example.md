# 002: An end-to-end example

**Status:** done, released in 0.4.0.

## Intent

Show a newcomer, in five minutes, the code they'd write on their own server to use this library, and let them run it.
Nothing in the repo shows the whole loop today: a guide shows the schemas, but not checking the agent's output before
it goes out, or the user's action when it comes back.

**Goals:** two small functions a reader can paste into a real server; one command that runs them on good and bad
input and prints what happened; a guide page that walks through them.

**Non-goals:** a UI, a renderer, a transport, a real agent. Those are options B and C, for later; they would reuse
this example's functions.

**Anti-goals:** an example whose code is mostly setup rather than this library; one that can go stale without a test
failing.

## Approaches

- **A. A runnable server-side example**: two functions and a script, no UI. *Picked*: it is exactly the code a
  newcomer writes, runs with one command, and can run in CI.
- B. A small full-stack app with web_core's renderer: convincing, but most of its code would be renderer, bundler and
  transport, and it churns with web_core.
- C. A real agent in the loop: the best story, but it needs an API key and runs differently each time.

## The design

`examples/end-to-end/`, in TypeScript, importing the package by its published name
(`@jwcarman/a2ui-surface-schema`) so the code pastes as it is. It uses A2UI's basic catalog from `@a2ui/web_core`
with `BASIC_CATALOG_SIDECAR`.

- **`surface.json`**: one surface on the basic catalog, small but covering each kind of check: a contact form with a
  heading bound to data, a name `TextField` with a `required` check, an email `TextField` with an `email` check, a
  `ChoicePicker` of topics, a `DateTimeInput` for a callback time, and a Save `Button` whose event's context carries
  the contact's `id` and `name`.
- **`server.ts`**, the code to copy:
  - `prepare(surface)`: derives the schemas once per surface (`surfaceSchema` with the sidecar) and compiles them with
    Ajv 2020 and `ajv-formats`. A surface the agent wrote that has problems is refused here, with the problems.
  - `beforeSend(prepared, model, update)`: applies an `updateDataModel` (root or a `path`) to a copy of the model the
    server is keeping, and checks the result against `populate`. Accepted: the new model. Refused: the Ajv errors.
  - `onAction(prepared, message, dataModel?)`: checks a renderer-to-agent `action` message. Its `context` must match
    `events[action.name]`; an event name the surface never sends is refused. When a data model came with it
    (`sendDataModel`), it must match `submit`.
  - `forAgent(errors)`: turns problems or Ajv errors into a short plain-text message the server can hand back to the
    agent, so it can fix its output.
- **`run.ts`**: runs each function on a good and a bad case (a missing heading, a name too long, an unknown event, an
  event with a missing `id`, a submitted email that isn't one) and prints accepted or refused, with `forAgent`'s
  message. `npm run example` runs it.
- **`README.md`**: what the example shows and how to run it, pointing at the guide.
- **The guide**: `docs/guides/end-to-end.md`, in the nav after Getting Started, walking through `server.ts`.
- **A test** (`test/example.test.ts`) runs the same cases and checks each outcome, so the example fails CI if it goes
  stale.

## Left to the builder

How the example's TypeScript runs from `npm run example` (Node's own type stripping, or a small dev dependency), and
how the test and the script resolve `@jwcarman/a2ui-surface-schema` to this repo's source.
