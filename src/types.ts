// The shapes this library reads (an A2UI v1.0 catalog document and a surface's components) and the `valueSchema`
// extension it defines. Everything here is plain JSON.

/** A JSON Schema (2020-12) fragment. */
export type JsonSchema = Record<string, unknown>;

/** A reference to a value type: its name, `{ "array": <ref> }`, or an inline JSON Schema. */
export type TypeRef = string | { array: TypeRef } | JsonSchema;

/** How a component uses a bound path: it shows it, the user edits it, or both. */
export type Mode = "read" | "write" | "readWrite";

/**
 * One rule of a `when` list: the type it gives when every pointer reaches the literal it names
 * (`{ "match": { "/enableDate": true, "/enableTime": true }, "type": "dateTime" }`).
 */
export interface WhenRule {
  match: Record<string, string | number | boolean | null>;
  type: TypeRef;
}

/** One field of the records a generic component shows (a table column's `field`). */
export interface FieldRule {
  /** Pointer into the component naming the field, `*` for each array item: `/columns/*\/field`. */
  name: string;
  /** The field's type, when it doesn't depend on another prop. */
  type?: TypeRef;
  /**
   * Pointer to the literal that picks the type; its `*`s take the same items as `name`'s: `/columns/*\/format`. A list
   * of pointers tries each in turn, the first that reaches a value picking: `["/series/*\/format", "/format"]`.
   */
  select?: string | string[];
  cases?: Record<string, TypeRef>;
  /** Rules tried in order, the first whose literals all match picking the type; not with `select`. */
  when?: WhenRule[];
  default?: TypeRef;
  nullable?: boolean;
  /** The record may lack the field. By default a named field is present (possibly null). */
  optional?: boolean;
}

/** What a bindable prop's path holds. */
export interface BindAnnotation {
  type?: TypeRef;
  /**
   * Pointer to the component's literal prop that picks the type (`/format`); `cases` maps its values. A list of
   * pointers tries each in turn.
   */
  select?: string | string[];
  cases?: Record<string, TypeRef>;
  /**
   * Rules tried in order, the first whose literals all match picking the type: a type picked by more than one
   * literal. Not with `select`, which is an `invalidAnnotation` problem.
   */
  when?: WhenRule[];
  default?: TypeRef;
  nullable?: boolean;
  /** Without one, an input's `value` (a component with `@checks`) is `readWrite`, and anything else `read`. */
  mode?: Mode;
  /**
   * JSON Schema keywords added to the leaf (`minimum`, `maxLength`, ...). Anywhere inside, `{ "@prop": "<pointer>" }`
   * takes a literal prop (a Slider's `max`), mapped through `cases` when it has them, and `{ "@props": "<pointer>" }`
   * collects every literal a pointer with `*`s reaches (a ChoicePicker's option values). A keyword whose value reaches
   * nothing usable is left out.
   */
  constraints?: Record<string, unknown>;
  /** The path holds records with these fields; `container` says how they are held. */
  fields?: FieldRule[];
  /**
   * How the records are held: `one` (the path is one record), `array` (an array of them), or a value type whose
   * schema marks the record's place with `{ "$record": true }` (a page: `{ data: [record], pagination }`).
   * Defaults to `one`.
   */
  container?: TypeRef;
}

/** `metadata.extensions.com_jwcarman_valueSchema` on a catalog component. */
export interface ComponentExtension {
  binds?: Record<string, BindAnnotation>;
  /**
   * A `ChildList` prop whose template repeats over the records of a bound prop, by name: `{ "rowActions": "rows" }`.
   * The template's `path` must be where that prop's records are (`/jobs/data` when `rows` binds a page at `/jobs`).
   */
  templates?: Record<string, string>;
}

/**
 * `metadata.extensions.com_jwcarman_valueSchema` on a catalog function: what the paths its args are bound to hold. An
 * arg's `select`, `cases` and `@prop` pointers read the call's own literal args (`/format`), not the component's props.
 */
export interface FunctionExtension {
  args?: Record<string, BindAnnotation>;
}

/** `metadata.extensions.com_jwcarman_valueSchema` on the catalog itself. */
export interface CatalogExtension {
  version?: string;
  /** Named value types: each a JSON Schema fragment. They extend and override the defaults. */
  types?: Record<string, JsonSchema>;
}

/**
 * The same annotations kept beside a catalog you don't own, keyed by its `catalogId`. A catalog's own annotations win
 * over a sidecar's, prop by prop.
 */
export interface Sidecar extends CatalogExtension {
  catalogId: string;
  components?: Record<string, ComponentExtension>;
  functions?: Record<string, FunctionExtension>;
}

/** An A2UI v1.0 catalog document (the parts this library reads). */
export interface CatalogDocument {
  catalogId: string;
  components: Record<
    string,
    JsonSchema & { metadata?: { extensions?: { com_jwcarman_valueSchema?: ComponentExtension } } }
  >;
  functions?: Record<
    string,
    JsonSchema & { metadata?: { extensions?: { com_jwcarman_valueSchema?: FunctionExtension } } }
  >;
  $defs?: Record<string, JsonSchema>;
  metadata?: { extensions?: { com_jwcarman_valueSchema?: CatalogExtension } };
}

/** One component of a surface, as `updateComponents` sends it. */
export interface SurfaceComponent {
  id: string;
  component: string;
  [prop: string]: unknown;
}

/** What kind of unexpected input a problem is, for code that wants to treat some differently. */
export type ProblemCode =
  /** One path used as two different types. */
  | "conflictingTypes"
  /** A component the catalog doesn't define. */
  | "unknownComponent"
  /** A child id the surface doesn't define. */
  | "missingChild"
  /** A prop the component's catalog schema doesn't declare. */
  | "undeclaredProp"
  /** A binding on a prop the catalog says must be written literally. */
  | "unexpectedBinding"
  /** A relative path, or `@index`, outside a template. */
  | "outsideTemplate"
  /** A path that names nothing (`""` or `"/"`). */
  | "emptyPath"
  /** A function call the catalog doesn't define. */
  | "unknownFunction"
  /** A type reference no value type answers to. */
  | "unknownValueType"
  /** A sidecar for a different catalog. */
  | "sidecarMismatch"
  /** One event name sent with contexts of different keys or types. */
  | "eventContextsDiffer"
  /** A template that repeats over somewhere other than the records it is declared to repeat over. */
  | "templatePathMismatch"
  /** An annotation that says one thing two ways (`when` and `select`). */
  | "invalidAnnotation"
  /** An entry in the components list that isn't an object with a string `id` and a string `component`. */
  | "invalidComponent"
  /** Two components with one id; the last is used. */
  | "duplicateId"
  /** A template that repeats a component inside itself. */
  | "recursiveTemplate"
  /** Components, values or a path nested past the walk's limit (100). */
  | "tooDeep"
  /** A check whose arguments the renderer refuses, so it always fails: a pattern it won't run, a `length` with no bounds. */
  | "invalidCheck"
  /** `__proto__`, `constructor` or `prototype` as a path's key, an event's name or a context's key. */
  | "forbiddenKey"
  /** A formatString template the renderer can't read, or a value it refuses to evaluate. */
  | "invalidExpression";

export interface Problem {
  code: ProblemCode;
  /** The component the problem was found on, when there is one. */
  component?: string;
  path?: string;
  message: string;
}

export interface SurfaceSchema {
  /** What the data model must hold for the surface to render completely: every path it binds. */
  populate: JsonSchema;
  /** What the paths the user edits hold when they act: the inputs' values. */
  submit: JsonSchema;
  /**
   * What each event carries back, by event name: its context, as the renderer resolves it. A name sent from two places
   * with different contexts accepts either; contexts of different keys or types are also an `eventContextsDiffer`
   * problem.
   */
  events: Record<string, JsonSchema>;
  /** Paths whose type nothing pins down (`{}`); an annotation would tighten each. */
  unresolved: string[];
  /** Unexpected input, when `problems` is `"collect"`; empty otherwise, since any problem throws. */
  problems: Problem[];
}

export interface Options {
  /** Annotations for a catalog that has none of its own (or only some). */
  sidecar?: Sidecar;
  /**
   * What to do with unexpected input. `"throw"` (the default) throws a `SurfaceSchemaError` listing every problem
   * the walk found. `"collect"` returns them beside schemas made as well as the input allows, for a caller that
   * decides which matter.
   */
  problems?: "throw" | "collect";
}

/** Thrown when a surface or its catalog holds unexpected input; it lists every problem found, not just the first. */
export class SurfaceSchemaError extends Error {
  readonly problems: Problem[];

  constructor(problems: Problem[]) {
    super(
      `The surface has ${problems.length} problem${problems.length === 1 ? "" : "s"}:\n` +
        problems.map((problem) => `- [${problem.code}] ${problem.message}`).join("\n"),
    );
    this.name = "SurfaceSchemaError";
    this.problems = problems;
  }
}
