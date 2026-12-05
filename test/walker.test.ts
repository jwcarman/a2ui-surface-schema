// The walker's every branch against a catalog built to reach it, with outputs, keys and problem messages checked
// exactly (mutation testing keeps these honest).
import { describe, expect, it } from "vitest";
import { surfaceSchema, type CatalogDocument, type SurfaceComponent } from "../src";

const common = (name: string) => ({ $ref: `common_types.json#/$defs/${name}` });
const fn = (returnType: string, args: Record<string, unknown> = {}) => ({
  type: "object",
  returnType,
  properties: { args: { type: "object", properties: args } },
});

const catalog: CatalogDocument = {
  catalogId: "test",
  components: {
    Column: { type: "object", properties: { children: common("ChildList") } },
    Text: { type: "object", properties: { text: common("DynamicString") } },
    Display: { type: "object", properties: { value: common("DynamicString") } },
    Input: {
      type: "object",
      allOf: [common("Checkable"), { properties: { label: common("DynamicString"), value: common("DynamicString") } }],
    },
    OwnChecks: { type: "object", properties: { value: common("DynamicNumber"), "@checks": { type: "array" } } },
    Frame: { type: "object", properties: { child: common("Child"), header: common("ComponentId") } },
    Button: { type: "object", properties: { action: common("Action") } },
    Literals: {
      type: "object",
      properties: {
        typed: { type: "string" },
        enumed: { enum: ["a"] },
        constant: { const: "a" },
        objecty: { properties: { x: { type: "string" } } },
        listy: { items: { type: "string" } },
        either: { oneOf: [{ type: "string" }] },
        any: { anyOf: [{ type: "string" }] },
        all: { allOf: [{ type: "string" }] },
        local: { $ref: "#/$defs/Mode" },
        foreign: { $ref: "other.json#/$defs/Thing" },
        dangling: { $ref: "#/$defs/Nope" },
        throughList: { $ref: "#/$defs/Mode/enum/0/deeper" },
        inherited: { $ref: "#/$defs/constructor" },
        aliased: { $ref: "#/$defs/Label" },
        loose: { description: "says nothing" },
        mixed: { allOf: [{ enum: [1, 2] }, common("DynamicNumber")] },
        options: {
          type: "array",
          items: { type: "object", properties: { label: common("DynamicString"), value: { type: "string" } } },
        },
      },
    },
  },
  functions: {
    asText: fn("string", { value: common("DynamicString") }),
    asNumber: fn("number"),
    asBoolean: fn("boolean"),
    asArray: fn("array"),
    asObject: fn("object"),
    asOther: fn("validationResult"),
    required: fn("boolean", { value: common("DynamicValue") }),
    regex: fn("boolean", { value: common("DynamicString"), pattern: { type: "string" } }),
    length: fn("boolean", { value: common("DynamicString"), min: { type: "integer" }, max: { type: "integer" } }),
    and: fn("boolean", { values: { type: "array" } }),
    or: fn("boolean", { values: { type: "array" } }),
  },
  $defs: { Mode: { enum: ["x"] }, Label: common("DynamicString") },
};

const run = (components: SurfaceComponent[]) => surfaceSchema(catalog, components, { problems: "collect" });
const text = (id: string, path: string): SurfaceComponent => ({ id, component: "Text", text: { "@path": path } });

describe("visiting", () => {
  it("starts at root, then takes the rest in order", () => {
    const result = run([
      text("b", "/b"),
      { id: "root", component: "Column", children: ["a", "b"] },
      text("a", "/a"),
      text("c", "/c"),
    ]);
    expect(Object.keys(result.populate.properties as object)).toEqual(["a", "b", "c"]);
    const rootless = run([text("b", "/b"), text("a", "/a")]);
    expect(Object.keys(rootless.populate.properties as object)).toEqual(["b", "a"]);
  });

  it("repeats a template's component in each template, but visits a listed component once", () => {
    const result = run([
      {
        id: "root",
        component: "Column",
        children: ["first", "second", "row", "row"],
      },
      { id: "first", component: "Column", children: { path: "/first", componentId: "row" } },
      { id: "second", component: "Column", children: { path: "/second", componentId: "row" } },
      { id: "row", component: "Text", text: { "@path": "name" } },
    ]);
    expect(result.populate.properties).toEqual({
      first: { type: "array", items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
      second: {
        type: "array",
        items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      },
    });
    // Listed at the root too, it isn't read there again (where its relative path would be outside a template).
    expect(result.problems).toEqual([]);
  });

  it("needs a template's list even when its items bind nothing, and skips malformed children", () => {
    const result = run([
      { id: "root", component: "Column", children: { path: "/list", componentId: "blank" } },
      { id: "blank", component: "Column", children: [7, "frame"] },
      { id: "frame", component: "Frame", child: { "@path": "/x" }, header: "head" },
      text("head", "/head"),
      { id: "half", component: "Column", children: { path: "/half" } },
      { id: "other", component: "Column", children: { componentId: "head" } },
      { id: "framed", component: "Frame", child: "missing" },
    ]);
    expect(result.populate).toMatchObject({
      required: ["list", "head"],
      properties: { list: { type: "array", items: { type: "object", properties: {} } }, head: { type: "string" } },
    });
    expect(Object.keys(result.populate.properties as object)).toEqual(["list", "head"]);
    expect(result.problems).toEqual([
      {
        code: "missingChild",
        component: "framed",
        message: 'framed lists the child "missing", which the surface doesn\'t define.',
      },
    ]);
  });

  it("reports unknown components and undeclared props word for word", () => {
    const result = run([
      { id: "root", component: "Widget" },
      { id: "t", component: "Text", text: "hi", colour: "red", toString: "x" },
    ]);
    expect(result.problems).toEqual([
      {
        code: "unknownComponent",
        component: "root",
        message: 'root is a "Widget", which the catalog doesn\'t define.',
      },
      { code: "undeclaredProp", component: "t", message: 't has a "colour", which a Text doesn\'t declare.' },
      { code: "undeclaredProp", component: "t", message: 't has a "toString", which a Text doesn\'t declare.' },
    ]);
  });
});

describe("modes", () => {
  it("writes only a checkable component's value", () => {
    const result = run([
      { id: "shown", component: "Display", value: { "@path": "/shown" } },
      { id: "input", component: "Input", label: { "@path": "/label" }, value: { "@path": "/edited" } },
    ]);
    expect(result.submit).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: { edited: { type: "string" } },
    });
    expect(result.populate.required).toEqual(["shown", "label"]);
    const plain = run([{ id: "other", component: "Display", value: { "@path": "/x" } }]);
    expect(plain.submit.properties).toEqual({});
  });
});

describe("common props", () => {
  it("bind accessibility text and hiding, and take the rest literally", () => {
    const result = run([
      {
        id: "t",
        component: "Text",
        text: "hi",
        "@catalogId": "test",
        "@metadata": { note: 1 },
        "@accessibility": {
          label: { "@path": "/a11y/label" },
          description: { "@path": "/a11y/description" },
          live: "polite",
          hidden: { "@path": "/a11y/hidden" },
          extra: { "@path": "/ignored" },
        },
      },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({
      a11y: {
        type: "object",
        properties: { label: { type: "string" }, description: { type: "string" }, hidden: { type: "boolean" } },
        required: ["label", "description", "hidden"],
      },
    });
  });

  it("refuse a binding where the catalog wants a literal", () => {
    const result = run([
      {
        id: "t",
        component: "Text",
        text: "hi",
        "@catalogId": { "@path": "/id" },
        "@accessibility": { live: { "@call": "asText" } },
      },
    ]);
    expect(result.problems).toEqual([
      {
        code: "unexpectedBinding",
        component: "t",
        message: "t binds a value the catalog says must be written literally.",
      },
      {
        code: "unexpectedBinding",
        component: "t",
        message: "t binds a value the catalog says must be written literally.",
      },
    ]);
  });
});

describe("prop shapes", () => {
  it("take a schema with any shaping keyword literally, and one with none as anything", () => {
    const bound = { "@path": "/x" };
    const literal = [
      "typed",
      "enumed",
      "constant",
      "objecty",
      "listy",
      "either",
      "any",
      "all",
      "local",
      "foreign",
      "dangling",
      "throughList",
      "inherited",
    ];
    const result = run([
      { id: "l", component: "Literals", ...Object.fromEntries(literal.map((name) => [name, bound])) },
    ]);
    expect(result.problems.map((problem) => problem.message)).toEqual(
      literal.map(() => "l binds a value the catalog says must be written literally."),
    );
    const loose = run([
      {
        id: "l",
        component: "Literals",
        loose: { "@path": "/loose" },
        mixed: { "@path": "/mixed" },
        aliased: { "@path": "/aliased" },
      },
    ]);
    expect(loose.problems).toEqual([]);
    expect(loose.populate.properties).toEqual({ loose: {}, mixed: { type: "number" }, aliased: { type: "string" } });
  });

  it("walk bindings inside a literal's declared items and props only", () => {
    const result = run([
      {
        id: "l",
        component: "Literals",
        options: [{ label: { "@path": "/first" }, value: "a", extra: { "@path": "/extra" }, toString: 1 }, "odd"],
        objecty: null,
        listy: { x: { "@path": "/notItems" } },
      },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ first: { type: "string" } });
  });

  it("follow Child and ComponentId to the components they name", () => {
    const keys = (components: SurfaceComponent[]) => Object.keys(run(components).populate.properties as object);
    expect(keys([{ id: "f", component: "Frame", header: "b", child: "a" }, text("a", "/a"), text("b", "/b")])).toEqual([
      "b",
      "a",
    ]);
    expect(keys([{ id: "f", component: "Frame", child: "a", header: "b" }, text("b", "/b"), text("a", "/a")])).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("checks", () => {
  it("read a component's own @checks prop as checks", () => {
    const result = run([
      {
        id: "n",
        component: "OwnChecks",
        value: { "@path": "/n" },
        "@checks": [{ condition: { "@call": "required", args: { value: { "@path": "/n" } } } }],
      },
    ]);
    expect(result.submit).toMatchObject({ required: ["n"] });
  });

  it("ignore malformed rules, unknown checks and unbound targets, and report arguments that can't be read", () => {
    const result = run([
      {
        id: "i",
        component: "Input",
        value: { "@path": "/v" },
        "@checks": [
          "nonsense",
          null,
          { condition: true },
          { condition: { "@call": "regex", args: { value: { "@path": "/v" }, pattern: 5 } } },
          { condition: { "@call": "length", args: { value: "literal", min: 1 } } },
          { condition: { "@call": "length", args: { value: { "@path": "/v" }, max: "9" } } },
          { condition: { "@call": "asBoolean", args: {} } },
          { condition: { "@call": "asText", args: { value: { "@path": "/v" } } } },
          {
            condition: {
              "@call": "or",
              args: { values: [{ "@call": "length", args: { value: { "@path": "/v" }, max: 1 } }] },
            },
          },
          { condition: { "@call": "and", args: { values: 5 } } },
          {
            condition: {
              "@call": "and",
              args: { values: [true, null, { "@call": "length", args: { value: { "@path": "/v" }, min: 2 } }] },
            },
          },
          { condition: { "@call": "and" } },
        ],
      },
      { id: "j", component: "Input", value: { "@path": "/w" }, "@checks": { not: "a list" } },
    ]);
    // Arguments a check can't be read from are problems: a pattern that isn't a string, a bound that isn't a number.
    expect(result.problems).toEqual([
      { code: "invalidCheck", component: "i", message: "i's regex check has a pattern that isn't a string." },
      {
        code: "invalidCheck",
        component: "i",
        message: "i's length check has min and max that aren't whole numbers of 0 or more.",
      },
    ]);
    // An or of one check is that check; an and holds each of its parts.
    expect(result.submit.properties).toEqual({
      v: { type: "string", minLength: 2, maxLength: 1 },
      w: { type: "string" },
    });
    // A check runs only on a value that's there.
    expect(result.submit.required).toEqual(["v"]);
  });

  it("read an optional field's checks, or(not(required(x)), check(x)), as empty or valid", () => {
    const v = { "@path": "/v" };
    const empty = (value: unknown) => ({ "@call": "not", args: { value: { "@call": "required", args: { value } } } });
    const min = (value: unknown, n: number) => ({ "@call": "length", args: { value, min: n } });
    const or = (...values: unknown[]) => ({ condition: { "@call": "or", args: { values } } });
    const result = run([
      { id: "i", component: "Input", value: v, "@checks": [or(empty(v), min(v, 2))] },
      {
        id: "j",
        component: "Input",
        value: { "@path": "/w" },
        "@checks": [or(empty({ "@path": "/other" }), min({ "@path": "/w" }, 3))],
      },
      {
        id: "k",
        component: "Input",
        value: { "@path": "/x" },
        "@checks": [or(min({ "@path": "/x" }, 4), empty({ "@path": "/x" }))],
      },
      {
        id: "l",
        component: "Input",
        value: { "@path": "/y" },
        "@checks": [or(empty({ "@path": "/y" }), min({ "@path": "/y" }, 5), true)],
      },
      {
        id: "m",
        component: "Input",
        value: { "@path": "/z" },
        "@checks": [
          or({ "@call": "not", args: { value: min({ "@path": "/z" }, 1) } }, min({ "@path": "/z" }, 6)),
          or({ "@call": "not", args: { value: true } }, min({ "@path": "/z" }, 7)),
          or({ "@call": "not" }, min({ "@path": "/z" }, 8)),
          or(true, min({ "@path": "/z" }, 9)),
          or(empty({ "@path": "/z" }), true),
          or(empty("literal"), min("literal", 10)),
          or(
            { "@call": "and", args: { value: { "@call": "required", args: { value: { "@path": "/z" } } } } },
            min({ "@path": "/z" }, 11),
          ),
          or({ "@call": "not", args: { value: { "@call": "required" } } }, min({ "@path": "/z" }, 12)),
          or(empty({ "@path": "/z" }), { "@call": "email" }),
          { condition: { "@call": "or", args: { values: "nope" } } },
        ],
      },
    ]);
    const empty_ = { enum: [null, "", []] };
    expect(result.problems).toEqual([]);
    // The field must be there, as the check needs a value to run on: empty, or valid.
    expect(result.submit.properties).toEqual({
      v: { type: "string", anyOf: [empty_, { minLength: 2 }] },
      // A check of another path says nothing of this one.
      w: { type: "string" },
      x: { type: "string", anyOf: [{ minLength: 4 }, empty_] },
      // An or with true in it always holds.
      y: { type: "string" },
      // What can't be read (a call missing its arguments, an and with no values) says nothing.
      z: { type: "string", anyOf: [{ not: { minLength: 1 } }, { minLength: 6 }], minLength: 7 },
    });
    expect(result.submit.required).toEqual(["v", "w", "x", "y", "z"]);
  });

  it("walk a check's other arguments and bind its condition as a boolean or a validation result", () => {
    const result = run([
      {
        id: "i",
        component: "Input",
        value: { "@path": "/v" },
        "@checks": [
          { condition: { "@path": "/ok" } },
          { condition: { "@call": "regex", args: { value: { "@path": "/v" }, pattern: { "@path": "/pattern" } } } },
        ],
      },
    ]);
    expect(result.problems).toEqual([
      {
        code: "unexpectedBinding",
        component: "i",
        message: "i binds a value the catalog says must be written literally.",
      },
    ]);
    const result_ = {
      type: "object",
      properties: { valid: { type: "boolean" }, message: { type: "string" } },
      required: ["valid"],
    };
    expect(result.populate.properties).toEqual({
      v: { type: "string" },
      ok: { anyOf: [{ type: "boolean" }, result_] },
    });
  });
});

describe("events", () => {
  const button = (id: string, action: unknown): SurfaceComponent => ({ id, component: "Button", action });

  it("type each context value by its literal, its function's return or the path it reads", () => {
    const result = run([
      button("b", {
        event: {
          name: "save",
          context: {
            s: { "@call": "asText", args: { value: { "@path": "/arg" } } },
            n: { "@call": "asNumber" },
            t: { "@call": "asBoolean" },
            a: { "@call": "asArray" },
            o: { "@call": "asObject" },
            v: { "@call": "asOther" },
            u: { "@call": "toString" },
            l: "literal",
            p: { "@path": "/arg" },
          },
        },
      }),
    ]);
    expect(result.events.save).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        s: { type: "string" },
        n: { type: "number" },
        t: { type: "boolean" },
        a: { type: "array" },
        o: { type: "object" },
        v: {},
        u: {},
        l: { const: "literal" },
        p: { type: "string" },
      },
      // A call or a path with nothing to give is left out; only the literal is always there.
      required: ["l"],
      additionalProperties: false,
    });
    expect(result.problems).toEqual([
      { code: "unknownFunction", component: "b", message: 'b calls "toString", which the catalog doesn\'t define.' },
    ]);
  });

  it("send one schema for repeats, anyOf for differences, and none required for an empty context", () => {
    const result = run([
      button("a", { event: { name: "go", context: { x: 1 } } }),
      button("b", { event: { name: "go", context: { x: 1 } } }),
      button("c", { event: { name: "go", context: { x: 2 } } }),
      button("d", { event: { name: "ping" } }),
      button("e", { event: { name: "list", context: ["x"] } }),
      button("f", { event: { name: 5 } }),
      button("g", { event: null }),
      button("h", null),
      button("i", { event: { name: "rel", context: { r: { "@path": "relative" }, e: { "@path": "/" } } } }),
    ]);
    expect(result.events.go).toMatchObject({
      anyOf: [{ properties: { x: { const: 1 } } }, { properties: { x: { const: 2 } } }],
    });
    expect((result.events.go as { anyOf: unknown[] }).anyOf).toHaveLength(2);
    expect(result.events.ping).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {},
      additionalProperties: false,
    });
    expect(result.events.list).toMatchObject({ properties: {} });
    expect(result.events.rel).toMatchObject({ properties: {} });
    expect(Object.keys(result.events)).toEqual(["go", "ping", "list", "rel"]);
    expect(result.problems).toEqual([
      {
        code: "outsideTemplate",
        component: "i",
        path: "relative",
        message: 'i reads "relative", a relative path outside a template; write it as "/relative".',
      },
      { code: "emptyPath", component: "i", path: "/", message: 'i binds "/", which names nothing.' },
    ]);
  });

  it("walk an action's function call", () => {
    const result = run([button("b", { functionCall: { "@call": "asText", args: { value: { "@path": "/arg" } } } })]);
    expect(result.populate.properties).toEqual({ arg: { type: "string" } });
    expect(result.events).toEqual({});
  });

  it("type @index as an item index, and its arguments as numbers, only inside a template", () => {
    const result = run([
      { id: "root", component: "Column", children: { path: "/rows", componentId: "row" } },
      button("row", {
        event: { name: "pick", context: { at: { "@call": "@index", args: { offset: { "@path": "/offset" } } } } },
      }),
      button("loose", { event: { name: "loose", context: { at: { "@call": "@index" } } } }),
    ]);
    expect(result.events.pick).toMatchObject({ properties: { at: { type: "integer", minimum: 0 } } });
    expect(result.populate.properties).toMatchObject({ offset: { type: "number" } });
    expect(result.submit.properties).toEqual({});
    expect(result.problems).toEqual([
      { code: "outsideTemplate", component: "loose", message: "loose calls @index outside a template." },
    ]);
  });

  it("walk an undeclared argument as anything", () => {
    const result = run([
      button("b", {
        functionCall: { "@call": "asNumber", args: { extra: { "@path": "/extra" }, toString: { "@path": "/t" } } },
      }),
    ]);
    expect(result.populate.properties).toEqual({ extra: {}, t: {} });
    expect(result.unresolved).toEqual(["/extra", "/t"]);
    expect(result.submit.properties).toEqual({});
  });
});

const annotatedCatalog = (extra: Record<string, unknown> = {}): CatalogDocument => ({
  catalogId: "annotated",
  metadata: { extensions: { com_jwcarman_valueSchema: { types: { code: { type: "string", pattern: "^[A-Z]+$" } } } } },
  components: {
    Plain: { type: "object", properties: { value: common("DynamicValue") }, metadata: {} },
    Bare: { type: "object", properties: { value: common("DynamicValue") }, metadata: { extensions: {} } },
    Picked: {
      type: "object",
      properties: { value: common("DynamicValue"), kind: {}, toString: common("DynamicValue") },
      metadata: {
        extensions: {
          com_jwcarman_valueSchema: {
            binds: {
              value: {
                select: "/kind",
                cases: { "1": "integer", true: "boolean", text: "text", code: "code" },
                default: "date",
              },
              toString: { select: "/kind" },
            },
          },
        },
      },
    },
    Editor: {
      type: "object",
      properties: { value: common("DynamicValue"), min: {}, max: {}, step: {} },
      metadata: {
        extensions: {
          com_jwcarman_valueSchema: {
            binds: {
              value: {
                type: "number",
                mode: "write",
                constraints: {
                  minimum: { "@prop": "/min" },
                  maximum: { "@prop": "/max" },
                  multipleOf: { "@prop": "/step" },
                  exclusiveMinimum: { "@prop": 5 },
                  format: "plain",
                },
              },
            },
          },
        },
      },
    },
    Form: {
      type: "object",
      properties: { record: common("DynamicValue"), fields: {}, container: {} },
      metadata: {
        extensions: {
          com_jwcarman_valueSchema: {
            binds: {
              record: {
                mode: "write",
                fields: [
                  { name: "/fields/*/name", type: "text" },
                  { name: "/fields/*/optional", optional: true, type: "integer" },
                  { name: "/fields/*/maybe", optional: false, nullable: true, type: "text" },
                ],
              },
            },
          },
        },
      },
    },
    ...extra,
  },
});

describe("annotations", () => {
  const run = (components: SurfaceComponent[], extra?: Record<string, unknown>) =>
    surfaceSchema(annotatedCatalog(extra), components, { problems: "collect" });
  const typeAt = (result: ReturnType<typeof run>, key: string) =>
    (result.populate.properties as Record<string, unknown>)[key];

  it("leave components without a valueSchema extension to inference", () => {
    const result = run([
      { id: "p", component: "Plain", value: { "@path": "/p" } },
      { id: "b", component: "Bare", value: { "@path": "/b" } },
    ]);
    expect(result.unresolved).toEqual(["/p", "/b"]);
  });

  it("ignore the old, unprefixed valueSchema key", () => {
    const result = run([{ id: "o", component: "Old", value: { "@path": "/o" } }], {
      Old: {
        type: "object",
        properties: { value: common("DynamicValue") },
        metadata: { extensions: { valueSchema: { binds: { value: { type: "number" } } } } },
      },
    });
    expect(result.unresolved).toEqual(["/o"]);
  });

  it("pick a case by a string, number or boolean prop, else the default", () => {
    const pick = (kind: unknown) =>
      typeAt(run([{ id: "s", component: "Picked", kind, value: { "@path": "/v" } }]), "v");
    expect(pick(1)).toEqual({ type: "integer" });
    expect(run([{ id: "s", component: "Picked", kind: 1, value: { "@path": "/v" } }]).submit.properties).toEqual({});
    expect(pick(true)).toEqual({ type: "boolean" });
    expect(pick("text")).toEqual({ type: "string" });
    expect(pick("code")).toEqual({ type: "string", pattern: "^[A-Z]+$" });
    expect(pick({ toString: "text" })).toEqual({ type: "string", format: "date" });
    expect(pick(null)).toEqual({ type: "string", format: "date" });
    expect(pick(undefined)).toEqual({ type: "string", format: "date" });
    expect(pick("other")).toEqual({ type: "string", format: "date" });
    expect(typeAt(run([{ id: "s", component: "Picked", kind: "text", toString: { "@path": "/t" } }]), "t")).toEqual({});
  });

  it("ignore a literal where a binding was annotated, and walk a call there", () => {
    expect(run([{ id: "s", component: "Picked", kind: 1, value: 5 }]).problems).toEqual([]);
    const called = run([{ id: "s", component: "Picked", value: { "@call": "nothing" } }]);
    expect(called.problems).toEqual([
      { code: "unknownFunction", component: "s", message: 's calls "nothing", which the catalog doesn\'t define.' },
    ]);
  });

  it("write a write-mode value without needing it, constrained by literal props only", () => {
    const result = run([
      {
        id: "e",
        component: "Editor",
        value: { "@path": "/n" },
        min: 1,
        max: { "@path": "/max" },
        step: { "@call": "x" },
      },
    ]);
    expect(result.populate).toMatchObject({
      properties: { n: { type: "number", minimum: 1, exclusiveMinimum: { "@prop": 5 }, format: "plain" } },
    });
    expect(result.populate.required).toEqual(["max"]);
    // In the order the annotation's constraints give them.
    expect(Object.keys((result.populate.properties as Record<string, object | undefined>).n ?? {})).toEqual([
      "type",
      "minimum",
      "exclusiveMinimum",
      "format",
    ]);
    const bare = run([{ id: "e", component: "Editor", value: { "@path": "/n" } }]);
    expect(Object.keys((bare.populate.properties as Record<string, object | undefined>).n ?? {})).toEqual([
      "type",
      "exclusiveMinimum",
      "format",
    ]);
    expect(result.submit.properties).toEqual({
      n: { type: "number", minimum: 1, exclusiveMinimum: { "@prop": 5 }, format: "plain" },
    });
  });

  it("type a record's fields, sending each field not marked optional", () => {
    const result = run([
      {
        id: "f",
        component: "Form",
        record: { "@path": "/r" },
        fields: [{ name: "a" }, { optional: "b" }, { maybe: "c" }, { name: 7 }],
      },
    ]);
    expect(result.submit.properties).toEqual({
      r: {
        type: "object",
        properties: { a: { type: "string" }, b: { type: "integer" }, c: { type: ["string", "null"] } },
        required: ["a", "c"],
      },
    });
    expect(result.submit.required).toEqual(["r"]);
    expect(result.populate.required).toBeUndefined();
  });

  it("need a shown record's fields, except those marked optional", () => {
    const shown = {
      type: "object",
      properties: { record: common("DynamicValue"), fields: {} },
      metadata: {
        extensions: {
          com_jwcarman_valueSchema: {
            binds: {
              record: {
                container: { type: "object", properties: { data: { $record: true }, total: { type: "integer" } } },
                fields: [
                  { name: "/fields/*/name", type: "text" },
                  { name: "/fields/*/optional", optional: true, type: "text" },
                ],
              },
            },
          },
        },
      },
    };
    const result = run(
      [
        { id: "s", component: "Shown", record: { "@path": "/r" }, fields: [{ name: "a" }, { optional: "b" }] },
        { id: "t", component: "Plain", value: { "@path": "/r/total/deeper" } },
      ],
      { Shown: shown },
    );
    expect(result.populate.properties).toMatchObject({ r: { properties: { data: { required: ["a"] } } } });
    expect(result.submit.properties).toEqual({});
    expect(result.problems).toEqual([
      {
        code: "conflictingTypes",
        path: "/r/total",
        message: '/r/total is used as {"type":"integer"} (s.record) and as an object (t); keeping the first.',
      },
    ]);
  });

  it("hold a record in a container type's own structure", () => {
    const form = (container: unknown) => ({
      type: "object",
      properties: { record: common("DynamicValue"), fields: {} },
      metadata: {
        extensions: {
          com_jwcarman_valueSchema: { binds: { record: { container, fields: [{ name: "/fields/*", type: "text" }] } } },
        },
      },
    });
    const containers = {
      Listed: form({ type: "array", items: { $record: true } }),
      Odd: form({ type: "array", items: true }),
      Untyped: form({ items: { $record: true } }),
      Shapeless: form({ type: "object" }),
      Loose: form({ properties: { x: { type: "string" } } }),
      Paged: form({
        type: "object",
        properties: { data: { $record: true }, total: { type: "integer" }, cursor: { type: "string" } },
        required: ["data", "total"],
      }),
      Unrequired: form({ type: "object", properties: { data: { $record: true } }, required: "data" }),
      UntypedMap: form({ additionalProperties: { $record: true } }),
    };
    const result = run(
      Object.keys(containers).map((name) => ({
        id: name,
        component: name,
        record: { "@path": `/${name}` },
        fields: ["a"],
      })),
      containers,
    );
    const record = { type: "object", properties: { a: { type: "string" } }, required: ["a"] };
    expect(result.populate.properties).toEqual({
      Listed: { type: "array", items: record },
      Odd: { type: "array", items: true },
      Untyped: { items: { $record: true } },
      Shapeless: { type: "object" },
      Loose: { properties: { x: { type: "string" } } },
      Paged: {
        type: "object",
        properties: { data: record, total: { type: "integer" }, cursor: { type: "string" } },
        required: ["data", "total"],
      },
      Unrequired: { type: "object", properties: { data: record } },
      UntypedMap: { additionalProperties: { $record: true } },
    });
    expect(result.populate.required).toEqual(Object.keys(containers));
  });

  it("report the source of each conflicting use as component.prop", () => {
    const result = run([
      { id: "a", component: "Picked", kind: 1, value: { "@path": "/v" } },
      { id: "b", component: "Picked", kind: true, value: { "@path": "/v" } },
    ]);
    expect(result.problems).toEqual([
      {
        code: "conflictingTypes",
        path: "/v",
        message: '/v is used as {"type":"integer"} (a.value) and as {"type":"boolean"} (b.value); keeping the first.',
      },
    ]);
  });

  it("report a sidecar for another catalog, and an unknown value type", () => {
    const result = surfaceSchema(
      annotatedCatalog(),
      [{ id: "s", component: "Picked", kind: "x", value: { "@path": "/v" } }],
      { problems: "collect", sidecar: { catalogId: "other", components: {} } },
    );
    expect(result.problems).toEqual([
      { code: "sidecarMismatch", message: "The sidecar is for other, not annotated; it was not used." },
    ]);
    const unknown = surfaceSchema(
      { catalogId: "c", metadata: { extensions: {} }, components: annotatedCatalog().components },
      [{ id: "s", component: "Picked", kind: "code", value: { "@path": "/v" } }],
      { problems: "collect" },
    );
    expect(unknown.problems).toEqual([{ code: "unknownValueType", message: 'No value type is named "code".' }]);
    const noMetadata = surfaceSchema({ catalogId: "c", metadata: {}, components: annotatedCatalog().components }, [
      { id: "s", component: "Picked", kind: "text", value: { "@path": "/v" } },
    ]);
    expect(noMetadata.problems).toEqual([]);
  });
});

describe("either of several dynamic types", () => {
  const either = (...branches: unknown[]): CatalogDocument => ({
    catalogId: "either",
    components: { Stat: { type: "object", properties: { value: { anyOf: branches } } } },
  });
  const typed = (...branches: unknown[]) =>
    surfaceSchema(either(...branches), [{ id: "s", component: "Stat", value: { "@path": "/v" } }]).populate.properties;

  it("binds a path holding any of them", () => {
    expect(typed(common("DynamicString"), common("DynamicNumber"))).toEqual({ v: { type: ["string", "number"] } });
    expect(typed(common("DynamicString"), common("DynamicString"))).toEqual({ v: { type: "string" } });
    expect(typed(common("DynamicString"), common("DynamicValue"))).toEqual({ v: {} });
    expect(typed(common("DynamicNumber"), common("DynamicStringList"))).toEqual({
      v: { anyOf: [{ type: "number" }, { type: "array", items: { type: "string" } }] },
    });
  });
});

describe("maps and select fallbacks", () => {
  const chart: CatalogDocument = {
    catalogId: "charts",
    metadata: {
      extensions: {
        com_jwcarman_valueSchema: { types: { byId: { type: "object", additionalProperties: { $record: true } } } },
      },
    },
    components: {
      Chart: {
        type: "object",
        properties: { data: common("DynamicValue"), series: {}, format: {} },
        metadata: {
          extensions: {
            com_jwcarman_valueSchema: {
              binds: {
                data: {
                  container: "byId",
                  fields: [
                    {
                      name: "/series/*/key",
                      select: ["/series/*/format", "/format"],
                      cases: { money: "integer", date: "date", constructor: "boolean" },
                      default: "text",
                    },
                  ],
                },
              },
            },
          },
        },
      },
      Text: { type: "object", properties: { text: common("DynamicString") } },
    },
  };
  const run = (components: SurfaceComponent[]) => surfaceSchema(chart, components, { problems: "collect" });

  it("holds records in a map by id, and takes each field's format from its record, else the component's", () => {
    const result = run([
      {
        id: "c",
        component: "Chart",
        data: { "@path": "/sales" },
        format: "money",
        series: [
          { key: "amount" },
          { key: "on", format: "date" },
          { key: "label", format: "plain" },
          { key: "odd", format: "constructor" },
        ],
      },
    ]);
    expect(result.populate.properties).toEqual({
      sales: {
        type: "object",
        additionalProperties: {
          type: "object",
          properties: {
            amount: { type: "integer" },
            on: { type: "string", format: "date" },
            label: { type: "string" },
            odd: { type: "boolean" },
          },
          required: ["amount", "on", "label", "odd"],
        },
      },
    });
    expect(result.problems).toEqual([]);
  });

  it("keeps the first select's value even when no case matches, and ignores inherited case names", () => {
    const result = run([
      {
        id: "c",
        component: "Chart",
        data: { "@path": "/s" },
        format: "money",
        series: [{ key: "x", format: "toString" }],
      },
    ]);
    expect(result.populate.properties).toMatchObject({
      s: { additionalProperties: { properties: { x: { type: "string" } } } },
    });
  });

  it("types a map's items by paths to its entries, and reports a map used as an array", () => {
    const result = run([
      { id: "c", component: "Chart", data: { "@path": "/s" }, series: [] },
      { id: "t", component: "Text", text: { "@path": "/s/0/x" } },
      { id: "u", component: "Text", text: { "@path": "/m/0/x" } },
      { id: "list", component: "Chart", data: { "@path": "/m" }, series: [{ key: "x", format: "money" }] },
    ]);
    expect(result.problems).toEqual([
      {
        code: "conflictingTypes",
        path: "/m/*/x",
        message: '/m/*/x is used as {"type":"string"} (u) and as {"type":"integer"} (list.data); keeping the first.',
      },
    ]);
    expect(result.populate.properties).toMatchObject({
      s: { type: "object", additionalProperties: { type: "object", properties: { x: { type: "string" } } } },
    });
    const mapFirst = run([
      { id: "list", component: "Chart", data: { "@path": "/m" }, series: [{ key: "x", format: "money" }] },
      { id: "u", component: "Text", text: { "@path": "/m/0/x" } },
    ]);
    expect(mapFirst.problems).toEqual([
      {
        code: "conflictingTypes",
        path: "/m/*/x",
        message: '/m/*/x is used as {"type":"integer"} (list.data) and as {"type":"string"} (u); keeping the first.',
      },
    ]);
    const conflict = surfaceSchema(
      {
        ...chart,
        components: { ...chart.components, Column: { type: "object", properties: { children: common("ChildList") } } },
      },
      [
        { id: "c", component: "Chart", data: { "@path": "/s" }, series: [] },
        { id: "col", component: "Column", children: { path: "/s", componentId: "t" } },
        { id: "t", component: "Text", text: { "@path": "x" } },
      ],
      { problems: "collect" },
    );
    expect(conflict.problems.map((problem) => problem.message)).toEqual([
      // Once per path, however many uses conflict.
      "/s is used as a map (c.data) and as an array (col); keeping the first.",
    ]);
    const arrayFirst = surfaceSchema(
      {
        ...chart,
        components: { ...chart.components, Column: { type: "object", properties: { children: common("ChildList") } } },
      },
      [
        { id: "col", component: "Column", children: { path: "/s", componentId: "t" } },
        { id: "t", component: "Text", text: { "@path": "x" } },
        { id: "c", component: "Chart", data: { "@path": "/s" }, series: [] },
      ],
      { problems: "collect" },
    );
    expect(arrayFirst.problems.map((problem) => problem.message)).toEqual([
      "/s is used as an array (col, t) and as a map (c.data); keeping the first.",
    ]);
  });

  it("types a map's items by paths to entries named by any key, the map read first or last", () => {
    const entries = { type: "object", properties: { x: { type: "string" } } };
    const entriesFirst = run([
      { id: "t", component: "Text", text: { "@path": "/s/abc/x" } },
      { id: "c", component: "Chart", data: { "@path": "/s" }, series: [] },
    ]);
    expect(entriesFirst.problems).toEqual([]);
    expect(entriesFirst.populate.properties).toEqual({ s: { type: "object", additionalProperties: entries } });
    const mapFirst = run([
      { id: "c", component: "Chart", data: { "@path": "/s" }, series: [] },
      { id: "t", component: "Text", text: { "@path": "/s/abc/x" } },
    ]);
    expect(mapFirst.problems).toEqual([]);
    expect(mapFirst.populate.properties).toEqual({ s: { type: "object", additionalProperties: entries } });
    const money = { id: "list", component: "Chart", data: { "@path": "/m" }, series: [{ key: "x", format: "money" }] };
    const entry = { id: "u", component: "Text", text: { "@path": "/m/abc/x" } };
    expect(run([entry, money]).problems.map((problem) => problem.message)).toEqual([
      '/m/*/x is used as {"type":"string"} (u) and as {"type":"integer"} (list.data); keeping the first.',
    ]);
    expect(run([money, entry]).problems.map((problem) => problem.message)).toEqual([
      '/m/*/x is used as {"type":"integer"} (list.data) and as {"type":"string"} (u); keeping the first.',
    ]);
  });

  it("stays a map when every use only indexes it, and isn't one once a use repeats over it", () => {
    const indexed = run([
      { id: "a", component: "Text", text: { "@path": "/s/0/x" } },
      { id: "b", component: "Text", text: { "@path": "/s/1/x" } },
      { id: "c", component: "Chart", data: { "@path": "/s" }, series: [] },
    ]);
    expect(indexed.problems).toEqual([]);
    expect(indexed.populate.properties).toEqual({
      s: { type: "object", additionalProperties: { type: "object", properties: { x: { type: "string" } } } },
    });
    const repeated = surfaceSchema(
      {
        ...chart,
        components: { ...chart.components, Column: { type: "object", properties: { children: common("ChildList") } } },
      },
      [
        { id: "a", component: "Text", text: { "@path": "/s/0/x" } },
        { id: "col", component: "Column", children: { path: "/s", componentId: "t" } },
        { id: "t", component: "Text", text: { "@path": "x" } },
        { id: "c", component: "Chart", data: { "@path": "/s" }, series: [] },
      ],
      { problems: "collect" },
    );
    expect(repeated.problems.map((problem) => problem.message)).toEqual([
      "/s is used as an array (a, col, t) and as a map (c.data); keeping the first.",
    ]);
  });

  it("types an event's context reading one of a map's entries as its record", () => {
    const result = surfaceSchema(
      {
        ...chart,
        components: { ...chart.components, Button: { type: "object", properties: { action: common("Action") } } },
      },
      [
        { id: "c", component: "Chart", data: { "@path": "/s" }, series: [{ key: "x" }] },
        { id: "go", component: "Button", action: { event: { name: "go", context: { e: { "@path": "/s/abc" } } } } },
      ],
      { problems: "collect" },
    );
    expect(result.problems).toEqual([]);
    expect((result.events.go as { properties: object }).properties).toEqual({
      e: { type: "object", properties: { x: { type: "string" } } },
    });
  });
});
