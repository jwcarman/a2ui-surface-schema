// Derives a surface's data-model schema from its catalog. The walk visits the component tree from `root`, finds every
// `{"@path"}` binding, and types it: from the component's `valueSchema` annotation when there is one, else from the
// A2UI common type its prop is declared with (DynamicString is a string, DynamicNumber a number, ...). Function calls
// are typed by their catalog definitions, and `@checks` add constraints (required, email, length, numeric, regex).
import { matchAll, pathKeys, valueAt } from "./pointer.js";
import { arrayNode, insert, leaf, lookup, objectNode, populateSchema, submitSchema, unresolvedPaths } from "./tree.js";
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
const ownEntry = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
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
  if (distinct.length === 1) return distinct[0] as JsonSchema;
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
type ContextValue = { keys: string[] } | { schema: JsonSchema };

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
  return new Set([schema.type ?? []].flat().map((type) => (type === "integer" ? "number" : String(type))));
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

const shapeText = (shape: Shaped): string =>
  shape.size === 0 ? "{}" : `{ ${[...shape].map(([key, types]) => `${key}: ${typeText(types)}`).join(", ")} }`;

/** The JSON Schema keywords two bound arguments give, where each is a number: each bound to every keyword named. */
function bounds(args: Json, min: string[], max: string[]): JsonSchema {
  const out: JsonSchema = {};
  for (const keyword of min) if (typeof args.min === "number") out[keyword] = args.min;
  for (const keyword of max) if (typeof args.max === "number") out[keyword] = args.max;
  return out;
}

/** The longest pattern the renderer takes, and the longest value it matches one against (web_core's limits). */
const MAX_PATTERN = 256;
const MAX_MATCHED = 4096;

/** A regex check's constraints, as the renderer reads the pattern (with the `u` flag); a message if it can't. */
function regex(args: Json): JsonSchema | string {
  // A bound pattern isn't known until the user acts, so there's nothing to constrain; nor is there with none.
  if (args.pattern === undefined || isDynamic(args.pattern)) return {};
  if (typeof args.pattern !== "string") return "a pattern that isn't a string";
  if ([...args.pattern].length > MAX_PATTERN) return `a pattern longer than ${MAX_PATTERN} characters`;
  try {
    new RegExp(args.pattern, "u");
  } catch {
    return `a pattern that isn't a regular expression: "${args.pattern}"`;
  }
  return { pattern: args.pattern, maxLength: MAX_MATCHED };
}

/** A length bound: left out, bound (known only when the user acts), or a whole number of 0 or more. */
const isCount = (value: unknown): boolean =>
  value === undefined || isDynamic(value) || (Number.isInteger(value) && Number(value) >= 0);

/**
 * The standard checks, as the constraints each puts on the value it checks, as web_core's validators read them; a
 * message saying what's wrong with the arguments when they can't be one.
 */
const CHECKS: Record<string, (args: Json) => JsonSchema | string> = {
  required: () => ({ not: { enum: [null, "", []] } }),
  email: () => ({ format: "email" }),
  regex,
  // A length counts a string's characters or a list's items.
  length: (args) =>
    isCount(args.min) && isCount(args.max)
      ? bounds(args, ["minLength", "minItems"], ["maxLength", "maxItems"])
      : "min and max that aren't whole numbers of 0 or more",
  numeric: (args) => bounds(args, ["minimum"], ["maximum"]),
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
}

class Walk {
  readonly problems: Problem[] = [];
  readonly sent: SentEvent[] = [];
  // Stryker disable next-line StringLiteral: the root's source never reaches a message (nothing conflicts with it).
  root: ObjectNode = objectNode("");
  readonly resolve: Resolve;
  readonly #catalog: CatalogDocument;
  readonly #sidecar: Options["sidecar"];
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

  constructor(catalog: CatalogDocument, components: unknown[], options: Options) {
    this.#catalog = catalog;
    this.#sidecar = options.sidecar?.catalogId === catalog.catalogId ? options.sidecar : undefined;
    if (options.sidecar !== undefined && this.#sidecar === undefined) {
      this.problems.push({
        code: "sidecarMismatch",
        message: `The sidecar is for ${options.sidecar.catalogId}, not ${catalog.catalogId}; it was not used.`,
      });
    }
    components.forEach((component, index) => {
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
    const types = {
      ...this.#sidecar?.types,
      ...catalog.metadata?.extensions?.com_jwcarman_valueSchema?.types,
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
    this.nested({ component }, () => this.walkComponent(component, base));
  }

  walkComponent(component: SurfaceComponent, base: string): void {
    const schema = ownEntry(this.#catalog.components, component.component);
    if (schema === undefined) {
      this.problems.push({
        code: "unknownComponent",
        component: component.id,
        message: `${component.id} is a "${component.component}", which the catalog doesn't define.`,
      });
      return;
    }
    const scope: Scope = { base, component };
    const props = this.propsOf(schema);
    const binds = this.bindsOf(component.component, schema);
    const checkable = "@checks" in props;
    for (const [name, value] of Object.entries(component)) {
      if (name === "id" || name === "component") continue;
      const annotation = ownEntry(binds, name);
      if (annotation !== undefined && isDynamic(value)) {
        const literals = { values: component, defaults: this.defaultsOf(schema) };
        this.annotated(scope, `${component.id}.${name}`, value, annotation, literals);
        continue;
      }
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
    this.checkTemplates(scope, this.templatesOf(component.component, schema), binds);
  }

  // Annotations.

  bindsOf(name: string, schema: CatalogDocument["components"][string]): Record<string, BindAnnotation> {
    const own: ComponentExtension | undefined = schema.metadata?.extensions?.com_jwcarman_valueSchema;
    const side: ComponentExtension | undefined = ownEntry(this.#sidecar?.components, name);
    return { ...side?.binds, ...own?.binds };
  }

  /** A function's annotated args: its own annotation's, over the sidecar's, arg by arg. */
  argsOf(name: string, definition: FunctionDefinition | undefined): Record<string, BindAnnotation> {
    const own: FunctionExtension | undefined = definition?.metadata?.extensions?.com_jwcarman_valueSchema;
    const side: FunctionExtension | undefined = ownEntry(this.#sidecar?.functions, name);
    return { ...side?.args, ...own?.args };
  }

  templatesOf(name: string, schema: CatalogDocument["components"][string]): Record<string, string> {
    const own: ComponentExtension | undefined = schema.metadata?.extensions?.com_jwcarman_valueSchema;
    const side: ComponentExtension | undefined = ownEntry(this.#sidecar?.components, name);
    return { ...side?.templates, ...own?.templates };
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
      const rows = this.quietKeys(scope, bound["@path"]);
      const repeats = this.quietKeys(scope, template.path);
      if (records === undefined || rows === undefined || repeats === undefined) continue;
      const expected = `/${[...rows, ...records].join("/")}`;
      if (expected === `/${repeats.join("/")}`) continue;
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
    return keys.length === 1 ? ownEntry(literals.defaults, keys[0] as string) : undefined;
  }

  /** Each top-level prop's catalog `default`, gathered as `propsOf` gathers the props. */
  defaultsOf(schema: JsonSchema): Json {
    const defaults: Json = {};
    const gather = (part: JsonSchema): void => {
      const local = this.local(part);
      if (local !== undefined) return gather(local);
      if (isObject(part.properties)) {
        // A prop with no default reaches nothing, as one that isn't there does.
        for (const [name, prop] of Object.entries(part.properties)) defaults[name] = (prop as Json).default;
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
    const mode = annotation.mode ?? "read";
    // A path the user edits is never needed to populate, so `write` and `readWrite` derive the same schemas.
    const use = { source, reads: true, writes: mode !== "read" };
    let node: Node;
    if (annotation.fields !== undefined) {
      const record = this.record(scope, literals, annotation.fields, use);
      node = this.contain(annotation.container ?? "one", record, source);
      node.reads = true;
      node.writes = use.writes;
    } else {
      // Stryker disable next-line ArrayDeclaration: a bind's own pointers have no `*` to take an index.
      node = leaf(this.typeOf(annotation, literals, []), use, annotation.nullable ?? false);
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
    if (typeof value["@prop"] === "string") {
      // Stryker disable next-line ArrayDeclaration: a constraint's pointer has no `*` to take an index.
      const literal = this.reach(literals, value["@prop"], []);
      if (literal === undefined || isDynamic(literal)) return OMIT;
      if (!isObject(value.cases)) return literal;
      return ownEntry(value.cases, String(literal)) ?? OMIT;
    }
    if (typeof value["@props"] === "string") {
      const reached = matchAll(literals.values, value["@props"]).map((match) => match.value);
      if (reached.length === 0 || !reached.every(isScalar)) return OMIT;
      return [...new Set(reached)];
    }
    const out: Json = {};
    for (const [key, inner] of Object.entries(value)) {
      const resolved = this.constraint(inner, literals);
      if (resolved === OMIT) return OMIT;
      out[key] = resolved;
    }
    return out;
  }

  // Inference from the catalog's JSON Schema.

  /** A component's props by name, gathered from its schema and its `allOf` parts. */
  propsOf(schema: JsonSchema): Record<string, Shape> {
    const props: Record<string, Shape> = Object.fromEntries(
      Object.entries(COMMON_PROPS).map(([name, prop]) => [name, this.shape(prop)]),
    );
    const gather = (part: JsonSchema): void => {
      if (refName(part) === "Checkable") {
        props["@checks"] = { kind: "checks" };
        return;
      }
      const local = this.local(part);
      if (local !== undefined) return gather(local);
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
    const name = refName(schema);
    const dynamic = ownEntry(DYNAMIC, String(name));
    if (dynamic !== undefined) return { kind: "dynamic", schema: dynamic };
    if (name === "ChildList") return { kind: "childList" };
    if (name === "Child" || name === "ComponentId") return { kind: "child" };
    if (name === "Action") return { kind: "action" };
    const local = this.local(schema);
    if (local !== undefined) return this.shape(local);
    // A union reads the same under either keyword: a serialized catalog writes anyOf, the basic catalog's Icon oneOf.
    for (const branches of [schema.anyOf, schema.oneOf]) {
      const union = Array.isArray(branches) ? this.union(branches as JsonSchema[]) : undefined;
      if (union !== undefined) return union;
    }
    if (Array.isArray(schema.allOf)) {
      for (const part of schema.allOf) {
        const inner = this.shape(part as JsonSchema);
        if (inner.kind !== "literal") return inner;
      }
    }
    if (!SHAPING.some((keyword) => keyword in schema)) return { kind: "dynamic", schema: {} };
    return { kind: "literal", schema };
  }

  /**
   * A catalog serialized from code (web_core's `Catalog.toJson`, as a2ui-chakra's is) writes a bindable prop as
   * `anyOf: [<its literal type>, DataBinding, FunctionCall]` (`oneOf` reads the same) instead of a Dynamic*
   * reference, and an action inline as `anyOf: [{ event }, { functionCall }]`. Read the first as the Dynamic* type
   * it stands for, keeping its literal branches for a value written out; read the second as Action.
   */
  union(branches: JsonSchema[]): Shape | undefined {
    if (branches.some((branch) => isObject(branch.properties) && isObject(branch.properties.event))) return { kind: "action" };
    // Either of several Dynamic* types (a Stat's value: a string or a number) binds a path holding either.
    const shapes = branches.map((branch) => this.shape(branch));
    if (shapes.every((shape) => shape.kind === "dynamic")) {
      return { kind: "dynamic", schema: either(shapes.map((shape) => (shape as { schema: JsonSchema }).schema)) };
    }
    const bindable = branches.some((branch) => refName(branch) === "DataBinding");
    if (!bindable) return undefined;
    const literals = branches.filter((branch) => branch.$ref === undefined);
    return {
      kind: "dynamic",
      schema: literals.length === 1 ? typeOnly(literals[0] as JsonSchema) : {},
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
    const base = `/${[...keys, "*"].join("/")}`;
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
    if (isObject(event) && typeof event.name === "string") this.event(scope, event.name, event.context);
    if (isCall(action?.functionCall)) this.walkCall(scope, action.functionCall);
  }

  /** One event an action sends, with its context, unless its name or a context key can't be used as a key. */
  event(scope: Scope, name: string, given: unknown): void {
    const id = scope.component.id;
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

  /** One value of an event's context: a path it reads, a call's return, or a literal sent as it is. */
  contextValue(scope: Scope, item: unknown): ContextValue | undefined {
    if (isBinding(item)) {
      const keys = this.keys(scope, item["@path"]);
      if (keys === undefined) return undefined;
      this.root = insert(this.root, keys, leaf({}, { source: scope.component.id, reads: true }), this.problems);
      return { keys };
    }
    if (isCall(item)) {
      this.walkCall(scope, item);
      return { schema: this.returns(item["@call"]) };
    }
    return { schema: { const: item } };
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
    const byName = new Map<string, { schemas: JsonSchema[]; shapes: { shape: Shaped; component: string }[] }>();
    for (const { name, component, context } of this.sent) {
      const schema = this.contextSchema(context);
      const seen = byName.get(name) ?? { schemas: [], shapes: [] };
      if (!seen.schemas.some((other) => JSON.stringify(other) === JSON.stringify(schema))) seen.schemas.push(schema);
      const properties = schema.properties as Record<string, JsonSchema>;
      const shape: Shaped = new Map(Object.entries(properties).map(([key, value]) => [key, typesOf(value)]));
      if (!seen.shapes.some((other) => sameShape(other.shape, shape))) seen.shapes.push({ shape, component });
      byName.set(name, seen);
    }
    const events: Record<string, JsonSchema> = {};
    for (const [name, { schemas, shapes }] of byName) {
      events[name] = schemas.length === 1 ? (schemas[0] as JsonSchema) : { anyOf: schemas };
      if (shapes.length > 1) {
        const listed = shapes.map(({ shape, component }) => `${shapeText(shape)} by ${component}`).join(", ");
        this.problems.push({
          code: "eventContextsDiffer",
          component: (shapes[1] as { component: string }).component,
          message: `"${name}" is sent with different contexts: ${listed}; give each its own event name.`,
        });
      }
    }
    return events;
  }

  contextSchema(context: Record<string, ContextValue>): JsonSchema {
    const properties: JsonSchema = {};
    for (const [key, value] of Object.entries(context)) properties[key] = this.contextValueSchema(value);
    const keys = Object.keys(properties);
    return { type: "object", properties, ...(keys.length > 0 ? { required: keys } : {}), additionalProperties: false };
  }

  contextValueSchema(value: ContextValue): JsonSchema {
    if ("schema" in value) return value.schema;
    // Every path a context reads was put in the tree as it was read, unless a conflicting use (reported) kept it out.
    const node = lookup(this.root, value.keys);
    // The user acts when the event is sent, so the value is checked by then.
    return node === undefined ? {} : populateSchema(node, true);
  }

  /** A literal prop may hold bindings inside it (a ChoicePicker option's label), however deep it nests. */
  literal(scope: Scope, value: unknown, schema: JsonSchema, writes: boolean): void {
    this.nested(scope, () => this.literalValue(scope, value, schema, writes));
  }

  literalValue(scope: Scope, value: unknown, schema: JsonSchema, writes: boolean): void {
    if (isBinding(value) || isCall(value)) {
      this.problems.push({
        code: "unexpectedBinding",
        component: scope.component.id,
        message: `${scope.component.id} binds a value the catalog says must be written literally.`,
      });
    } else if (Array.isArray(value) && schema.items !== undefined) {
      const items = this.shape(schema.items as JsonSchema);
      for (const item of value) this.walkValue(scope, item, items, writes);
    } else if (isObject(value)) {
      const declared = this.literalProps(schema);
      for (const [name, item] of Object.entries(value)) {
        const prop = ownEntry(declared, name);
        if (prop !== undefined) this.walkValue(scope, item, this.shape(prop), false);
      }
    }
  }

  /** A literal object's props: its schema's own, and each `oneOf`/`anyOf` branch's (an Icon's `{svgPath}`). */
  literalProps(schema: JsonSchema): Record<string, JsonSchema> {
    const branches = [schema.oneOf, schema.anyOf].flatMap((list) => (Array.isArray(list) ? list : [])) as JsonSchema[];
    const props: Record<string, JsonSchema> = {};
    for (const part of [schema, ...branches]) {
      const resolved = this.local(part) ?? part;
      // A part with no properties adds none.
      Object.assign(props, resolved.properties as Record<string, JsonSchema> | undefined);
    }
    return props;
  }

  /** A function call's arguments are typed by the function's definition in the catalog. */
  walkCall(scope: Scope, call: { "@call": string; args?: Json }): void {
    this.nested(scope, () => this.walkArgs(scope, call));
  }

  walkArgs(scope: Scope, call: { "@call": string; args?: Json }): void {
    if (call["@call"] === "@index") {
      if (scope.base === "") {
        this.problems.push({
          code: "outsideTemplate",
          component: scope.component.id,
          message: `${scope.component.id} calls @index outside a template.`,
        });
      }
      const number: Shape = { kind: "dynamic", schema: { type: "number" } };
      for (const value of Object.values(call.args ?? {})) this.walkValue(scope, value, number, false);
      return;
    }
    const definition = ownEntry(this.#catalog.functions, call["@call"]);
    if (definition === undefined) {
      this.problems.push({
        code: "unknownFunction",
        component: scope.component.id,
        message: `${scope.component.id} calls "${call["@call"]}", which the catalog doesn't define.`,
      });
    }
    const argsSchema = isObject(definition?.properties) ? (definition.properties as Json).args : undefined;
    const declared = isObject(argsSchema) && isObject(argsSchema.properties) ? argsSchema.properties : {};
    const annotations = this.argsOf(call["@call"], definition);
    for (const [name, value] of Object.entries(call.args ?? {})) {
      const annotation = ownEntry(annotations, name);
      if (annotation !== undefined && isDynamic(value)) {
        const literals = { values: call.args, defaults: isObject(argsSchema) ? this.defaultsOf(argsSchema) : {} };
        this.annotated(scope, `${scope.component.id}.${call["@call"]}.${name}`, value, annotation, literals);
        continue;
      }
      const prop = ownEntry(declared, name);
      this.walkValue(scope, value, isObject(prop) ? this.shape(prop) : { kind: "dynamic", schema: {} }, false);
    }
  }

  // Checks.

  check(scope: Scope, rule: unknown): void {
    if (!isObject(rule)) return;
    const condition = rule.condition;
    if (isBinding(condition)) {
      this.add(scope, condition["@path"], leaf({ type: "boolean" }, { source: scope.component.id, reads: true }));
    } else if (isCall(condition)) {
      this.walkCall(scope, condition);
      this.constrain(scope, condition);
    }
  }

  /**
   * The standard checks, as JSON Schema; `and` applies each of its parts. `or` and `not` add nothing, except the
   * optional-field idiom `or(not(required(x)), check(x))`, "empty, or valid": that is the check, since a JSON Schema
   * constraint on a property also applies only when the property is there.
   */
  constrain(scope: Scope, call: { "@call": string; args?: Json }): void {
    this.nested(scope, () => this.constrainBy(scope, call));
  }

  constrainBy(scope: Scope, call: { "@call": string; args?: Json }): void {
    const name = call["@call"];
    const args = call.args ?? {};
    if (name === "and" && Array.isArray(args.values)) {
      for (const part of args.values) if (isCall(part)) this.constrain(scope, part);
      return;
    }
    if (name === "or") {
      const check = emptyOr(args.values);
      if (check !== undefined) this.constrain(scope, check);
      return;
    }
    const check = ownEntry(CHECKS, name);
    const target = args.value;
    if (check === undefined || !isBinding(target)) return;
    const constraints = check(args);
    if (typeof constraints === "string") {
      const id = scope.component.id;
      this.problems.push({ code: "invalidCheck", component: id, message: `${id}'s ${name} check has ${constraints}.` });
      return;
    }
    const node = leaf({}, { source: scope.component.id, required: name === "required" });
    node.checks = constraints;
    this.add(scope, target["@path"], node);
  }

  /** A path's keys, or none when it is one the walk reports (relative outside a template, naming nothing). */
  quietKeys(scope: Scope, path: string): string[] | undefined {
    if (!path.startsWith("/") && scope.base === "") return undefined;
    const keys = pathKeys(path, scope.base);
    return keys.length === 0 ? undefined : keys;
  }

  add(scope: Scope, path: string, node: Node): void {
    const keys = this.keys(scope, path);
    if (keys !== undefined) this.root = insert(this.root, keys, node, this.problems);
  }

  /** A path's keys; a relative path outside a template, or one naming nothing, is a problem. */
  keys(scope: Scope, path: string): string[] | undefined {
    const id = scope.component.id;
    if (!path.startsWith("/") && scope.base === "") {
      this.problems.push({
        code: "outsideTemplate",
        component: id,
        path,
        message: `${id} reads "${path}", a relative path outside a template; write it as "/${path}".`,
      });
      return undefined;
    }
    const keys = pathKeys(path, scope.base);
    if (keys.length === 0) {
      this.problems.push({ code: "emptyPath", component: id, path, message: `${id} binds "${path}", which names nothing.` });
      return undefined;
    }
    const forbidden = keys.find((key) => FORBIDDEN.has(key));
    if (forbidden !== undefined) {
      this.problems.push({
        code: "forbiddenKey",
        component: id,
        path,
        message: `${id} binds "${path}", whose key "${forbidden}" the renderer refuses.`,
      });
      return undefined;
    }
    if (keys.length > MAX_DEPTH) {
      this.problems.push({
        code: "tooDeep",
        component: id,
        path,
        message: `${id} binds a path more than ${MAX_DEPTH} keys deep, which isn't read.`,
      });
      return undefined;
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

/** The check in `[not(required(x)), check(x)]`, when both name the same path; otherwise undefined. */
function emptyOr(values: unknown): { "@call": string; args?: Json } | undefined {
  if (!Array.isArray(values) || values.length !== 2) return undefined;
  const [empty, check] = values;
  const required = isCall(empty) && empty["@call"] === "not" ? empty.args?.value : undefined;
  const target = isCall(required) && required["@call"] === "required" ? boundPath(required.args?.value) : undefined;
  // Stryker disable next-line ConditionalExpression,LogicalOperator: equivalent; a check on no binding constrains nothing.
  if (target === undefined || !isCall(check)) return undefined;
  return boundPath(check.args?.value) === target ? check : undefined;
}

const boundPath = (value: unknown): string | undefined => (isBinding(value) ? value["@path"] : undefined);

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
    events: Object.fromEntries(
      Object.entries(events).map(([name, schema]) => [name, { ...header, ...schema }]),
    ),
    unresolved: unresolvedPaths(walk.root),
    problems: walk.problems,
  });
}
