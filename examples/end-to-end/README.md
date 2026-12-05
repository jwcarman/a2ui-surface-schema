# End to end

The code a server writes to use `@jwcarman/a2ui-surface-schema`, and a script that runs it.

An A2UI agent sends a surface, then the data that fills it; the renderer sends back what the user did. This example
checks both directions, at two checkpoints:

1. **Before a data model goes out**, `beforeSend` applies the agent's `updateDataModel` to the model the server keeps,
   and checks the result against the surface's `populate` schema. Data the surface can't show is refused, and
   `forAgent` turns the reasons into a message the agent can fix its output from.
2. **When an action comes back**, `onAction` checks the event's `context` against that event's schema, and the data
   model sent with it (`sendDataModel`) against `submit`, which carries the form's checks.

Both rest on `prepare`, which derives a surface's schemas once, with A2UI's basic catalog and
`BASIC_CATALOG_SIDECAR`, and compiles them with Ajv. `beforeSend` applies updates with `@a2ui/web_core`'s own
`DataModel`, so they land as they will in the renderer.

## Run it

```bash
npm install
npm run example
```

It builds the package, then prints each case, accepted or refused. A refusal of the agent's data shows the message
that goes back to the agent; a refusal of the user's action shows what the server would log. Node runs the TypeScript
as it is, which needs Node 22.18 or later.

## The files

| File | What it is |
| --- | --- |
| [`server.ts`](server.ts) | `prepare`, `beforeSend`, `onAction` and `forAgent`: the code to copy |
| [`surface.json`](surface.json) | the surface: a contact form on A2UI's basic catalog |
| [`run.ts`](run.ts) | the cases `npm run example` prints |

`test/example.test.ts` runs the same cases, so the example can't go stale without the build failing.

The guide walks through `server.ts`: [End to End](https://jwcarman.github.io/a2ui-surface-schema/guides/end-to-end/).
