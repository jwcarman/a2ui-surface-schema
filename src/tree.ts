// The data model's shape as the walk builds it: objects, arrays and leaves, each remembering how components use it.
// Every use of a path is merged into one node; the node tree is then written out as JSON Schema twice, once for what
// populates the surface and once for what a submit sends.
import { ITEMS } from "./pointer.js";
import type { JsonSchema, Problem } from "./types.js";

interface Use {
  /** A component shows it (it must be supplied, unless something also writes it). */
  reads: boolean;
  /** The user edits it (the renderer creates it, so it needn't be supplied). */
  writes: boolean;
  /** An annotation says it must be present. */
  required: boolean;
  /** The components whose checks fail without it: the renderer fails a check whose value is missing. */
  checkedBy: Set<string>;
  /** A record field the record may lack. */
  optional: boolean;
  /** Where the uses came from, for problems; merging adds to the earlier node's, in place. */
  sources: Set<string>;
}

export type Leaf = Use & {
  kind: "leaf";
  schema: JsonSchema;
  nullable: boolean;
  /** What the value is: an annotation's constraints, which hold wherever the value is. */
  constraints: JsonSchema;
  /**
   * What each component's checks require of it, by component: these hold only on what a submit sends (all of them) or
   * an event (its sender's, which disable it), since a field starts out unfilled.
   */
  checks: Map<string, JsonSchema>;
};
/** `guessed`: an object only because a template's items usually are; a plain value bound to the item replaces it. */
export type ObjectNode = Use & { kind: "object"; props: Map<string, Node>; guessed?: true };
/**
 * An array of items, or (`keyed`) an object whose every value is an item: a map by id. `indexed`: known only from a
 * path's index (`/items/0`), which a map's key could be too.
 */
export type ArrayNode = Use & { kind: "array"; items: Node; keyed?: true; indexed?: true };
export type Node = Leaf | ObjectNode | ArrayNode;

const noUse = (source: string): Use => ({
  reads: false,
  writes: false,
  required: false,
  checkedBy: new Set(),
  optional: false,
  sources: new Set([source]),
});

export function leaf(schema: JsonSchema, use: Partial<Use> & { source: string }, nullable = false): Leaf {
  const { source, ...rest } = use;
  return { ...noUse(source), ...rest, kind: "leaf", schema, nullable, constraints: {}, checks: new Map() };
}

export function objectNode(source: string, use: Partial<Use> = {}): ObjectNode {
  return { ...noUse(source), ...use, kind: "object", props: new Map() };
}

export function arrayNode(items: Node, source: string, use: Partial<Use> = {}): ArrayNode {
  return { ...noUse(source), ...use, kind: "array", items };
}

/** A template's item nothing has read a field of yet: only an object is guessed, and one that gains a field isn't. */
const isGuess = (node: Node): boolean => (node as ObjectNode).guessed === true;

/** A key that is an array index, as the renderer reads one (web_core's): `0`, `12`, but not `007`. */
/** The most uses a conflict names on each side. */
const MAX_NAMED = 5;

const isIndex = (key: string): boolean => /^(0|[1-9]\d*)$/.test(key);

/** A leaf whose type nothing pins down: a DynamicValue, an event's context, a check's constraints alone. */
const isAny = (node: Node): boolean => node.kind === "leaf" && Object.keys(node.schema).length === 0;

function mergeUse(a: Use, b: Use): Use {
  return {
    reads: a.reads || b.reads,
    writes: a.writes || b.writes,
    required: a.required || b.required,
    // The later use's join the earlier's once the merge is done (`merge`), as its sources do.
    checkedBy: a.checkedBy,
    optional: a.optional && b.optional,
    // The later use's sources join the earlier's once the merge is done (`merge`), so a conflict names each apart.
    sources: a.sources,
  };
}

const LOWER_BOUNDS = new Set(["minimum", "exclusiveMinimum", "minLength", "minItems"]);
const UPPER_BOUNDS = new Set(["maximum", "exclusiveMaximum", "maxLength", "maxItems"]);

/** Both uses' constraints hold: a bound keeps the tighter value; any other keyword that differs keeps both (`allOf`). */
export function mergeConstraints(a: JsonSchema, b: JsonSchema): JsonSchema {
  const merged: JsonSchema = { ...a };
  const extra: JsonSchema[] = [];
  for (const [keyword, value] of Object.entries(b)) {
    const earlier = merged[keyword];
    if (earlier === undefined) merged[keyword] = value;
    else if (keyword === "allOf") merged.allOf = [...(earlier as JsonSchema[]), ...(value as JsonSchema[])];
    else if (LOWER_BOUNDS.has(keyword)) merged[keyword] = Math.max(Number(earlier), Number(value));
    else if (UPPER_BOUNDS.has(keyword)) merged[keyword] = Math.min(Number(earlier), Number(value));
    else if (JSON.stringify(earlier) !== JSON.stringify(value)) extra.push({ [keyword]: value });
  }
  if (extra.length > 0) merged.allOf = [...((merged.allOf as JsonSchema[] | undefined) ?? []), ...extra];
  return merged;
}

/** A leaf whose uses null allows: a use that pins nothing down defers to the other; otherwise both must allow it. */
function nullableOf(a: Leaf, b: Leaf): boolean {
  if (isAny(a)) return b.nullable;
  if (isAny(b)) return a.nullable;
  return a.nullable && b.nullable;
}

const jsonType = (value: unknown): string => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
};

/**
 * The JSON types a schema allows: its `type`s, its `const`'s or `enum`'s value types, or its `anyOf`/`oneOf` members'.
 * Undefined when it says none of those.
 */
function typesOf(schema: JsonSchema): Set<string> | undefined {
  if (schema.type !== undefined) return new Set([schema.type].flat().map(String));
  if ("const" in schema) return new Set([jsonType(schema.const)]);
  if (Array.isArray(schema.enum)) return new Set(schema.enum.map(jsonType));
  const members = [schema.anyOf, schema.oneOf].find(Array.isArray) as JsonSchema[] | undefined;
  if (members === undefined) return undefined;
  const all = new Set<string>();
  for (const member of members) {
    const types = typesOf(member);
    if (types === undefined) return undefined;
    for (const type of types) all.add(type);
  }
  return all;
}

/** A type another allows: the same one, or an integer where a number is allowed. */
const within = (type: string, types: Set<string>): boolean =>
  types.has(type) || (type === "integer" && types.has("number"));

/** Every type `inner` allows is within `outer`. */
const allWithin = (inner: Set<string>, outer: Set<string>): boolean => [...inner].every((type) => within(type, outer));

/** Some value both allow; an unknown type allows anything. */
function shareAValue(a: Set<string> | undefined, b: Set<string> | undefined): boolean {
  if (a === undefined || b === undefined) return true;
  return [...a].some((type) => within(type, b)) || [...b].some((type) => within(type, a));
}

/** The types a schema of only a `type` allows (`{ "type": "string" }`); undefined for any other schema. */
const bareTypes = (schema: JsonSchema): Set<string> | undefined =>
  Object.keys(schema).length === 1 && "type" in schema ? typesOf(schema) : undefined;

/**
 * Two types as one, when some value has both: the narrower when the other is a bare type it is within, else both
 * (`allOf`). Undefined when they share no value.
 */
function refine(a: JsonSchema, b: JsonSchema): JsonSchema | undefined {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  const aTypes = typesOf(a);
  const bTypes = typesOf(b);
  if (!shareAValue(aTypes, bTypes)) return undefined;
  const aBare = bareTypes(a);
  const bBare = bareTypes(b);
  if (aBare !== undefined && bTypes !== undefined && allWithin(bTypes, aBare)) return b;
  if (bBare !== undefined && aTypes !== undefined && allWithin(aTypes, bBare)) return a;
  return { allOf: [a, b] };
}

/** Each component's checks from both uses, merged into the earlier's in place. */
function mergeChecks(a: Map<string, JsonSchema>, b: Map<string, JsonSchema>): Map<string, JsonSchema> {
  for (const [component, checks] of b) a.set(component, mergeConstraints({ ...a.get(component) }, checks));
  return a;
}

/** Two leaves' schemas as one: a leaf that pins nothing down gives way to the other. */
function mergedSchema(a: Leaf, b: Leaf): JsonSchema | undefined {
  if (isAny(a)) return b.schema;
  if (isAny(b)) return a.schema;
  return refine(a.schema, b.schema);
}

/** Two leaves as one, when some value has both types (or one pins nothing down); constraints from both hold. */
function mergeLeaves(a: Leaf, b: Leaf, use: Use): Leaf | undefined {
  const schema = mergedSchema(a, b);
  if (schema === undefined) return undefined;
  return {
    ...use,
    kind: "leaf",
    schema,
    nullable: nullableOf(a, b),
    constraints: mergeConstraints(a.constraints, b.constraints),
    checks: mergeChecks(a.checks, b.checks),
  };
}

/** The later object's props merged into the earlier's, in place: the walk owns both, and only keeps the result. */
function mergeObjects(at: string, a: ObjectNode, b: ObjectNode, use: Use, problems: Problem[]): ObjectNode {
  for (const [key, node] of b.props) {
    const earlier = a.props.get(key);
    a.props.set(key, earlier === undefined ? node : merge(`${at}/${key}`, earlier, node, problems));
  }
  return { ...use, kind: "object", props: a.props };
}

/** The same node, structure kept, when it meets a use of the other kind: undefined if neither pins nothing down. */
function mergeStructure(at: string, a: Node, b: Node, use: Use, problems: Problem[]): Node | undefined {
  if (isAny(b) || isGuess(b)) return { ...a, ...use };
  if (isAny(a) || isGuess(a)) return { ...b, ...use };
  if (a.kind === "object" && b.kind === "object") return mergeObjects(at, a, b, use, problems);
  if (a.kind === "array" && b.kind === "array") return mergeArrays(at, a, b, use, problems);
  if (a.kind === "array") return withArray(at, a, b, use, problems, true);
  if (b.kind === "array") return withArray(at, b, a, use, problems, false);
  return undefined;
}

/** An array meeting a leaf or an object; `arrayFirst` when the array is the earlier use. */
function withArray(at: string, array: ArrayNode, other: Node, use: Use, problems: Problem[], arrayFirst: boolean) {
  // A list a leaf types (a picker's choices) read item by item, by an index or a template over it.
  if (other.kind === "leaf") return listItems(at, other, array, use, problems, !arrayFirst);
  // Only an object is left: a map meets paths to its entries, and a list none.
  return array.keyed ? mapWithEntries(at, array, other as ObjectNode, use, problems, arrayFirst) : undefined;
}

/** Two arrays: lists, maps, or a map and an index into it (one of its keys). */
function mergeArrays(at: string, a: ArrayNode, b: ArrayNode, use: Use, problems: Problem[]): Node | undefined {
  if (a.keyed === b.keyed) {
    const merged: ArrayNode = { ...a, ...use, items: merge(`${at}/*`, a.items, b.items, problems) };
    // It's known to be an array, not a map, unless both uses only index it.
    if (!b.indexed) delete merged.indexed;
    return merged;
  }
  // An index into a map is one of its keys.
  if (a.indexed || b.indexed) {
    return { ...(a.keyed ? a : b), ...use, items: merge(`${at}/*`, a.items, b.items, problems) };
  }
  return undefined;
}

/**
 * A list of plain values a leaf types, meeting reads of its items: the items take both uses. Reading fields of an item
 * is a conflict there, as it is in any plain value. The earlier use comes first in any conflict.
 */
function listItems(at: string, list: Leaf, array: ArrayNode, use: Use, problems: Problem[], listFirst: boolean) {
  if (list.schema.type !== "array" || array.keyed) return undefined;
  const declared = list.schema.items;
  const items = leaf(typeof declared === "object" && declared !== null ? (declared as JsonSchema) : {}, {
    source: [...list.sources].join(", "),
  });
  const merged = listFirst
    ? merge(`${at}/*`, items, array.items, problems)
    : merge(`${at}/*`, array.items, items, problems);
  // Items that aren't plain values conflicted (reported, the earlier kept): the list read first stays as it was.
  if (merged.kind !== "leaf") return { ...array, ...use, items: merged };
  return { ...list, ...use, schema: { ...list.schema, items: leafSchema(merged, []) } };
}

/**
 * A map meeting paths to some of its entries (`/byId/abc/name`): each entry is an item, so it types the items. The
 * earlier use comes first in any conflict.
 */
function mapWithEntries(
  at: string,
  map: ArrayNode,
  entries: ObjectNode,
  use: Use,
  problems: Problem[],
  mapFirst: boolean,
): ArrayNode {
  // One entry shows it, so other entries needn't have it.
  for (const entry of entries.props.values()) {
    if (entry.kind === "object") for (const prop of entry.props.values()) prop.optional = true;
  }
  const items = [...entries.props.values()].reduce(
    (held, node) => (mapFirst ? merge(`${at}/*`, held, node, problems) : merge(`${at}/*`, node, held, problems)),
    map.items,
  );
  return { ...map, ...use, items };
}

/** One node holding both uses; a conflict is reported and the earlier use kept. */
export function merge(at: string, a: Node, b: Node, problems: Problem[]): Node {
  const use = mergeUse(a, b);
  const merged =
    a.kind === "leaf" && b.kind === "leaf" ? mergeLeaves(a, b, use) : mergeStructure(at, a, b, use, problems);
  const path = at || "/";
  // Reported once per path, naming a few of the uses: a path used thousands of ways would make a huge message.
  if (
    merged === undefined &&
    !problems.some((problem) => problem.code === "conflictingTypes" && problem.path === path)
  ) {
    problems.push({
      code: "conflictingTypes",
      path,
      message:
        `${path} is used as ${describe(a)} (${named(a.sources)}) and as ${describe(b)} (${named(b.sources)}); ` +
        "keeping the first.",
    });
  }
  for (const source of b.sources) a.sources.add(source);
  for (const component of b.checkedBy) a.checkedBy.add(component);
  return merged ?? { ...a, ...use };
}

/** The first few sources, then how many more. */
function named(sources: Set<string>): string {
  const all = [...sources];
  const shown = all.slice(0, MAX_NAMED).join(", ");
  return all.length > MAX_NAMED ? `${shown} and ${all.length - MAX_NAMED} more` : shown;
}

function describe(node: Node): string {
  if ((node as ArrayNode).keyed) return "a map";
  if (node.kind !== "leaf") return `an ${node.kind}`;
  return JSON.stringify(node.schema);
}

/** Puts a node at a path's keys (`*` for an array's items), merging with whatever is there. */
export function insert(root: ObjectNode, keys: string[], node: Node, problems: Problem[]): ObjectNode {
  const source = [...node.sources].join(", ");
  // Built from the last key out: each key holds what the keys after it built.
  const wrapped = keys.reduceRight<Node>((inner, key) => {
    if (key === ITEMS) return arrayNode(inner, source);
    if (isIndex(key)) {
      // One item shows it, so other items needn't have it.
      if (inner.kind === "object") for (const prop of inner.props.values()) prop.optional = true;
      return { ...arrayNode(inner, source), indexed: true };
    }
    const object = objectNode(source);
    object.props.set(key, inner);
    return object;
  }, node);
  return merge("", root, wrapped, problems) as ObjectNode;
}

// Writing it out.

/** A list, of anything: Array.isArray narrows to a list of any, which would type nothing in it. */
const isList = (value: unknown): value is unknown[] => Array.isArray(value);

/** The leaf's schema with its constraints and the checks given, each held (a bound the tighter), and null where every
 * use allows it. */
function leafSchema(node: Leaf, checks: JsonSchema[]): JsonSchema {
  const schema = [node.constraints, ...checks].reduce<JsonSchema>((merged, part) => mergeConstraints(merged, part), {
    ...node.schema,
  });
  if (!node.nullable || Object.keys(schema).length === 0) return schema;
  const types: unknown = typeof schema.type === "string" ? [schema.type] : schema.type;
  // An enum or const would still turn null away, so only a bare type list takes it.
  if (isList(types) && !("enum" in schema) && !("const" in schema)) {
    return { ...schema, type: types.includes("null") ? types : [...types, "null"] };
  }
  return { anyOf: [schema, { type: "null" }] };
}

/** An array of the items' schema, or a map: an object whose every value has it. */
const collection = (node: ArrayNode, items: JsonSchema): JsonSchema =>
  node.keyed ? { type: "object", additionalProperties: items } : { type: "array", items };

/** It must be supplied to populate the surface: something shows it and nothing writes it, or it holds such a thing. */
function needsData(node: Node): boolean {
  if (node.reads && !node.writes) return true;
  if (node.kind === "object") return [...node.props.values()].some(needsData);
  if (node.kind === "array") return needsData(node.items);
  return false;
}

/** The populate schema: every bound path; each key required that the surface needs supplied. Checks don't hold, since a
 * field starts out unfilled. */
export function populateSchema(node: Node): JsonSchema {
  if (node.kind === "leaf") return leafSchema(node, []);
  if (node.kind === "array") return collection(node, populateSchema(node.items));
  const properties: JsonSchema = {};
  const required: string[] = [];
  for (const [key, child] of node.props) {
    properties[key] = populateSchema(child);
    if (needsData(child) && !child.optional) required.push(key);
  }
  return { type: "object", properties, ...(required.length > 0 ? { required } : {}) };
}

/** It's present whenever the component can act: the component's own checks fail without it, or without a part. */
export const checkedFor = (node: Node, component: string): boolean =>
  node.checkedBy.has(component) ||
  (node.kind === "object" && [...node.props.values()].some((child) => checkedFor(child, component))) ||
  (node.kind === "array" && checkedFor(node.items, component));

/**
 * A value an event's context reads, as the renderer sends it when `sender` acts: its sender's checks hold, since they
 * disable it; any other key may be missing.
 */
export function eventSchema(node: Node, sender: string): JsonSchema {
  if (node.kind === "leaf") return leafSchema(node, [node.checks.get(sender) ?? {}]);
  if (node.kind === "array") return collection(node, eventSchema(node.items, sender));
  const properties: JsonSchema = {};
  const required: string[] = [];
  for (const [key, child] of node.props) {
    properties[key] = eventSchema(child, sender);
    if (checkedFor(child, sender)) required.push(key);
  }
  return { type: "object", properties, ...(required.length > 0 ? { required } : {}) };
}

const writes = (node: Node): boolean =>
  node.writes ||
  (node.kind === "object" && [...node.props.values()].some(writes)) ||
  (node.kind === "array" && writes(node.items));

const mustSend = (node: Node): boolean =>
  ((node.required || node.checkedBy.size > 0) && node.writes) ||
  (node.kind === "object" && [...node.props.values()].some(mustSend)) ||
  (node.kind === "array" && mustSend(node.items));

/** The submit schema: only the paths the user edits, with their checks; a key required where a check requires it. */
export function submitSchema(node: Node): JsonSchema {
  if (node.kind === "leaf") return leafSchema(node, [...node.checks.values()]);
  if (node.kind === "array") return collection(node, submitSchema(node.items));
  const properties: JsonSchema = {};
  const required: string[] = [];
  for (const [key, child] of node.props) {
    if (!writes(child)) continue;
    properties[key] = submitSchema(child);
    if (mustSend(child)) required.push(key);
  }
  return { type: "object", properties, ...(required.length > 0 ? { required } : {}) };
}

/** Leaves whose type nothing pins down. */
export function unresolvedPaths(node: Node, at = ""): string[] {
  if (node.kind === "leaf") return isAny(node) ? [at || "/"] : [];
  if (node.kind === "array") return unresolvedPaths(node.items, `${at}/*`);
  return [...node.props].flatMap(([key, child]) => unresolvedPaths(child, `${at}/${key}`));
}

/** The node at a path's keys (`*` for an array's items), if the walk put one there. */
export function lookup(root: Node, keys: string[]): Node | undefined {
  let node: Node | undefined = root;
  for (const key of keys) {
    if (node === undefined) return undefined;
    // An array's items are at `*` or an index, a map's at any key; only an object has props, and a leaf has neither.
    if (node.kind === "array") node = key === ITEMS || node.keyed || isIndex(key) ? node.items : undefined;
    else node = node.kind === "object" ? node.props.get(key) : undefined;
  }
  return node;
}
