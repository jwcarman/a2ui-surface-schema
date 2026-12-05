// Runs the example's two checkpoints on good and bad input and prints what happened. `npm run example` runs it.
import {
  beforeSend,
  forAgent,
  onAction,
  prepare,
  type ActionMessage,
  type DataModelMessage,
  type Outcome,
  type Surface,
} from "./server.ts";
import contact from "./surface.json" with { type: "json" };

const prepared = prepare(contact as Surface);
if (!prepared.ok) throw new Error(forAgent(prepared.issues));
const surface = prepared.value;

function report(name: string, outcome: Outcome<unknown>): void {
  console.log(`${outcome.ok ? "✓ accepted" : "✗ refused"}  ${name}`);
  if (!outcome.ok) console.log(forAgent(outcome.issues).replace(/^/gm, "  "));
}

// Checkpoint 1: the agent's data model, before it goes out to the renderer.
const model = { contact: { displayName: "Ada Lovelace", id: "c-1" } };
report("a data model with what the surface shows", beforeSend(surface, {}, { value: model }));
report("a data model missing the heading", beforeSend(surface, {}, { value: { contact: { id: "c-1" } } }));
report("a topic the picker doesn't offer", beforeSend(surface, model, { path: "/contact/topics", value: ["spam"] }));

// Checkpoint 2: the user's action, when it comes back from the renderer.
const action = (changes: Partial<ActionMessage["action"]> = {}): ActionMessage => ({
  version: "1.0",
  action: {
    name: "saveContact",
    surfaceId: "contact",
    sourceComponentId: "save",
    timestamp: "2026-12-05T10:00:00Z",
    context: { id: "c-1", name: "Ada" },
    ...changes,
  },
});
const form = { name: "Ada", email: "ada@example.com", topics: ["news"], callback: "2026-12-06T09:30:00" };
const submitted = (fields: object): DataModelMessage => ({ version: "1.0", surfaces: { contact: { contact: fields } } });
report("a save with the form filled in", onAction(surface, action(), submitted(form)));
report("an event the surface never sends", onAction(surface, action({ name: "deleteContact" })));
report("a save whose context has no id", onAction(surface, action({ context: { name: "Ada" } })));
report("a save with a name too long", onAction(surface, action({ context: { id: "c-1", name: "A".repeat(81) } })));
report("a save with an email that isn't one", onAction(surface, action(), submitted({ ...form, email: "ada" })));
