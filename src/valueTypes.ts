// The default value types, and resolving a type reference to a JSON Schema. A catalog's own `types` extend and
// override these. Money is deliberately not here: catalogs disagree on its shape (`{minorUnits, currency}` in roux,
// a plain number with a theme currency in a2ui-chakra), so each declares its own.
import type { JsonSchema, TypeRef } from "./types.js";

export const DEFAULT_VALUE_TYPES: Readonly<Record<string, JsonSchema>> = {
  any: {},
  text: { type: "string" },
  id: { type: "string" },
  email: { type: "string", format: "email" },
  url: { type: "string", format: "uri" },
  date: { type: "string", format: "date" },
  /** A time of day, `hh:mm` or `hh:mm:ss`, with no zone (JSON Schema's `time` format requires one). */
  time: { type: "string", pattern: String.raw`^\d{2}:\d{2}(:\d{2})?$` },
  dateTime: { type: "string", format: "date-time" },
  number: { type: "number" },
  integer: { type: "integer" },
  boolean: { type: "boolean" },
  textList: { type: "array", items: { type: "string" } },
};

export type Resolve = (ref: TypeRef) => JsonSchema;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A resolver over the defaults plus a catalog's (and a sidecar's) types; an unknown name is reported, then `{}`. */
export function resolver(types: Record<string, JsonSchema>, unknown: (name: string) => void): Resolve {
  const table: Record<string, JsonSchema> = { ...DEFAULT_VALUE_TYPES, ...types };
  const resolve: Resolve = (ref) => {
    if (typeof ref === "string") {
      const found = table[ref];
      if (found === undefined) {
        unknown(ref);
        return {};
      }
      return structuredClone(found);
    }
    if (isPlainObject(ref) && "array" in ref && Object.keys(ref).length === 1) {
      return { type: "array", items: resolve(ref.array as TypeRef) };
    }
    return structuredClone(ref as JsonSchema);
  };
  return resolve;
}
