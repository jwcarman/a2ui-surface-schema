// The code a server writes to check what goes into an A2UI surface and what comes back out of it. prepare() runs
// once per surface; the functions below it run on each message.
import { readFileSync } from "node:fs";
import {
  BASIC_CATALOG_SIDECAR,
  surfaceSchema,
  type CatalogDocument,
  type SurfaceComponent,
} from "@jwcarman/a2ui-surface-schema";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

// A real server loads the catalog its renderer uses. This one reads A2UI's basic catalog as @a2ui/web_core ships it.
const catalog = JSON.parse(
  readFileSync(
    new URL("../../node_modules/@a2ui/web_core/src/v1_0/schemas/catalogs/basic/catalog.json", import.meta.url),
    "utf8",
  ),
) as CatalogDocument;

/** One reason something was refused: where, and why. */
export interface Issue {
  at: string;
  message: string;
}

/** Accepted, with a value; or refused, with the reasons. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

/** A surface as the agent sends it in `updateComponents`. */
export interface Surface {
  surfaceId: string;
  components: SurfaceComponent[];
}

/** A surface's schemas, compiled: what may populate it, what it submits, and each event's context. */
export interface Prepared {
  surfaceId: string;
  populate: ValidateFunction;
  submit: ValidateFunction;
  events: Record<string, ValidateFunction>;
}

/** Derives a surface's schemas and compiles them. A surface with problems is refused, with the problems. */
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
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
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

/** A surface's data model, as the server keeps it. */
export type Model = Record<string, unknown>;

/** The body of an `updateDataModel` message: a value for the root, or for one JSON Pointer path. */
export interface DataModelUpdate {
  path?: string;
  value?: unknown;
}

/**
 * Applies an update the agent wants to send to a copy of the model, and checks the result against `populate`.
 * Accepted: the new model, to keep and send. Refused: why. The model given is never changed.
 */
export function beforeSend(prepared: Prepared, model: Model, update: DataModelUpdate): Outcome<Model> {
  const next = apply(structuredClone(model), update);
  return prepared.populate(next) ? { ok: true, value: next } : { ok: false, issues: issues(prepared.populate) };
}

/** Turns the issues into a message the server can hand back to the agent, so it can fix its output. */
export function forAgent(found: Issue[]): string {
  return ["Your output was refused. Fix these and send it again:", ...found.map((i) => `- ${i.at}: ${i.message}`)].join(
    "\n",
  );
}

/** The model an update leaves: no path (or `/`) sets the root; a path without a value removes that key. */
function apply(model: Model, update: DataModelUpdate): Model {
  if (update.path === undefined || update.path === "/") return update.value as Model;
  const keys = update.path
    .split("/")
    .slice(1)
    .map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
  const last = keys.pop() as string;
  let parent: Record<string, unknown> = model;
  for (const key of keys) {
    const child = parent[key];
    parent = typeof child === "object" && child !== null ? (child as Record<string, unknown>) : (parent[key] = {});
  }
  if ("value" in update) parent[last] = update.value;
  else delete parent[last];
  return model;
}

/** The errors from a validator's last run, as issues. */
function issues(validate: ValidateFunction): Issue[] {
  return (validate.errors ?? []).map((error) => ({ at: error.instancePath || "/", message: error.message ?? "" }));
}

/** A renderer-to-agent `action` message: a user's action on a surface. */
export interface ActionMessage {
  version: "1.0";
  action: {
    name: string;
    surfaceId: string;
    sourceComponentId: string;
    timestamp: string;
    context: Record<string, unknown>;
  };
}

/** The data model a renderer sends with an action when the surface was created with `sendDataModel`. */
export interface DataModelMessage {
  version: "1.0";
  surfaces: Record<string, unknown>;
}

/**
 * Checks an action before the agent acts on it: the event must be one the surface sends, with the context it
 * carries; a data model sent with it must be what the surface submits. Accepted: the action.
 */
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
      return refuse(`The data model sent has no surface "${prepared.surfaceId}".`);
    }
    if (!prepared.submit(dataModel.surfaces[prepared.surfaceId])) found.push(...issues(prepared.submit));
  }
  return found.length === 0 ? { ok: true, value: action } : { ok: false, issues: found };
}

/** Refused, for one reason that applies to the whole message. */
function refuse(message: string): Outcome<never> {
  return { ok: false, issues: [{ at: "/", message }] };
}
