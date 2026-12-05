// Derives a surface's data-model schema from its catalog. The walk visits the component tree from `root`, finds every
// `{"@path"}` binding, and types it: from the component's `valueSchema` annotation when there is one, else from the
// A2UI common type its prop is declared with (DynamicString is a string, DynamicNumber a number, ...). Function calls
// are typed by their catalog definitions, and `@checks` add constraints (required, email, length, numeric, regex).
import { checkedCatalog, checkedComponent, checkedFunction, checkedSidecar } from "./annotations.js";
import { parseTemplate } from "./expression.js";
import { refusal } from "./regex.js";
import { baseOf, matchAll, pathKeys, pointerOf, valueAt, type Match } from "./pointer.js";
import {
  arrayNode,
  checkedFor,
  eventSchema,
  insert,
  leaf,
  lookup,
  mergeConstraints,
  objectNode,
  populateSchema,
  submitSchema,
  unresolvedPaths,
} from "./tree.js";
import type { Node, ObjectNode } from "./tree.js";
import { SurfaceSchemaError } from "./types.js";
import type {
  BindAnnotation,
  CatalogDocument,
  ComponentExtension,
  FieldRule,
  FunctionExtension,
  JsonSchema,
  Options,
  Problem,
  SurfaceComponent,
  SurfaceSchema,
  TypeRef,
} from "./types.js";
import { resolver, type Resolve } from "./valueTypes.js";

type Json = Record<string, unknown>;
type FunctionDefinition = NonNullable<CatalogDocument["functions"]>[string];

/** The literals an annotation's pointers read (a component's props, or a call's args), with the catalog's defaults. */
interface Literals {
  values: unknown;
  /** Each top-level prop's catalog `default`, for a pointer to a prop the surface leaves out. */
  defaults: Json;
}

/** A constraint that reaches nothing usable, so its keyword is left out. */
const OMIT = Symbol("omit");

const isScalar = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/** A record's own entry: names come from the surface, so `constructor` must not find Object's. */
const ownEntry = <T>(record: Readonly<Record<string, T>> | null | undefined, key: string): T | undefined =>
  typeof record === "object" && record !== null && Object.hasOwn(record, key) ? record[key] : undefined;

/** The one item of a list of exactly one; undefined for any other list. */
const single = <T>(items: readonly T[]): T | undefined => (items.length === 1 ? items[0] : undefined);

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** The valueSchema annotation a catalog, component or function holds in its metadata, if any. */
function extensionOf(holder: unknown): unknown {
  const metadata = isObject(holder) ? holder.metadata : undefined;
  const extensions = isObject(metadata) ? metadata.extensions : undefined;
  return isObject(extensions) ? ownEntry(extensions, "com_jwcarman_valueSchema") : undefined;
}
const isBinding = (value: unknown): value is { "@path": string } =>
  isObject(value) && typeof value["@path"] === "string";
const isCall = (value: unknown): value is { "@call": string; args?: Json } =>
  isObject(value) && typeof value["@call"] === "string";
/** A path or a call, which an annotation types; a literal is walked as the catalog declares it. */
const isDynamic = (value: unknown): value is { "@path": string } | { "@call": string; args?: Json } =>
  isBinding(value) || isCall(value);

/** What a prop's declared schema makes it, as far as bindings go. */
type Shape =
  // `literal`: what a bindable union allows written out, walked for any path inside it (an Icon's `{svgPath}`).
  | { kind: "dynamic"; schema: JsonSchema; literal?: JsonSchema }
  | { kind: "child" }
  | { kind: "childList" }
  | { kind: "action" }
  | { kind: "checks" }
  | { kind: "literal"; schema: JsonSchema };

/** The A2UI common types a bindable prop is declared with, and what a path bound to each holds. */
const DYNAMIC: Record<string, JsonSchema> = {
  DynamicString: { type: "string" },
  DynamicNumber: { type: "number" },
  DynamicBoolean: { type: "boolean" },
  DynamicStringList: { type: "array", items: { type: "string" } },
  DynamicValue: {},
  DataBinding: {},
};

/** A value matching any of these schemas: one type list where each is only a type, `{}` if any allows anything. */
function either(schemas: JsonSchema[]): JsonSchema {
  const distinct = [...new Map(schemas.map((schema) => [JSON.stringify(schema), schema])).values()];
  const only = single(distinct);
  if (only !== undefined) return only;
  if (distinct.some((schema) => Object.keys(schema).length === 0)) return {};
  const types = distinct.map((schema) => (Object.keys(schema).length === 1 ? schema.type : undefined));
  if (types.every((type) => typeof type === "string")) return { type: types };
  return { anyOf: distinct };
}

const refName = (schema: JsonSchema): string | undefined =>
  typeof schema.$ref === "string" ? schema.$ref.split("/").pop() : undefined;

/** A literal type's structure without its prose: what a bound path holds, not how a catalog describes it. */
function typeOnly(schema: JsonSchema): JsonSchema {
  const out: JsonSchema = {};
  for (const keyword of ["type", "enum", "const", "required", "additionalProperties"]) {
    if (schema[keyword] !== undefined) out[keyword] = schema[keyword];
  }
  if (isObject(schema.items)) out.items = typeOnly(schema.items);
  if (isObject(schema.properties)) {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([name, property]) => [name, typeOnly(property as JsonSchema)]),
    );
  }
  return out;
}

/** One value of an event's context, as the walk found it; bindings are typed once every use is known. */
/**
 * One value of an event's context, as the renderer resolves it: a path it reads (left out when the data has none), a
 * call's return (left out when it returns nothing), a literal sent as it is, or a literal object or array with paths or
 * calls inside, each resolved in its place.
 */
type ContextValue =
  | { keys: string[] }
  | { schema: JsonSchema; sent: boolean }
  | { object: Record<string, ContextValue> }
  | { array: ContextValue[] };

interface SentEvent {
  name: string;
  /** The component that sends it, to name in a problem. */
  component: string;
  context: Record<string, ContextValue>;
}

/** A JSON value's type, as JSON Schema names it. */
function jsonType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** The types a context value's schema allows, for comparing contexts: integer is a number, none at all is any. */
function typesOf(schema: JsonSchema): Set<string> {
  if ("const" in schema) return new Set([jsonType(schema.const)]);
  // A JSON Schema's type is a name, or a list of them.
  const types = [schema.type ?? []].flat() as string[];
  return new Set(types.map((type) => (type === "integer" ? "number" : type)));
}

/** A context's keys and the types each may hold. */
type Shaped = Map<string, Set<string>>;

/** Two values a handler can take as one: either is untyped, or they share a type (a nullable string and a string). */
const overlap = (left: Set<string>, right: Set<string>): boolean =>
  left.size === 0 || right.size === 0 || [...left].some((type) => right.has(type));

/** Two contexts a handler can take as one: the same keys, each holding a type both allow. */
function sameShape(left: Shaped, right: Shaped): boolean {
  if (left.size !== right.size) return false;
  for (const [key, types] of left) {
    const other = right.get(key);
    if (other === undefined || !overlap(types, other)) return false;
  }
  return true;
}

const typeText = (types: Set<string>): string => (types.size === 0 ? "any" : [...types].join(" | "));

const shapeText = (shape: Shaped): string => {
  if (shape.size === 0) return "{}";
  const fields = [...shape].map(([key, types]) => `${key}: ${typeText(types)}`);
  return `{ ${fields.join(", ")} }`;
};

/** The longest value the renderer matches a pattern against, in code points (web_core's limit). */
const MAX_MATCHED = 4096;

/** The renderer's own email test (web_core's validateEmail), not JSON Schema's `email` format. */
const EMAIL = String.raw`^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$`;

/** What a check says of its value: `exact` unless an argument is bound, and so not known until the user acts. */
interface Tested {
  schema: JsonSchema;
  exact: boolean;
}

const isFiniteNumber = (value: unknown): value is number => Number.isFinite(value);

/** A check's two bounds, each the keyword named: one at least is needed; a bound one says nothing yet. */
function bounds(args: Json, min: string, max: string, whole: boolean): Tested | string {
  if (args.min === undefined && args.max === undefined) return "neither a min nor a max";
  const usable = (bound: unknown) =>
    bound === undefined ||
    isDynamic(bound) ||
    (isFiniteNumber(bound) && (!whole || (Number.isInteger(bound) && bound >= 0)));
  if (!usable(args.min) || !usable(args.max)) {
    return whole ? "min and max that aren't whole numbers of 0 or more" : "min and max that aren't numbers";
  }
  const schema: JsonSchema = {};
  if (typeof args.min === "number") schema[min] = args.min;
  if (typeof args.max === "number") schema[max] = args.max;
  return { schema, exact: !isDynamic(args.min) && !isDynamic(args.max) };
}

/** A regex check's pattern, as the renderer reads it; a message saying why the renderer refuses it. */
function regex(args: Json): Tested | string {
  if (isDynamic(args.pattern)) return { schema: {}, exact: false };
  if (args.pattern === undefined) return "no pattern";
  if (typeof args.pattern !== "string") return "a pattern that isn't a string";
  return refusal(args.pattern) ?? { schema: { pattern: args.pattern, maxLength: MAX_MATCHED }, exact: true };
}

/**
 * The standard checks, as web_core runs them: the type a value needs for the check to run at all (one that is missing
 * or another type fails it, whatever the logic around it), and what it then tests. A message says what's wrong with
 * the arguments, when the renderer would refuse them.
 */
const CHECKS: Record<string, { type?: string; test: (args: Json) => Tested | string }> = {
  required: { test: () => ({ schema: { not: { enum: [null, "", []] } }, exact: true }) },
  email: { type: "string", test: () => ({ schema: { pattern: EMAIL }, exact: true }) },
  regex: { type: "string", test: regex },
  // The renderer counts UTF-16 units, where JSON Schema counts code points: they differ only past U+FFFF.
  length: { type: "string", test: (args) => bounds(args, "minLength", "maxLength", true) },
  numeric: { type: "number", test: (args) => bounds(args, "minimum", "maximum", false) },
};

/** A schema nothing passes. */
const NOTHING: JsonSchema = { not: {} };
const isAnything = (schema: JsonSchema): boolean => Object.keys(schema).length === 0;
// A `not: {}` never stands beside another keyword: allOf turns any part that holds it into NOTHING itself.
const isNothing = (schema: JsonSchema): boolean => isObject(schema.not) && isAnything(schema.not);

function allOf(parts: JsonSchema[]): JsonSchema {
  if (parts.some(isNothing)) return NOTHING;
  // Each part holds: a bound the tighter of two, any other keyword both (allOf).
  return parts.reduce<JsonSchema>((merged, part) => mergeConstraints(merged, part), {});
}

function anyOf(parts: JsonSchema[]): JsonSchema {
  if (parts.some(isAnything)) return {};
  const kept = parts.filter((part) => !isNothing(part));
  return kept.length === 0 ? NOTHING : (single(kept) ?? { anyOf: kept });
}

/** Not this schema: `{}` and NOTHING swap, as any other lone `not` unwraps. */
function negate(schema: JsonSchema): JsonSchema {
  if (Object.keys(schema).length === 1 && isObject(schema.not)) return schema.not;
  return { not: schema };
}

/**
 * Whether the renderer resolves the paths, calls and `@` keys inside a literal in an event's context, rather than
 * sending it as it is. Too deep to read safely past the walk's limit.
 */
function resolvable(value: unknown): boolean | "tooDeep" {
  let found = false;
  const stack: [unknown, number][] = [[value, 0]];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const [item, depth] = next;
    if (typeof item !== "object" || item === null) continue;
    if (depth > MAX_DEPTH) return "tooDeep";
    if (!Array.isArray(item) && Object.keys(item).some((key) => key.startsWith("@"))) found = true;
    for (const inner of Object.values(item)) stack.push([inner, depth + 1]);
  }
  return found;
}

/** A bound check condition: a boolean, or a validation result (`{ "valid": false, "message": "Taken" }`). */
const CONDITION: JsonSchema = {
  anyOf: [
    { type: "boolean" },
    { type: "object", properties: { valid: { type: "boolean" }, message: { type: "string" } }, required: ["valid"] },
  ],
};

/** What a function's declared `returnType` gives a context value. */
const RETURNS: Record<string, JsonSchema> = {
  string: { type: "string" },
  number: { type: "number" },
  boolean: { type: "boolean" },
  array: { type: "array" },
  object: { type: "object" },
};

const common = (name: string): JsonSchema => ({ $ref: `common_types.json#/$defs/${name}` });

/** ComponentCommon's props: every component takes them, whatever its own schema says. */
const COMMON_PROPS: Record<string, JsonSchema> = {
  // Stryker disable StringLiteral,ObjectLiteral: a literal prop's schema only has to hold a shaping keyword.
  "@catalogId": { type: "string" },
  "@metadata": { type: "object" },
  "@accessibility": {
    type: "object",
    // Stryker restore StringLiteral,ObjectLiteral
    properties: {
      label: common("DynamicString"),
      description: common("DynamicString"),
      // Stryker disable next-line StringLiteral: as above.
      live: { type: "string" },
      hidden: common("DynamicBoolean"),
    },
  },
};

/** Keys the renderer refuses in a path (web_core's): as an object's key, each reaches into its prototype. */
const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

/** How deep the walk goes: components, values and calls nested in each other, and the keys of a path. */
const MAX_DEPTH = 100;
/** The most different contexts one event's problem lists. */
const MAX_SHAPES = 5;
/** The most component visits one walk makes. Internal (the package doesn't export it), so a test can lower it. */
export const LIMITS = { visits: 100_000 };

/** A component as the surface must give it; anything else in the list is a problem. */
const isComponent = (value: unknown): value is SurfaceComponent =>
  isObject(value) && typeof value.id === "string" && typeof value.component === "string";

/** A schema that says nothing about its value (a check's `value` argument) takes a binding of anything. */
const SHAPING = ["type", "enum", "const", "$ref", "properties", "items", "oneOf", "anyOf", "allOf"];

/** What picks a type: a fixed one, a `when` list, or a `select`/`cases` pair, with a `default`. */
type TypeRule = Pick<BindAnnotation, "type" | "select" | "cases" | "when" | "default">;

interface Scope {
  /** Relative paths are read against this (a template's items: `/items/*`). */
  base: string;
  component: SurfaceComponent;
  /** The bound values the component's annotations type. */
  claimed: ReadonlySet<unknown>;
}

/**
 * The values a bind key reaches: a key starting with `/` is a pointer into the component's literal props, `*`
 * taking each item; any other key names a prop.
 */
function boundBy(component: SurfaceComponent, key: string): Match[] {
  // Stryker disable next-line ArrayDeclaration: a bind's own pointers have no `*` to take an index.
  return key.startsWith("/") ? matchAll(component, key) : [{ value: ownEntry(component, key), stars: [] }];
}

/** A pointer with each `*` the index it took. */
function concrete(pointer: string, stars: number[]): string {
  let star = 0;
  return pointer
    .split("/")
    .map((segment) => (segment === "*" ? String(stars[star++]) : segment))
    .join("/");
}

/** `{"@props": pointer}`: every literal a pointer with `*` reaches, without duplicates. */
function propsConstraint(pointer: string, literals: Literals): unknown {
  const reached = matchAll(literals.values, pointer).map((match) => match.value);
  if (reached.length === 0 || !reached.every(isScalar)) return OMIT;
  return [...new Set(reached)];
}

/** The shape one of A2UI's common types gives by its name: a Dynamic* type, a child, a child list or an action. */
function namedShape(name: string | undefined): Shape | undefined {
  const dynamic = ownEntry(DYNAMIC, String(name));
  if (dynamic !== undefined) return { kind: "dynamic", schema: dynamic };
  if (name === "ChildList") return { kind: "childList" };
  if (name === "Child" || name === "ComponentId") return { kind: "child" };
  if (name === "Action") return { kind: "action" };
  return undefined;
}

class Walk {
  readonly problems: Problem[] = [];
  readonly sent: SentEvent[] = [];
  // Stryker disable next-line StringLiteral: the root's source never reaches a message (nothing conflicts with it).
  root: ObjectNode = objectNode("");
  readonly resolve: Resolve;
  readonly #catalog: CatalogDocument;
  readonly #sidecar: Options["sidecar"];
  /** Each component's and function's own annotation, as far as the extension's schema reads it. */
  readonly #annotations = new Map<string, ComponentExtension & FunctionExtension>();
  /** The referenced schemas being read, so a reference that leads back to itself ends. */
  readonly #following = new Set<JsonSchema>();
  readonly #byId = new Map<string, SurfaceComponent>();
  /** The ids visited at each base: a template's component is visited once per template it repeats in. */
  readonly #visited = new Map<string, Set<string>>();
  /** Every id visited anywhere: one visited inside a template isn't visited again at the top. */
  readonly #seen = new Set<string>();
  /** The components the templates being walked repeat. */
  readonly #repeating = new Set<string>();
  /** The ids reported as defined more than once. */
  readonly #duplicated = new Set<string>();
  #depth = 0;
  /** Whether the walk has reported going too deep: it says so once. */
  #tooDeep = false;
  /** How many more components the walk visits: templates that branch into the same components multiply the work. */
  #budget = LIMITS.visits;
  /** Whether the walk has reported running out of visits. */
  #stopped = false;

  constructor(catalog: CatalogDocument, components: unknown[], options: Options) {
    this.#catalog = catalog;
    const sidecar = options.sidecar === undefined ? undefined : checkedSidecar(options.sidecar, this.misread);
    this.#sidecar = sidecar?.catalogId === catalog.catalogId ? sidecar : undefined;
    if (sidecar !== undefined && this.#sidecar === undefined) {
      this.problems.push({
        code: "sidecarMismatch",
        message: `The sidecar is for ${sidecar.catalogId}, not ${catalog.catalogId}; it was not used.`,
      });
    }
    if (!Array.isArray(components)) {
      this.problems.push({ code: "invalidComponent", message: "The components aren't a list." });
    }
    (Array.isArray(components) ? components : []).forEach((component, index) => {
      if (!isComponent(component)) {
        this.problems.push({
          code: "invalidComponent",
          message: `components[${index}] isn't a component: it needs a string "id" and a string "component".`,
        });
      } else if (this.#byId.has(component.id)) {
        // Reported once per id, however many more times it's defined.
        if (!this.#duplicated.has(component.id)) {
          this.#duplicated.add(component.id);
          this.problems.push({
            code: "duplicateId",
            component: component.id,
            message: `"${component.id}" is defined more than once; the last definition is used.`,
          });
        }
        this.#byId.set(component.id, component);
      } else {
        this.#byId.set(component.id, component);
      }
    });
    // Read once, here: only components and functions are read again.
    const annotation = extensionOf(catalog);
    const types = {
      ...this.#sidecar?.types,
      ...(annotation === undefined ? {} : checkedCatalog(annotation, this.misread)).types,
    };
    this.resolve = resolver(types, (name) =>
      this.problems.push({ code: "unknownValueType", message: `No value type is named "${name}".` }),
    );
  }

  /**
   * Walks from `root`, then whatever it doesn't reach: first the components no template repeats, so a template's
   * component is reached inside its template; then any left, whose template was never walked.
   */
  run(): void {
    const root = this.#byId.get("root");
    if (root !== undefined) this.visit(root, "");
    // Every template's componentId, and whatever else a prop's componentId holds: only an id can match one.
    const repeated = new Set<unknown>();
    for (const component of this.#byId.values()) {
      for (const value of Object.values(component)) if (isObject(value)) repeated.add(value.componentId);
    }
    for (const component of this.#byId.values()) if (!repeated.has(component.id)) this.visit(component, "");
    for (const component of this.#byId.values()) this.visit(component, "");
  }

  /** Runs `walk` one level deeper; past the limit, nothing is walked and the first component there is reported. */
  nested(scope: { component: SurfaceComponent }, walk: () => void): void {
    if (this.#depth >= MAX_DEPTH) {
      if (!this.#tooDeep) {
        this.#tooDeep = true;
        this.problems.push({
          code: "tooDeep",
          component: scope.component.id,
          message: `${scope.component.id} is nested more than ${MAX_DEPTH} levels deep; the walk goes no deeper there.`,
        });
      }
      return;
    }
    this.#depth += 1;
    walk();
    this.#depth -= 1;
  }

  visit(component: SurfaceComponent, base: string): void {
    // A template's component is visited once per template it repeats in; elsewhere once.
    const visited = this.#visited.get(base) ?? new Set<string>();
    if (visited.has(component.id) || (base === "" && this.#seen.has(component.id))) return;
    visited.add(component.id);
    this.#visited.set(base, visited);
    this.#seen.add(component.id);
    if (this.#budget === 0) {
      // Reported once, at the first visit refused.
      if (!this.#stopped) {
        this.#stopped = true;
        this.problems.push({
          code: "tooDeep",
          message: `The surface's templates repeat its components more than ${LIMITS.visits} times in all; the walk stops there.`,
        });
      }
      return;
    }
    this.#budget -= 1;
    this.nested({ component }, () => {
      this.walkComponent(component, base);
    });
  }

  walkComponent(component: SurfaceComponent, base: string): void {
    const schema = ownEntry(this.#catalog.components, component.component);
    // A definition that isn't a schema defines nothing.
    if (!isObject(schema)) {
      this.problems.push({
        code: "unknownComponent",
        component: component.id,
        message: `${component.id} is a "${component.component}", which the catalog doesn't define.`,
      });
      return;
    }
    const claimed = new Set<unknown>();
    const scope: Scope = { base, component, claimed };
    const props = this.propsOf(schema);
    const { binds, templates } = this.componentOf(component.component, schema);
    const checkable = "@checks" in props;
    const literals = { values: component, defaults: this.defaultsOf(schema) };
    for (const [key, annotation] of Object.entries(binds)) {
      for (const match of boundBy(component, key)) {
        // A value written out is walked as the catalog declares it.
        if (!isDynamic(match.value)) continue;
        claimed.add(match.value);
        const source = key.startsWith("/") ? `${component.id}${concrete(key, match.stars)}` : `${component.id}.${key}`;
        this.annotated(scope, source, match.value, annotation, literals, checkable && key === "value", match.stars);
      }
    }
    this.walkProps(scope, props, checkable);
    this.checkTemplates(scope, templates, binds);
  }

  /** A component's props that no annotation types, each as the catalog declares it. */
  walkProps(scope: Scope, props: Record<string, Shape>, checkable: boolean): void {
    const component = scope.component;
    for (const [name, value] of Object.entries(component)) {
      // A prop an annotation types is walked as the annotation says.
      if (name === "id" || name === "component" || scope.claimed.has(value)) continue;
      const shape = ownEntry(props, name);
      if (shape === undefined) {
        this.problems.push({
          code: "undeclaredProp",
          component: component.id,
          message: `${component.id} has a "${name}", which a ${component.component} doesn't declare.`,
        });
        continue;
      }
      // Without an annotation, an input's `value` is the one prop the user edits.
      this.walkValue(scope, value, shape, checkable && name === "value");
    }
  }

  // Annotations.

  /** Reports an annotation's piece the extension's schema refuses, which is left out. */
  readonly misread = (place: string, why: string): void => {
    this.problems.push({
      code: "invalidAnnotation",
      message: `${place.charAt(0).toUpperCase()}${place.slice(1)} isn't used: ${why}.`,
    });
  };

  /** The annotation a catalog, component or function holds, checked once (and reported once) under `key`. */
  own<T extends object>(key: string, holder: unknown, check: (value: unknown) => T): T {
    const known = this.#annotations.get(key);
    if (known !== undefined) return known as T;
    const value = extensionOf(holder);
    const checked = value === undefined ? ({} as T) : check(value);
    this.#annotations.set(key, checked);
    return checked;
  }

  /** A component's annotated binds and templates: its own annotation's, over the sidecar's, prop by prop. */
  componentOf(name: string, schema: CatalogDocument["components"][string]): Required<ComponentExtension> {
    const own = this.own(`component ${name}`, schema, (value) => checkedComponent(value, name, this.misread));
    const side: ComponentExtension | undefined = ownEntry(this.#sidecar?.components, name);
    return { binds: { ...side?.binds, ...own.binds }, templates: { ...side?.templates, ...own.templates } };
  }

  /** A function's annotated args: its own annotation's, over the sidecar's, arg by arg. */
  argsOf(name: string, definition: FunctionDefinition | undefined): Record<string, BindAnnotation> {
    const own = this.own(`function ${name}`, definition, (value) => checkedFunction(value, name, this.misread));
    const side: FunctionExtension | undefined = ownEntry(this.#sidecar?.functions, name);
    return { ...side?.args, ...own.args };
  }

  /** A template declared to repeat over a bound prop's records must repeat over where they are. */
  checkTemplates(scope: Scope, templates: Record<string, string>, binds: Record<string, BindAnnotation>): void {
    const component = scope.component;
    for (const [prop, over] of Object.entries(templates)) {
      const template = ownEntry(component, prop);
      const bound = ownEntry(component, over);
      if (!isObject(template) || typeof template.path !== "string" || !isBinding(bound)) continue;
      const annotation = ownEntry(binds, over);
      const records = annotation?.fields === undefined ? [] : this.recordsAt(annotation.container ?? "one");
      const rows = this.keys(scope, bound["@path"], true);
      const repeats = this.keys(scope, template.path, true);
      if (records === undefined || rows === undefined || repeats === undefined) continue;
      const expected = pointerOf([...rows, ...records]);
      if (expected === pointerOf(repeats)) continue;
      this.problems.push({
        code: "templatePathMismatch",
        component: component.id,
        path: template.path,
        message:
          `${component.id} repeats ${prop} over "${template.path}", but its ${over} are at "${expected}"; ` +
          `write "path": "${expected}".`,
      });
    }
  }

  /** Where in a container the records' array is: none when it holds no array of them. */
  recordsAt(container: TypeRef): string[] | undefined {
    if (container === "array") return [];
    if (container === "one") return undefined;
    return recordArray(this.resolve(container));
  }

  /**
   * The literal a pointer reaches, for the item `stars` picks; a top-level prop the surface leaves out reaches its
   * catalog `default`.
   */
  reach(literals: Literals, pointer: string, stars: number[]): unknown {
    const value = valueAt(literals.values, pointer, stars);
    if (value !== undefined) return value;
    const keys = pointer.split("/").filter(Boolean);
    const key = single(keys);
    return key === undefined ? undefined : ownEntry(literals.defaults, key);
  }

  /** Each top-level prop's catalog `default`, gathered as `propsOf` gathers the props. */
  defaultsOf(schema: JsonSchema): Json {
    const defaults: Json = {};
    const gather = (part: JsonSchema): void => {
      // A part that isn't a schema declares nothing.
      if (!isObject(part)) return;
      const local = this.local(part);
      if (local !== undefined)
        return this.following(local, undefined, () => {
          gather(local);
        });
      if (isObject(part.properties)) {
        // A prop with no default reaches nothing, as one that isn't there does.
        for (const [name, prop] of Object.entries(part.properties))
          defaults[name] = isObject(prop) ? prop.default : undefined;
      }
      if (Array.isArray(part.allOf)) for (const inner of part.allOf) gather(inner as JsonSchema);
    };
    gather(schema);
    return defaults;
  }

  /** The type a `when` list, a `select`/`cases` pair or a fixed `type` gives, for the item `stars` picks. */
  typeOf(rule: TypeRule, literals: Literals, stars: number[]): JsonSchema {
    if (rule.type !== undefined) return this.resolve(rule.type);
    if (rule.when !== undefined) {
      const hit = rule.when.find((when) =>
        Object.entries(when.match).every(([pointer, literal]) => this.reach(literals, pointer, stars) === literal),
      );
      if (hit !== undefined) return this.resolve(hit.type);
      return rule.default === undefined ? {} : this.resolve(rule.default);
    }
    // The first pointer that reaches a value picks: a record's own format, else its component's.
    // Stryker disable next-line ArrayDeclaration: a pointer that reaches nothing picks nothing either.
    const picked = [rule.select ?? []]
      .flat()
      .map((pointer) => this.reach(literals, pointer, stars))
      .find((value) => value !== undefined);
    const chosen =
      typeof picked === "string" || typeof picked === "number" || typeof picked === "boolean"
        ? ownEntry(rule.cases, String(picked))
        : undefined;
    if (chosen !== undefined) return this.resolve(chosen);
    return rule.default === undefined ? {} : this.resolve(rule.default);
  }

  /**
   * A bound value an annotation types: a component's prop, or a call's arg. Its pointers read `literals`: the
   * component's props, or the call's args.
   */
  annotated(
    scope: Scope,
    source: string,
    value: { "@path": string } | { "@call": string; args?: Json },
    annotation: BindAnnotation,
    literals: Literals,
    edits = false,
    // Stryker disable next-line ArrayDeclaration: a bind's own pointers have no `*` to take an index.
    stars: number[] = [],
  ): void {
    if (isCall(value)) {
      this.walkCall(scope, value);
      return;
    }
    const rules: TypeRule[] = annotation.fields === undefined ? [annotation] : [annotation, ...annotation.fields];
    for (const rule of rules) {
      if (rule.when !== undefined && rule.select !== undefined) {
        this.problems.push({
          code: "invalidAnnotation",
          component: scope.component.id,
          message: `${source} is annotated with both "when" and "select"; use one.`,
        });
      }
    }
    // Without a mode, the walk's own reading stands: an input's value is edited, anything else read.
    // A path the user edits is never needed to populate, so `write` and `readWrite` derive the same schemas.
    const use = { source, reads: true, writes: annotation.mode === undefined ? edits : annotation.mode !== "read" };
    let node: Node;
    if (annotation.fields !== undefined) {
      const record = this.record(scope, literals, annotation.fields, use);
      node = this.contain(annotation.container ?? "one", record, source);
      node.reads = true;
      node.writes = use.writes;
    } else {
      node = leaf(this.typeOf(annotation, literals, stars), use, annotation.nullable ?? false);
      node.constraints = this.constraints(annotation.constraints ?? {}, literals);
    }
    this.add(scope, value["@path"], node);
  }

  /** The record a generic component's literal props name the fields of; its fields are used as the path is. */
  record(
    scope: Scope,
    literals: Literals,
    fields: FieldRule[],
    use: { source: string; reads: boolean; writes: boolean },
  ): ObjectNode {
    const source = use.source;
    let record = objectNode(source);
    for (const rule of fields) {
      for (const match of matchAll(literals.values, rule.name)) {
        if (typeof match.value !== "string") continue;
        if (FORBIDDEN.has(match.value)) {
          this.problems.push({
            code: "forbiddenKey",
            component: scope.component.id,
            message: `${source} names a field "${match.value}", which can't be used as a key.`,
          });
          continue;
        }
        const field = leaf(
          this.typeOf(rule, literals, match.stars),
          { ...use, optional: rule.optional === true, required: rule.optional !== true },
          rule.nullable ?? false,
        );
        record = insert(record, [match.value], field, this.problems);
      }
    }
    return record;
  }

  /** The record held as the container says: itself, an array of it, or a value type with `{"$record": true}`. */
  contain(container: TypeRef, record: ObjectNode, source: string): Node {
    if (container === "one") return record;
    if (container === "array") return arrayNode(record, source);
    return this.fromSchema(this.resolve(container), record, source);
  }

  fromSchema(schema: JsonSchema, record: ObjectNode, source: string): Node {
    if (schema.$record === true) return record;
    if (schema.type === "array" && isObject(schema.items)) {
      return arrayNode(this.fromSchema(schema.items, record, source), source);
    }
    if (schema.type === "object" && isObject(schema.additionalProperties)) {
      return { ...arrayNode(this.fromSchema(schema.additionalProperties, record, source), source), keyed: true };
    }
    if (schema.type === "object" && isObject(schema.properties)) {
      const object = objectNode(source);
      // Stryker disable next-line ArrayDeclaration: any non-key in the empty set is as good as none.
      const required = new Set(Array.isArray(schema.required) ? schema.required : []);
      for (const [key, property] of Object.entries(schema.properties)) {
        const child = this.fromSchema(property as JsonSchema, record, source);
        // The container's own fields (a page's pagination) come with the records, so they're read too.
        child.reads = true;
        child.optional = !required.has(key);
        object.props.set(key, child);
      }
      return object;
    }
    return leaf(schema, { source });
  }

  /** An annotation's constraints, each `@prop` and `@props` read; a keyword that reaches nothing usable is left out. */
  constraints(spec: Record<string, unknown>, literals: Literals): JsonSchema {
    const out: JsonSchema = {};
    for (const [keyword, value] of Object.entries(spec)) {
      const resolved = this.constraint(value, literals);
      if (resolved !== OMIT) out[keyword] = resolved;
    }
    return out;
  }

  /** One constraint value, with the literals it takes read in: `OMIT` when any of them reaches nothing usable. */
  constraint(value: unknown, literals: Literals): unknown {
    if (Array.isArray(value)) {
      const items = value.map((item) => this.constraint(item, literals));
      return items.includes(OMIT) ? OMIT : items;
    }
    if (!isObject(value)) return value;
    if (typeof value["@prop"] === "string") return this.propConstraint(value["@prop"], value.cases, literals);
    if (typeof value["@props"] === "string") return propsConstraint(value["@props"], literals);
    const out: Json = {};
    for (const [key, inner] of Object.entries(value)) {
      const resolved = this.constraint(inner, literals);
      if (resolved === OMIT) return OMIT;
      out[key] = resolved;
    }
    return out;
  }

  /** `{"@prop": pointer}`: the literal it reaches, through its `cases` when it has them. */
  propConstraint(pointer: string, cases: unknown, literals: Literals): unknown {
    // Stryker disable next-line ArrayDeclaration: a constraint's pointer has no `*` to take an index.
    const literal = this.reach(literals, pointer, []);
    if (literal === undefined || isDynamic(literal)) return OMIT;
    if (!isObject(cases)) return literal;
    // A case is named by a scalar or null: an object or a list names none.
    if (literal !== null && !isScalar(literal)) return OMIT;
    return ownEntry(cases, String(literal)) ?? OMIT;
  }

  // Inference from the catalog's JSON Schema.

  /** A component's props by name, gathered from its schema and its `allOf` parts. */
  propsOf(schema: JsonSchema): Record<string, Shape> {
    const props: Record<string, Shape> = Object.fromEntries(
      Object.entries(COMMON_PROPS).map(([name, prop]) => [name, this.shape(prop)]),
    );
    const gather = (part: JsonSchema): void => {
      // A part that isn't a schema declares nothing.
      if (!isObject(part)) return;
      if (refName(part) === "Checkable") {
        props["@checks"] = { kind: "checks" };
        return;
      }
      const local = this.local(part);
      if (local !== undefined)
        return this.following(local, undefined, () => {
          gather(local);
        });
      if (isObject(part.properties)) {
        for (const [name, prop] of Object.entries(part.properties)) {
          // A prop whose schema is `false` can't be given, so it isn't declared.
          if (prop === false) continue;
          props[name] = name === "@checks" ? { kind: "checks" } : this.shape(prop as JsonSchema);
        }
      }
      if (Array.isArray(part.allOf)) for (const inner of part.allOf) gather(inner as JsonSchema);
    };
    gather(schema);
    return props;
  }

  /** Reads a referenced schema; one that leads back to itself reads as `cycle`, allowing anything. */
  following<T>(target: JsonSchema, cycle: T, read: () => T): T {
    if (this.#following.has(target)) return cycle;
    this.#following.add(target);
    try {
      return read();
    } finally {
      this.#following.delete(target);
    }
  }

  /** A `#/...` reference within the catalog document, resolved. */
  local(schema: JsonSchema): JsonSchema | undefined {
    const ref = schema.$ref;
    // Stryker disable next-line StringLiteral: another document's reference finds nothing in this one either way.
    if (typeof ref !== "string" || !ref.startsWith("#/")) return undefined;
    let value: unknown = this.#catalog;
    for (const key of ref.slice(2).split("/")) value = isObject(value) ? ownEntry(value, key) : undefined;
    return isObject(value) ? value : undefined;
  }

  shape(schema: JsonSchema): Shape {
    // A boolean schema: `true` allows anything, as `{}` does (`false` props are left out of the props).
    if (!isObject(schema)) return { kind: "dynamic", schema: {} };
    const named = namedShape(refName(schema));
    if (named !== undefined) return named;
    const local = this.local(schema);
    if (local !== undefined) return this.following(local, { kind: "dynamic", schema: {} }, () => this.shape(local));
    const composed = this.composedShape(schema);
    if (composed !== undefined) return composed;
    if (!SHAPING.some((keyword) => keyword in schema)) return { kind: "dynamic", schema: {} };
    return { kind: "literal", schema };
  }

  /** The shape a union or an `allOf` gives, when one does. */
  composedShape(schema: JsonSchema): Shape | undefined {
    // A union reads the same under either keyword: a serialized catalog writes anyOf, the basic catalog's Icon oneOf.
    for (const branches of [schema.anyOf, schema.oneOf]) {
      const union = Array.isArray(branches) ? this.union(branches.filter(isObject)) : undefined;
      if (union !== undefined) return union;
    }
    if (Array.isArray(schema.allOf)) {
      for (const part of schema.allOf) {
        const inner = this.shape(part as JsonSchema);
        if (inner.kind !== "literal") return inner;
      }
    }
    return undefined;
  }

  /**
   * A catalog serialized from code (web_core's `Catalog.toJson`, as a2ui-chakra's is) writes a bindable prop as
   * `anyOf: [<its literal type>, DataBinding, FunctionCall]` (`oneOf` reads the same) instead of a Dynamic*
   * reference, and an action inline as `anyOf: [{ event }, { functionCall }]`. Read the first as the Dynamic* type
   * it stands for, keeping its literal branches for a value written out; read the second as Action.
   */
  union(branches: JsonSchema[]): Shape | undefined {
    if (branches.some((branch) => isObject(branch.properties) && isObject(branch.properties.event)))
      return { kind: "action" };
    // Either of several Dynamic* types (a Stat's value: a string or a number) binds a path holding either.
    const shapes = branches.map((branch) => this.shape(branch));
    if (shapes.every((shape) => shape.kind === "dynamic")) {
      return { kind: "dynamic", schema: either(shapes.map((shape) => (shape as { schema: JsonSchema }).schema)) };
    }
    const bindable = branches.some((branch) => refName(branch) === "DataBinding");
    if (!bindable) return undefined;
    const literals = branches.filter((branch) => branch.$ref === undefined);
    const only = single(literals);
    return {
      kind: "dynamic",
      schema: only === undefined ? {} : typeOnly(only),
      literal: { anyOf: literals },
    };
  }

  /** A prop's value; `writes` when the user edits what it binds. */
  walkValue(scope: Scope, value: unknown, shape: Shape, writes: boolean): void {
    switch (shape.kind) {
      case "dynamic":
        this.dynamic(scope, value, shape.schema, writes);
        if (shape.literal !== undefined && !isDynamic(value)) this.literal(scope, value, shape.literal, writes);
        return;
      case "child":
        if (typeof value === "string") this.child(value, scope.base, scope.component.id);
        return;
      case "childList":
        this.childList(scope, value);
        return;
      case "action":
        this.action(scope, value);
        return;
      case "checks":
        if (Array.isArray(value)) for (const rule of value) this.check(scope, rule);
        return;
      case "literal":
        this.literal(scope, value, shape.schema, writes);
    }
  }

  /** A bindable prop's value: a binding holds the prop's type; a function call types its own arguments. */
  dynamic(scope: Scope, value: unknown, schema: JsonSchema, writes: boolean): void {
    // A value inside a literal that a pointer bind key annotates (a DataList fact's) is typed as it says.
    if (scope.claimed.has(value)) return;
    if (isBinding(value)) {
      this.add(scope, value["@path"], leaf(schema, { source: scope.component.id, reads: true, writes }));
    } else if (isCall(value)) {
      this.walkCall(scope, value);
    }
  }

  /** Children listed by id, or a template repeated for each item of a list. */
  childList(scope: Scope, value: unknown): void {
    if (Array.isArray(value)) {
      for (const id of value) if (typeof id === "string") this.child(id, scope.base, scope.component.id);
    } else if (isObject(value) && typeof value.path === "string" && typeof value.componentId === "string") {
      this.template(scope, value.path, value.componentId);
    }
  }

  child(id: string, base: string, parent: string): void {
    const child = this.#byId.get(id);
    if (child === undefined) {
      this.problems.push({
        code: "missingChild",
        component: parent,
        message: `${parent} lists the child "${id}", which the surface doesn't define.`,
      });
      return;
    }
    this.visit(child, base);
  }

  /** A template repeats a component for each item of a list; its relative paths read that item. */
  template(scope: Scope, path: string, componentId: string): void {
    const keys = this.keys(scope, path);
    if (keys === undefined) return;
    const base = baseOf(keys);
    this.root = insert(
      this.root,
      keys,
      arrayNode({ ...objectNode(scope.component.id), guessed: true }, scope.component.id, { reads: true }),
      this.problems,
    );
    if (this.#repeating.has(componentId)) {
      this.problems.push({
        code: "recursiveTemplate",
        component: scope.component.id,
        message:
          `${scope.component.id} repeats "${componentId}" inside itself, which never ends; ` +
          "a recursive template can't be typed.",
      });
      return;
    }
    this.#repeating.add(componentId);
    this.child(componentId, base, scope.component.id);
    this.#repeating.delete(componentId);
  }

  /** An event's context reads paths; it needs them present, whatever type another use gives them. */
  action(scope: Scope, value: unknown): void {
    const action = value as Json | null | undefined;
    const event = action?.event;
    if (isObject(event) && typeof event.name === "string") {
      this.event(scope, event.name, event.context);
      this.userMessage(scope, event.userMessage);
    }
    if (isCall(action?.functionCall)) this.walkCall(scope, action.functionCall);
  }

  /** One event an action sends, with its context, unless its name or a context key can't be used as a key. */
  event(scope: Scope, name: string, given: unknown): void {
    const id = scope.component.id;
    if (name === "") {
      this.problems.push({
        code: "invalidExpression",
        component: id,
        message: `${id} sends an event with no name, which the renderer refuses.`,
      });
      return;
    }
    if (FORBIDDEN.has(name)) {
      this.problems.push({
        code: "forbiddenKey",
        component: id,
        message: `${id} sends an event named "${name}", which can't be used as a key.`,
      });
      return;
    }
    const context: Record<string, ContextValue> = {};
    for (const [key, item] of Object.entries(isObject(given) ? given : {})) {
      if (FORBIDDEN.has(key)) {
        this.problems.push({
          code: "forbiddenKey",
          component: id,
          message: `${id}'s "${name}" event carries "${key}", which can't be used as a key.`,
        });
        continue;
      }
      const found = this.contextValue(scope, item);
      if (found !== undefined) context[key] = found;
    }
    this.sent.push({ name, component: id, context });
  }

  /** An event's message for the agent: a path it reads holds text, or nothing. */
  userMessage(scope: Scope, value: unknown): void {
    if (isBinding(value)) this.add(scope, value["@path"], leaf({ type: "string" }, { source: scope.component.id }));
    else if (isCall(value)) this.walkCall(scope, value);
  }

  /** One value of an event's context, read as the renderer resolves it; undefined when the renderer refuses it. */
  contextValue(scope: Scope, item: unknown): ContextValue | undefined {
    if (isBinding(item)) {
      const keys = this.keys(scope, item["@path"]);
      if (keys === undefined) return undefined;
      // Read when the user acts, and left out if missing: nothing needs it supplied.
      this.root = insert(this.root, keys, leaf({}, { source: scope.component.id }), this.problems);
      return { keys };
    }
    if (isCall(item)) {
      this.walkCall(scope, item);
      // Only @index, in a template, always has something to give.
      return { schema: this.returns(item["@call"]), sent: item["@call"] === "@index" && scope.base !== "" };
    }
    const found = resolvable(item);
    if (found === "tooDeep") {
      this.problems.push({
        code: "tooDeep",
        component: scope.component.id,
        message: `${scope.component.id} sends a value nested more than ${MAX_DEPTH} levels deep, which isn't typed.`,
      });
      return { schema: {}, sent: true };
    }
    if (!found) return { schema: { const: item }, sent: true };
    let value: ContextValue | undefined;
    this.nested(scope, () => {
      value = Array.isArray(item) ? this.contextArray(scope, item) : this.contextObject(scope, item as Json);
    });
    return value;
  }

  contextArray(scope: Scope, items: unknown[]): ContextValue | undefined {
    const array: ContextValue[] = [];
    for (const item of items) {
      const found = this.contextValue(scope, item);
      if (found === undefined) return undefined;
      array.push(found);
    }
    return { array };
  }

  /** An object's keys, a `@@` key unescaped; a key starting with one `@` and not a directive the renderer refuses. */
  contextObject(scope: Scope, given: Json): ContextValue | undefined {
    // Entries, not assignments: a key named __proto__ is a key.
    const object: [string, ContextValue][] = [];
    for (const [key, item] of Object.entries(given)) {
      if (key.startsWith("@") && !key.startsWith("@@")) {
        const id = scope.component.id;
        this.problems.push({
          code: "invalidExpression",
          component: id,
          message: `${id} sends a value with the key "${key}", which the renderer refuses; write "@${key}" for a key that starts with @.`,
        });
        return undefined;
      }
      const found = this.contextValue(scope, item);
      if (found === undefined) return undefined;
      object.push([key.startsWith("@@") ? key.slice(1) : key, found]);
    }
    return { object: Object.fromEntries(object) };
  }

  /** What a function returns, as its catalog definition declares it. */
  returns(name: string): JsonSchema {
    if (name === "@index") return { type: "integer", minimum: 0 };
    const declared = ownEntry(this.#catalog.functions, name)?.returnType;
    return { ...ownEntry(RETURNS, String(declared)) };
  }

  /**
   * Each event's context as JSON Schema: exactly its keys, each typed as the surface's data types it. One name sent
   * with contexts of different keys or types is a problem: a handler takes one shape.
   */
  events(): Record<string, JsonSchema> {
    interface Seen {
      schemas: Map<string, JsonSchema>;
      shapes: { shape: Shaped; component: string }[];
    }
    const byName = new Map<string, Seen>();
    const more = new Map<string, number>();
    for (const { name, component, context } of this.sent) {
      const schema = this.contextSchema(context, component);
      const seen: Seen = byName.get(name) ?? { schemas: new Map(), shapes: [] };
      seen.schemas.set(JSON.stringify(schema), schema);
      const properties = schema.properties as Record<string, JsonSchema>;
      const shape: Shaped = new Map(Object.entries(properties).map(([key, value]) => [key, typesOf(value)]));
      // A few shapes say the contexts differ; listing them all would take as long as the surface is wide, squared.
      if (seen.shapes.some((other) => sameShape(other.shape, shape))) {
        // Already listed.
      } else if (seen.shapes.length < MAX_SHAPES) {
        seen.shapes.push({ shape, component });
      } else {
        more.set(name, (more.get(name) ?? 0) + 1);
      }
      byName.set(name, seen);
    }
    const events: Record<string, JsonSchema> = {};
    for (const [name, { schemas, shapes }] of byName) {
      const distinct = [...schemas.values()];
      events[name] = single(distinct) ?? { anyOf: distinct };
      if (shapes.length > 1) {
        const listed = shapes.map(({ shape, component }) => `${shapeText(shape)} by ${component}`).join(", ");
        const others = more.get(name);
        const rest = others === undefined ? "" : `, and ${others} more`;
        this.problems.push({
          code: "eventContextsDiffer",
          component: (shapes[1] as { component: string }).component,
          message: `"${name}" is sent with different contexts: ${listed}${rest}; ` + "give each its own event name.",
        });
      }
    }
    return events;
  }

  /** A context's keys: each sent when the renderer has a value for it; the rest left out. */
  contextSchema(context: Record<string, ContextValue>, sender: string): JsonSchema {
    // Entries, not assignments: a key named __proto__ is a key.
    const properties: [string, JsonSchema][] = [];
    const required: string[] = [];
    for (const [key, value] of Object.entries(context)) {
      properties.push([key, this.contextValueSchema(value, sender)]);
      if (this.alwaysSent(value, sender)) required.push(key);
    }
    return {
      type: "object",
      properties: Object.fromEntries(properties),
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false,
    };
  }

  /** It always has a value when `sender` acts: a literal, or a path the sender's own checks need present. */
  alwaysSent(value: ContextValue, sender: string): boolean {
    if ("sent" in value) return value.sent;
    if ("keys" in value) {
      const node = lookup(this.root, value.keys);
      return node !== undefined && checkedFor(node, sender);
    }
    return true;
  }

  contextValueSchema(value: ContextValue, sender: string): JsonSchema {
    if ("schema" in value) return value.schema;
    if ("object" in value) return this.contextSchema(value.object, sender);
    if ("array" in value) {
      // A missing value in an array is sent as null, as JSON writes it.
      const items = value.array.map((item) => {
        const schema = this.contextValueSchema(item, sender);
        return this.alwaysSent(item, sender) || isAnything(schema) ? schema : { anyOf: [schema, { type: "null" }] };
      });
      return { type: "array", prefixItems: items, items: false, minItems: items.length };
    }
    // Every path a context reads was put in the tree as it was read, unless a conflicting use (reported) kept it out.
    const node = lookup(this.root, value.keys);
    return node === undefined ? {} : eventSchema(node, sender);
  }

  /** A literal prop may hold bindings inside it (a ChoicePicker option's label), however deep it nests. */
  literal(scope: Scope, value: unknown, schema: JsonSchema, writes: boolean): void {
    this.nested(scope, () => {
      this.literalValue(scope, value, schema, writes);
    });
  }

  literalValue(scope: Scope, value: unknown, schema: JsonSchema, writes: boolean): void {
    if (isBinding(value) || isCall(value)) {
      this.problems.push({
        code: "unexpectedBinding",
        component: scope.component.id,
        message: `${scope.component.id} binds a value the catalog says must be written literally.`,
      });
    } else if (Array.isArray(value)) {
      // The first part that declares items types them (a DataList's list of facts, beside its DataBinding).
      const items = this.literalParts(schema).find((part) => part.items !== undefined)?.items;
      if (items === undefined) return;
      const shape = this.shape(items as JsonSchema);
      for (const item of value) this.walkValue(scope, item, shape, writes);
    } else if (isObject(value)) {
      const declared = this.literalProps(schema);
      for (const [name, item] of Object.entries(value)) {
        const prop = ownEntry(declared, name);
        if (prop !== undefined) this.walkValue(scope, item, this.shape(prop), false);
      }
    }
  }

  /** A literal's schema, and each of its `oneOf`/`anyOf` branches, a local reference resolved. */
  literalParts(schema: JsonSchema): JsonSchema[] {
    // A branch that isn't a schema (or a oneOf that isn't a list) is no part.
    const branches = [schema.oneOf, schema.anyOf].flat().filter(isObject);
    return [schema, ...branches].map((part) => this.local(part) ?? part);
  }

  /** A literal object's props: its schema's own, and each branch's (an Icon's `{svgPath}`). */
  literalProps(schema: JsonSchema): Record<string, JsonSchema> {
    const props: Record<string, JsonSchema> = {};
    // A part with no properties adds none.
    for (const part of this.literalParts(schema))
      Object.assign(props, part.properties as Record<string, JsonSchema> | undefined);
    return props;
  }

  /** A function call's arguments are typed by the function's definition in the catalog. */
  walkCall(scope: Scope, call: { "@call": string; args?: Json }): void {
    this.nested(scope, () => {
      this.walkArgs(scope, call);
    });
  }

  walkArgs(scope: Scope, call: { "@call": string; args?: Json }): void {
    if (call["@call"] === "@index") {
      this.walkIndex(scope, call.args);
      return;
    }
    const definition = this.functionOf(scope, call["@call"]);
    const template = call["@call"] === "formatString" ? call.args?.value : undefined;
    if (typeof template === "string") this.interpolated(scope, template);
    const argsSchema = isObject(definition?.properties) ? definition.properties.args : undefined;
    // An args schema that isn't a schema declares nothing.
    const args = isObject(argsSchema) ? argsSchema : {};
    const annotations = this.argsOf(call["@call"], definition);
    for (const [name, value] of Object.entries(call.args ?? {})) {
      const annotation = ownEntry(annotations, name);
      if (annotation !== undefined && isDynamic(value)) {
        const literals = { values: call.args, defaults: this.defaultsOf(args) };
        this.annotated(scope, `${scope.component.id}.${call["@call"]}.${name}`, value, annotation, literals);
      } else {
        this.walkArg(scope, value, args, name);
      }
    }
  }

  /** An arg no annotation types, as the function declares it, or anything when it doesn't. */
  walkArg(scope: Scope, value: unknown, args: JsonSchema, name: string): void {
    const declared = isObject(args.properties) ? args.properties : {};
    const prop = ownEntry(declared, name);
    this.walkValue(scope, value, isObject(prop) ? this.shape(prop) : { kind: "dynamic", schema: {} }, false);
  }

  /** `@index` counts a template's items, so it needs one; its args are numbers. */
  walkIndex(scope: Scope, args: Json | undefined): void {
    if (scope.base === "") {
      this.problems.push({
        code: "outsideTemplate",
        component: scope.component.id,
        message: `${scope.component.id} calls @index outside a template.`,
      });
    }
    const number: Shape = { kind: "dynamic", schema: { type: "number" } };
    for (const value of Object.values(args ?? {})) this.walkValue(scope, value, number, false);
  }

  /** A function's definition in the catalog; one it doesn't define is reported. */
  functionOf(scope: Scope, name: string): FunctionDefinition | undefined {
    const found = ownEntry(this.#catalog.functions, name);
    // A definition that isn't a schema defines nothing.
    if (isObject(found)) return found;
    this.problems.push({
      code: "unknownFunction",
      component: scope.component.id,
      message: `${scope.component.id} calls "${name}", which the catalog doesn't define.`,
    });
    return undefined;
  }

  /** The paths and calls inside a formatString's `${...}` expressions, each read as anything shown as text. */
  interpolated(scope: Scope, value: string): void {
    const id = scope.component.id;
    let parts;
    try {
      parts = parseTemplate(value);
    } catch (error) {
      this.problems.push({
        code: "invalidExpression",
        component: id,
        message: `${id}'s formatString can't be read: ${(error as Error).message}.`,
      });
      return;
    }
    for (const part of parts) this.walkValue(scope, part, { kind: "dynamic", schema: {} }, false);
  }

  // Checks.

  check(scope: Scope, rule: unknown): void {
    if (!isObject(rule)) return;
    const condition = rule.condition;
    if (isBinding(condition)) {
      this.add(scope, condition["@path"], leaf(CONDITION, { source: scope.component.id, reads: true }));
    } else if (isCall(condition)) {
      this.walkCall(scope, condition);
      this.constrain(scope, condition);
    }
  }

  /**
   * A check rule's condition as constraints on the paths its checks read. Each check's value must be present, and of
   * the type it needs, whatever the logic around it: the renderer fails the rule otherwise. Then, for each path, the
   * condition itself: `and`, `or` and `not` as `allOf`, `anyOf` and `not`.
   */
  constrain(scope: Scope, condition: { "@call": string; args?: Json }): void {
    const id = scope.component.id;
    // Each path the checks read, with the types its checks need.
    const targets = new Map<string, { keys: string[]; types: JsonSchema }>();
    this.checksIn(scope, condition, (name, args, keys) => {
      const check = CHECKS[name] as { type?: string; test: (args: Json) => Tested | string };
      const tested = check.test(args);
      if (typeof tested === "string") {
        this.problems.push({ code: "invalidCheck", component: id, message: `${id}'s ${name} check has ${tested}.` });
      }
      if (keys === undefined) return;
      const target = JSON.stringify(keys);
      const types = { ...targets.get(target)?.types };
      targets.set(target, {
        keys,
        types: check.type === undefined ? types : mergeConstraints(types, { type: check.type }),
      });
    });
    for (const [target, { keys, types }] of targets) {
      const node = leaf({}, { source: id, checkedBy: new Set([id]) });
      node.checks.set(id, mergeConstraints(types, this.condition(scope, condition, target, true)));
      this.root = insert(this.root, keys, node, this.problems);
    }
  }

  /** Each standard check in a condition, through `and`, `or` and `not`, with the keys of the path it reads. */
  checksIn(scope: Scope, value: unknown, found: (name: string, args: Json, keys?: string[]) => void): void {
    if (!isCall(value)) return;
    this.nested(scope, () => {
      const name = value["@call"];
      const args = value.args ?? {};
      if ((name === "and" || name === "or") && Array.isArray(args.values)) {
        for (const part of args.values) this.checksIn(scope, part, found);
      } else if (name === "not") {
        this.checksIn(scope, args.value, found);
      } else if (ownEntry(CHECKS, name) !== undefined) {
        found(name, args, isBinding(args.value) ? this.keys(scope, args.value["@path"], true) : undefined);
      }
    });
  }

  /**
   * What a condition requires of the path at `target`. What can't be known there (a check of another path, a bound
   * argument, any other call) is anything where the condition holds (`positive`) and nothing where it must fail, so
   * the schema never refuses what the renderer accepts.
   */
  condition(scope: Scope, value: unknown, target: string, positive: boolean): JsonSchema {
    let schema = positive ? {} : NOTHING;
    if (value === true || value === false) return value ? {} : NOTHING;
    if (!isCall(value)) return schema;
    this.nested(scope, () => {
      const name = value["@call"];
      const args = value.args ?? {};
      if ((name === "and" || name === "or") && Array.isArray(args.values)) {
        const parts = args.values.map((part) => this.condition(scope, part, target, positive));
        schema = name === "and" ? allOf(parts) : anyOf(parts);
        return;
      }
      if (name === "not") {
        schema = negate(this.condition(scope, args.value, target, !positive));
        return;
      }
      const check = ownEntry(CHECKS, name);
      const keys = isBinding(args.value) ? this.keys(scope, args.value["@path"], true) : undefined;
      if (check === undefined || JSON.stringify(keys) !== target) return;
      const tested = check.test(args);
      if (typeof tested !== "string" && (tested.exact || positive)) schema = tested.schema;
    });
    return schema;
  }

  add(scope: Scope, path: string, node: Node): void {
    const keys = this.keys(scope, path);
    if (keys !== undefined) this.root = insert(this.root, keys, node, this.problems);
  }

  /** A path's keys; a relative path outside a template, or one naming nothing, is a problem. */
  keys(scope: Scope, path: string, quiet = false): string[] | undefined {
    const id = scope.component.id;
    // A use already walked reports its path; another reading of it (a check's) only needs to know it's refused.
    const refuse = (problem: Problem): undefined => {
      if (!quiet) this.problems.push(problem);
      return undefined;
    };
    if (!path.startsWith("/") && scope.base === "") {
      refuse({
        code: "outsideTemplate",
        component: id,
        path,
        message: `${id} reads "${path}", a relative path outside a template; write it as "/${path}".`,
      });
      return;
    }
    const keys = pathKeys(path, scope.base);
    if (keys.length === 0) {
      refuse({ code: "emptyPath", component: id, path, message: `${id} binds "${path}", which names nothing.` });
      return;
    }
    const forbidden = keys.find((key) => FORBIDDEN.has(key));
    if (forbidden !== undefined) {
      refuse({
        code: "forbiddenKey",
        component: id,
        path,
        message: `${id} binds "${path}", whose key "${forbidden}" the renderer refuses.`,
      });
      return;
    }
    if (keys.length > MAX_DEPTH) {
      refuse({
        code: "tooDeep",
        component: id,
        path,
        message: `${id} binds a path more than ${MAX_DEPTH} keys deep, which isn't read.`,
      });
      return;
    }
    return keys;
  }
}

/** The keys to the array whose items are a container's records (`{"$record": true}`), if it has one. */
function recordArray(schema: JsonSchema): string[] | undefined {
  if (schema.type === "array" && isObject(schema.items) && schema.items.$record === true) return [];
  if (schema.type !== "object" || !isObject(schema.properties)) return undefined;
  for (const [key, property] of Object.entries(schema.properties)) {
    const inner = recordArray(property as JsonSchema);
    if (inner !== undefined) return [key, ...inner];
  }
  return undefined;
}

/**
 * The JSON Schema of a surface's data model: what populates it (every path it binds) and what a submit sends (the
 * paths its inputs edit), what each event carries back, the paths nothing types, and any problems found.
 */
export function surfaceSchema(
  catalog: CatalogDocument,
  components: SurfaceComponent[],
  options: Options = {},
): SurfaceSchema {
  const walk = new Walk(catalog, components, options);
  walk.run();
  // Events are typed once every use of a path is known, and comparing them can find problems too.
  const events = walk.events();
  if (walk.problems.length > 0 && options.problems !== "collect") throw new SurfaceSchemaError(walk.problems);
  const header = { $schema: "https://json-schema.org/draft/2020-12/schema" };
  // Copied, so changing a returned schema can't change the catalog, the sidecar or the next call's.
  return structuredClone({
    populate: { ...header, ...populateSchema(walk.root) },
    submit: { ...header, ...submitSchema(walk.root) },
    events: Object.fromEntries(Object.entries(events).map(([name, schema]) => [name, { ...header, ...schema }])),
    unresolved: unresolvedPaths(walk.root),
    problems: walk.problems,
  });
}
