// The valueSchema annotations, read as the extension's own schema (schema/value-schema.schema.json) reads them: a
// piece it refuses is reported and left out, so a typo can't quietly mistype a path or crash the walk.
import type { BindAnnotation, CatalogExtension, ComponentExtension, FunctionExtension, Sidecar } from "./types.js";

/** Says that the piece at `place` was left out, and why. */
export type Report = (place: string, why: string) => void;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Where a piece is: the whole annotation, or a path inside it. */
interface Place {
  whole: string;
  part: string;
}

const at = (place: Place, path: string): string => (path === "" ? place.whole : `${place.part} ${path}`);
const inside = (path: string, key: string): string => (path === "" ? key : `${path}.${key}`);

/** The first key that isn't one of `keys`, as a reason. */
function unknownKey(value: Json, keys: readonly string[]): string | undefined {
  const key = Object.keys(value).find((name) => !keys.includes(name));
  return key === undefined ? undefined : `"${key}" isn't a key the extension has`;
}

function isTypeRef(value: unknown): boolean {
  if (typeof value === "string") return true;
  if (!isObject(value)) return false;
  return !("array" in value) || (Object.keys(value).length === 1 && isTypeRef(value.array));
}

const isSelect = (value: unknown): boolean =>
  typeof value === "string" ||
  (Array.isArray(value) && value.length > 0 && value.every((pointer) => typeof pointer === "string"));

const isLiteral = (value: unknown): boolean => value === null || ["string", "number", "boolean"].includes(typeof value);

const isRule = (rule: unknown): boolean =>
  isObject(rule) &&
  unknownKey(rule, ["match", "type"]) === undefined &&
  isObject(rule.match) &&
  Object.values(rule.match).every(isLiteral) &&
  "type" in rule &&
  isTypeRef(rule.type);

/** What each key of a bind or field rule must hold, and what it says when it doesn't. */
const RULES = {
  type: [isTypeRef, "its type isn't a type"],
  default: [isTypeRef, "its default isn't a type"],
  container: [isTypeRef, "its container isn't a type"],
  select: [isSelect, "its select isn't a pointer or a list of them"],
  cases: [(value) => isObject(value) && Object.values(value).every(isTypeRef), "its cases aren't types by value"],
  when: [
    (value) => Array.isArray(value) && value.every(isRule),
    "its when isn't a list of rules, each a match and a type",
  ],
  nullable: [(value) => typeof value === "boolean", "its nullable isn't true or false"],
  optional: [(value) => typeof value === "boolean", "its optional isn't true or false"],
  mode: [
    (value) => value === "read" || value === "write" || value === "readWrite",
    "its mode isn't read, write or readWrite",
  ],
  constraints: [isObject, "its constraints aren't an object"],
  name: [(value) => typeof value === "string", "its name isn't a pointer"],
} satisfies Record<string, [test: (value: unknown) => boolean, why: string]>;

const COMMON = ["type", "select", "cases", "when", "default", "nullable"] as const;
const FIELD_KEYS = [...COMMON, "name", "optional"];
const BIND_KEYS = [...COMMON, "mode", "constraints", "fields", "container"];

/** Why a rule's `fields` aren't a list of field rules, or undefined when they are. */
function fieldsRefusal(held: unknown): string | undefined {
  if (!Array.isArray(held)) return "its fields aren't a list";
  for (const [index, field] of held.entries()) {
    const why = refusal(field, FIELD_KEYS);
    if (why !== undefined) return `its fields[${index}]: ${why}`;
  }
  return undefined;
}

/** Why one key of a rule doesn't hold what it must, or undefined when it does. */
function keyRefusal(key: string, held: unknown): string | undefined {
  if (key === "fields") return fieldsRefusal(held);
  // Every other key is one of RULES', as unknownKey found.
  const [test, why] = RULES[key as keyof typeof RULES];
  return test(held) ? undefined : why;
}

/** Why a bind or field rule isn't one, or undefined when it is. */
function refusal(value: unknown, keys: readonly string[]): string | undefined {
  if (!isObject(value)) return "it isn't an object";
  const unknown = unknownKey(value, keys);
  if (unknown !== undefined) return unknown;
  if (keys === FIELD_KEYS && !("name" in value)) return RULES.name[1];
  for (const [key, held] of Object.entries(value)) {
    const why = keyRefusal(key, held);
    if (why !== undefined) return why;
  }
  return undefined;
}

/** The entries of an object that `keep` keeps; anything else at `path` is reported. */
function entries<T>(
  value: unknown,
  place: Place,
  path: string,
  report: Report,
  keep: (entry: unknown, path: string) => T | undefined,
): Record<string, T> | undefined {
  if (!isObject(value)) {
    report(at(place, path), "it isn't an object");
    return undefined;
  }
  const kept: Record<string, T> = {};
  for (const [key, entry] of Object.entries(value)) {
    const held = keep(entry, inside(path, key));
    if (held !== undefined) kept[key] = held;
  }
  return kept;
}

/** An annotation's own keys: unknown ones reported and left out, each known one kept as `read` keeps it. */
function annotation(
  value: unknown,
  place: Place,
  path: string,
  report: Report,
  read: Record<string, (held: unknown, path: string) => unknown>,
): Json | undefined {
  if (!isObject(value)) {
    report(at(place, path), "it isn't an object");
    return undefined;
  }
  const kept: Json = {};
  for (const [key, held] of Object.entries(value)) {
    const keep = Object.hasOwn(read, key) ? read[key] : undefined;
    if (keep === undefined) {
      report(at(place, path), `"${key}" isn't a key the extension has`);
      continue;
    }
    const result = keep(held, inside(path, key));
    if (result !== undefined) kept[key] = result;
  }
  return kept;
}

function binds(value: unknown, place: Place, path: string, report: Report): Record<string, BindAnnotation> | undefined {
  return entries(value, place, path, report, (bind, where) => {
    const why = refusal(bind, BIND_KEYS);
    if (why === undefined) return bind as BindAnnotation;
    report(at(place, where), why);
    return undefined;
  });
}

function types(value: unknown, place: Place, path: string, report: Report): Record<string, Json> | undefined {
  return entries(value, place, path, report, (type, where) => {
    if (isObject(type)) return type;
    report(at(place, where), "it isn't an object");
    return undefined;
  });
}

function version(value: unknown, place: Place, path: string, report: Report): unknown {
  if (value === "1") return value;
  report(at(place, path), `it isn't "1"`);
  return undefined;
}

function component(value: unknown, place: Place, path: string, report: Report): ComponentExtension | undefined {
  return annotation(value, place, path, report, {
    binds: (held, where) => binds(held, place, where, report),
    templates: (held, where) =>
      entries(held, place, where, report, (over, prop) => {
        if (typeof over === "string") return over;
        report(at(place, prop), "it isn't a prop's name");
        return undefined;
      }),
  });
}

function fn(value: unknown, place: Place, path: string, report: Report): FunctionExtension | undefined {
  return annotation(value, place, path, report, {
    args: (held, where) => binds(held, place, where, report),
  });
}

/** A sidecar, as far as the extension's schema reads it; undefined when it isn't one at all. */
export function checkedSidecar(value: unknown, report: Report): Sidecar | undefined {
  const place = { whole: "the sidecar", part: "the sidecar's" };
  if (!isObject(value) || typeof value.catalogId !== "string") {
    report(place.whole, `it isn't an object with a string "catalogId"`);
    return undefined;
  }
  const kept = annotation(value, place, "", report, {
    // A key the extension has, set below where it's known to be a string.
    catalogId: () => undefined,
    version: (held, where) => version(held, place, where, report),
    types: (held, where) => types(held, place, where, report),
    components: (held, where) =>
      entries(held, place, where, report, (entry, name) => component(entry, place, name, report)),
    functions: (held, where) => entries(held, place, where, report, (entry, name) => fn(entry, place, name, report)),
  });
  // Its catalogId is a string, as checked above.
  return { ...kept, catalogId: value.catalogId };
}

/** A component's own annotation, named by its component. */
export function checkedComponent(value: unknown, name: string, report: Report): ComponentExtension {
  const place = { whole: `${name}'s annotation`, part: `${name}'s annotation` };
  return component(value, place, "", report) ?? {};
}

/** A function's own annotation, named by its function. */
export function checkedFunction(value: unknown, name: string, report: Report): FunctionExtension {
  const place = { whole: `${name}'s annotation`, part: `${name}'s annotation` };
  return fn(value, place, "", report) ?? {};
}

/** The catalog's own annotation. */
export function checkedCatalog(value: unknown, report: Report): CatalogExtension {
  const place = { whole: "the catalog's annotation", part: "the catalog's annotation" };
  const kept = annotation(value, place, "", report, {
    version: (held, where) => version(held, place, where, report),
    types: (held, where) => types(held, place, where, report),
  });
  return kept ?? {};
}
