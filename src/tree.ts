// The data model's shape as the walk builds it: objects, arrays and leaves, each remembering how components use it.
// Every use of a path is merged into one node; the node tree is then written out as JSON Schema twice, once for what
// populates the surface and once for what a submit sends.
import type { JsonSchema, Problem } from "./types.js";

interface Use {
  /** A component shows it (it must be supplied, unless something also writes it). */
  reads: boolean;
  /** The user edits it (the renderer creates it, so it needn't be supplied). */
  writes: boolean;
  /** A check or an annotation says it must be present. */
  required: boolean;
  /** A record field the record may lack. */
  optional: boolean;
  /** Where the uses came from, for problems. */
  sources: string[];
}

export type Leaf = Use & {
  kind: "leaf";
  schema: JsonSchema;
  nullable: boolean;
  constraints: JsonSchema;
};
export type ObjectNode = Use & { kind: "object"; props: Map<string, Node> };
/** An array of items, or (`keyed`) an object whose every value is an item: a map by id. */
export type ArrayNode = Use & { kind: "array"; items: Node; keyed?: true };
export type Node = Leaf | ObjectNode | ArrayNode;

const noUse = (source: string): Use => ({
  reads: false,
  writes: false,
  required: false,
  optional: false,
  sources: [source],
});

export function leaf(schema: JsonSchema, use: Partial<Use> & { source: string }, nullable = false): Leaf {
  const { source, ...rest } = use;
  return { ...noUse(source), ...rest, kind: "leaf", schema, nullable, constraints: {} };
}

export function objectNode(source: string, use: Partial<Use> = {}): ObjectNode {
  return { ...noUse(source), ...use, kind: "object", props: new Map() };
}

export function arrayNode(items: Node, source: string, use: Partial<Use> = {}): ArrayNode {
  return { ...noUse(source), ...use, kind: "array", items };
}

/** A leaf whose type nothing pins down: a DynamicValue, an event's context, a check's constraints alone. */
const isAny = (node: Node): boolean => node.kind === "leaf" && Object.keys(node.schema).length === 0;

function mergeUse(a: Use, b: Use): Use {
  return {
    reads: a.reads || b.reads,
    writes: a.writes || b.writes,
    required: a.required || b.required,
    optional: a.optional && b.optional,
    sources: [...new Set([...a.sources, ...b.sources])],
  };
}

const LOWER_BOUNDS = new Set(["minimum", "exclusiveMinimum", "minLength", "minItems"]);
const UPPER_BOUNDS = new Set(["maximum", "exclusiveMaximum", "maxLength", "maxItems"]);

/** Both uses' constraints hold: a bound keeps the tighter value; any other keyword that differs keeps both (`allOf`). */
function mergeConstraints(a: JsonSchema, b: JsonSchema): JsonSchema {
  const merged: JsonSchema = { ...a };
  const extra: JsonSchema[] = [];
  for (const [keyword, value] of Object.entries(b)) {
    const earlier = merged[keyword];
    if (earlier === undefined) merged[keyword] = value;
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

/** Two leaves as one, when their types agree (or one pins nothing down); constraints from both hold. */
function mergeLeaves(a: Leaf, b: Leaf, use: Use): Leaf | undefined {
  if (!isAny(a) && !isAny(b) && !sameSchema(a, b)) return undefined;
  return {
    ...use,
    kind: "leaf",
    schema: isAny(a) ? b.schema : a.schema,
    nullable: nullableOf(a, b),
    constraints: mergeConstraints(a.constraints, b.constraints),
  };
}

function mergeObjects(at: string, a: ObjectNode, b: ObjectNode, use: Use, problems: Problem[]): ObjectNode {
  const props = new Map(a.props);
  for (const [key, node] of b.props) {
    const earlier = props.get(key);
    props.set(key, earlier === undefined ? node : merge(`${at}/${key}`, earlier, node, problems));
  }
  return { ...use, kind: "object", props };
}

/** The same node, structure kept, when it meets a use of the other kind: undefined if neither pins nothing down. */
function mergeStructure(at: string, a: Node, b: Node, use: Use, problems: Problem[]): Node | undefined {
  if (isAny(b)) return { ...a, ...use };
  if (isAny(a)) return { ...b, ...use };
  if (a.kind === "object" && b.kind === "object") return mergeObjects(at, a, b, use, problems);
  if (a.kind === "array" && b.kind === "array" && a.keyed === b.keyed) {
    return { ...a, ...use, items: merge(`${at}/*`, a.items, b.items, problems) };
  }
  // Only an array is ever keyed, so `keyed` alone says a node is a map.
  if ((a as ArrayNode).keyed && b.kind === "object") return mapWithEntries(at, a as ArrayNode, b, use, problems, true);
  if ((b as ArrayNode).keyed && a.kind === "object") return mapWithEntries(at, b as ArrayNode, a, use, problems, false);
  return undefined;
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
  if (merged !== undefined) return merged;
  problems.push({
    code: "conflictingTypes",
    path: at || "/",
    message:
      `${at || "/"} is used as ${describe(a)} (${a.sources.join(", ")}) and as ${describe(b)} ` +
      `(${b.sources.join(", ")}); keeping the first.`,
  });
  return { ...a, ...use };
}

const sameSchema = (a: Leaf, b: Leaf): boolean => JSON.stringify(a.schema) === JSON.stringify(b.schema);

function describe(node: Node): string {
  if ((node as ArrayNode).keyed) return "a map";
  if (node.kind !== "leaf") return `an ${node.kind}`;
  return JSON.stringify(node.schema);
}

/** Puts a node at a path's keys (`*` for an array's items), merging with whatever is there. */
export function insert(root: ObjectNode, keys: string[], node: Node, problems: Problem[]): ObjectNode {
  const source = node.sources.join(", ");
  const wrap = (index: number): Node => {
    if (index === keys.length) return node;
    const key = keys[index] as string;
    const inner = wrap(index + 1);
    if (key === "*") return arrayNode(inner, source);
    const object = objectNode(source);
    object.props.set(key, inner);
    return object;
  };
  return merge("", root, wrap(0), problems) as ObjectNode;
}

// Writing it out.

/** The leaf's schema, its constraints, and null where every use allows it. */
function leafSchema(node: Leaf): JsonSchema {
  const schema: JsonSchema = { ...node.schema, ...node.constraints };
  if (!node.nullable || Object.keys(schema).length === 0) return schema;
  const types = typeof schema.type === "string" ? [schema.type] : schema.type;
  // An enum or const would still turn null away, so only a bare type list takes it.
  if (Array.isArray(types) && !("enum" in schema) && !("const" in schema)) {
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

/** The populate schema: every bound path; each key required that the surface needs supplied. */
export function populateSchema(node: Node): JsonSchema {
  if (node.kind === "leaf") return leafSchema(node);
  if (node.kind === "array") return collection(node, populateSchema(node.items));
  const properties: JsonSchema = {};
  const required: string[] = [];
  for (const [key, child] of node.props) {
    properties[key] = populateSchema(child);
    if (needsData(child) && !child.optional) required.push(key);
  }
  return { type: "object", properties, ...(required.length > 0 ? { required } : {}) };
}

const writes = (node: Node): boolean =>
  node.writes ||
  (node.kind === "object" && [...node.props.values()].some(writes)) ||
  (node.kind === "array" && writes(node.items));

const mustSend = (node: Node): boolean =>
  (node.required && node.writes) ||
  (node.kind === "object" && [...node.props.values()].some(mustSend)) ||
  (node.kind === "array" && mustSend(node.items));

/** The submit schema: only the paths the user edits; a key required where a check requires it. */
export function submitSchema(node: Node): JsonSchema {
  if (node.kind === "leaf") return leafSchema(node);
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
    // Only an array has items and only an object has props; a leaf has neither.
    node = key === "*" ? (node as ArrayNode).items : (node as ObjectNode).props?.get(key);
  }
  return node;
}
