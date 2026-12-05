# End to End

This guide walks through the code a server writes to use the library, from the
[end-to-end example](https://github.com/jwcarman/a2ui-surface-schema/tree/main/examples/end-to-end). To run it:

```sh
npm install
npm run example
```

## The loop

An A2UI agent sends a surface (`updateComponents`), then the data that fills it (`updateDataModel`). The renderer
shows it, and when the user acts, sends an `action` back, with the surface's data model if the surface was created
with `sendDataModel`. Your server sits between the two, and checks both directions:

```text
agent ── updateComponents ──▶ server: prepare ──────────▶ renderer
agent ── updateDataModel ───▶ server: beforeSend ───────▶ renderer
agent ◀───────────────────── server: onAction ◀── action ── renderer
```

When the agent's output is refused, `forAgent` turns the reasons into a message the server hands back, so the agent
can fix it and send it again.

The surface is a contact form on A2UI's basic catalog: a heading and a reference bound to `/contact/displayName` and
`/contact/id`, a required name of at most 80 characters, an email, a picker of topics, a callback time, and a Save
button whose `saveContact` event carries the contact's `id` and `name`. The button's own checks require both, and keep
the name to 80 characters, so the renderer won't send the event until they pass
([`surface.json`](https://github.com/jwcarman/a2ui-surface-schema/blob/main/examples/end-to-end/surface.json)).

## prepare: once per surface

```ts
export function prepare(surface: Surface): Outcome<Prepared> {
  const { populate, submit, events, problems } = surfaceSchema(catalog, surface.components, {
    sidecar: BASIC_CATALOG_SIDECAR,
    problems: "collect",
  });
  if (problems.length > 0) {
    return {
      ok: false,
      issues: problems.map((problem) => ({ at: problem.component ?? problem.path ?? "/", message: problem.message })),
    };
  }
  const ajv = new Ajv2020({ allErrors: true, strict: false, formats: fullFormats });
  return {
    ok: true,
    value: {
      surfaceId: surface.surfaceId,
      populate: ajv.compile(populate),
      submit: ajv.compile(submit),
      events: Object.fromEntries(Object.entries(events).map(([name, schema]) => [name, ajv.compile(schema)])),
    },
  };
}
```

The agent wrote the surface, so it's checked too: with `problems: "collect"`, a surface that uses a component the
catalog doesn't have, or binds a path two ways, comes back as issues rather than a thrown error, ready for `forAgent`.
The schemas are derived once and compiled once; keep the result for as long as the surface lives.

For the contact form, `populate` requires what the surface shows (`displayName`, `id`) and types the rest:

```json
"topics": { "type": "array", "items": { "enum": ["news", "offers"] } }
```

`submit` holds the form's checks as the renderer runs them (`name` required, at most 80 characters; `email` matching
the renderer's email pattern), which only apply once the user has filled it in. `events.saveContact` is the context's
exact shape: `id` and `name`, nothing else, both held to the Save button's own checks, since those are what let the
renderer send the event.

## beforeSend: the agent's data

```ts
export function beforeSend(prepared: Prepared, model: Model, update: DataModelUpdate): Outcome<Model> {
  const next = new DataModel(structuredClone(model));
  try {
    next.set(update.path ?? "/", update.value);
  } catch (error) {
    if (error instanceof A2uiDataError) return refuse(error.message);
    throw error;
  }
  const value = next.get("/") as Model;
  return prepared.populate(value) ? { ok: true, value } : { ok: false, issues: issues(prepared.populate) };
}
```

An `updateDataModel` sets the root, or one path. Checking it alone would miss what it leaves out, so `beforeSend`
applies it to a copy of the model the server keeps, and checks the model the renderer would end up with. The model
given is never changed: keep the new one only when it's accepted.

The update is applied by `DataModel` from `@a2ui/web_core`, the renderer's own, so it lands exactly as it will on the
client: `null` removes the path, an index builds a list, and a path the renderer refuses, such as one through
`__proto__`, is refused here instead of reaching your server's objects.

```text
✓ accepted  a data model with what the surface shows
✗ refused  a data model missing the heading
  Your output was refused. Fix these and send it again:
  - /contact: must have required property 'displayName'
✗ refused  a topic the picker doesn't offer
  Your output was refused. Fix these and send it again:
  - /contact/topics/0: must be equal to one of the allowed values
```

## onAction: the user's action

```ts
export function onAction(
  prepared: Prepared,
  message: ActionMessage,
  dataModel?: DataModelMessage,
): Outcome<ActionMessage["action"]> {
  const { action } = message;
  if (action.surfaceId !== prepared.surfaceId) {
    return refuse(`The action is for surface "${action.surfaceId}", not "${prepared.surfaceId}".`);
  }
  // Own properties only, so an action named "toString" isn't taken for an event.
  const event = Object.hasOwn(prepared.events, action.name) ? prepared.events[action.name] : undefined;
  if (event === undefined) return refuse(`The surface sends no "${action.name}" event.`);
  const found = event(action.context) ? [] : issues(event);
  if (dataModel !== undefined) {
    if (!Object.hasOwn(dataModel.surfaces, prepared.surfaceId)) {
      found.push({ at: "/", message: `The data model sent has no surface "${prepared.surfaceId}".` });
    } else if (!prepared.submit(dataModel.surfaces[prepared.surfaceId])) {
      found.push(...issues(prepared.submit));
    }
  }
  return found.length === 0 ? { ok: true, value: action } : { ok: false, issues: found };
}
```

What comes back from the client is untrusted, whatever the renderer checked: an event the surface never sends is
refused, a context is checked against its event's schema, and a submitted data model against `submit`, so the form's
`@checks` hold on the server too. An accepted action is safe to hand to the agent or your own handler.

An action isn't the agent's output, so a refusal here goes to your server's log, or back to the client, rather than
to the agent. `npm run example` prints it as a list:

```text
✓ accepted  a save with the form filled in
✗ refused  an event the surface never sends
  - /: The surface sends no "deleteContact" event.
✗ refused  a save whose context has no id
  - /: must have required property 'id'
✗ refused  a save with a name too long
  - /name: must NOT have more than 80 characters
✗ refused  a save with an email that isn't one
  - /contact/email: must match pattern "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$"
```

## forAgent: telling the agent

```ts
export function forAgent(found: Issue[]): string {
  return ["Your output was refused. Fix these and send it again:", ...found.map((i) => `- ${i.at}: ${i.message}`)].join(
    "\n",
  );
}
```

Each issue names where (`/contact/topics/0`, or a component id for a surface's problem) and why, which is usually
enough for an agent to correct its output on the next turn.

## Making it yours

- The example uses `ajv`, `ajv-formats` and `@a2ui/web_core` (for `DataModel` and the basic catalog) beside this
  package; add them to your server's dependencies.
- Load your own catalog, and pass the sidecar that goes with it, or none if the catalog carries its own annotations.
- Keep each surface's `Prepared` and data model beside the surface, by `surfaceId`, for as long as it lives.
- The schemas are plain JSON Schema 2020-12, so a server in another language can use them the same way, with the
  sidecar from `@jwcarman/a2ui-surface-schema/sidecars/basic-v1_0.json`.
