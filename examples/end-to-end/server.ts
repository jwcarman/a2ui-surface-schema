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
