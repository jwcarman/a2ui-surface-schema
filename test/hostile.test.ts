// A surface the agent wrote is untrusted: whatever it holds comes back as problems, never as a crash, a hang or a
// schema looser than the surface. Outputs and messages are checked exactly (mutation testing keeps these honest).
import { describe, expect, it } from "vitest";
import { BASIC_CATALOG_SIDECAR, surfaceSchema, type CatalogDocument, type SurfaceComponent } from "../src";
import basic from "../node_modules/@a2ui/web_core/src/v1_0/schemas/catalogs/basic/catalog.json";

const catalog = basic as unknown as CatalogDocument;
const derive = (components: unknown[]) =>
  surfaceSchema(catalog, components as SurfaceComponent[], { problems: "collect" });
const text = (id: string, path: string): SurfaceComponent => ({ id, component: "Text", text: { "@path": path } });

describe("malformed components", () => {
  it("are problems, each named by its place in the list", () => {
    const result = derive([null, { id: 7, component: "Text" }, { id: "x" }, "root", text("root", "/shown")]);
    expect(result.problems).toEqual(
      [0, 1, 2, 3].map((index) => ({
        code: "invalidComponent",
        message: `components[${index}] isn't a component: it needs a string "id" and a string "component".`,
      })),
    );
    expect(result.populate.properties).toEqual({ shown: { type: "string" } });
  });

  it("defined twice are a problem, and the last definition is the one walked", () => {
    const result = derive([
      { id: "root", component: "Column", children: ["a"] },
      text("a", "/first"),
      text("a", "/second"),
      text("a", "/third"),
    ]);
    expect(result.problems).toEqual([
      { code: "duplicateId", component: "a", message: `"a" is defined more than once; the last definition is used.` },
    ]);
    expect(result.populate.properties).toEqual({ third: { type: "string" } });
  });
});

describe("components the root doesn't reach", () => {
  it("are walked after it, a template's component inside its template", () => {
    const result = derive([
      text("root", "/shown"),
      text("row", "name"),
      { id: "list", component: "List", children: { componentId: "row", path: "/rows" } },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({
      shown: { type: "string" },
      rows: {
        type: "array",
        items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      },
    });
  });

  it("are walked at the top when the template that repeats them is never walked", () => {
    const result = derive([
      text("root", "/shown"),
      text("row", "/name"),
      { id: "list", component: "Chart", children: { componentId: "row", path: "/rows" } },
    ]);
    expect(result.problems.map((problem) => problem.code)).toEqual(["unknownComponent"]);
    expect(result.populate.properties).toEqual({ shown: { type: "string" }, name: { type: "string" } });
  });

  it("keep ids apart, whatever characters they hold", () => {
    const result = derive([
      { id: "root", component: "Column", children: ["a\u0000b", "b"] },
      text("a\u0000b", "/joined"),
      text("b", "/b"),
    ]);
    expect(result.populate.properties).toEqual({ joined: { type: "string" }, b: { type: "string" } });
  });
});

describe("recursion", () => {
  it("of a template inside itself is a problem, not a crash", () => {
    const result = derive([
      { id: "root", component: "List", children: { componentId: "row", path: "/items" } },
      { id: "row", component: "List", children: { componentId: "row", path: "kids" } },
    ]);
    expect(result.problems).toEqual([
      {
        code: "recursiveTemplate",
        component: "row",
        message: `row repeats "row" inside itself, which never ends; a recursive template can't be typed.`,
      },
    ]);
    // The template's own list is typed before the recursion is found.
    expect(result.populate.properties).toEqual({
      items: {
        type: "array",
        items: {
          type: "object",
          properties: { kids: { type: "array", items: { type: "object", properties: {} } } },
          required: ["kids"],
        },
      },
    });
  });

  it("through another component is the same problem", () => {
    const result = derive([
      { id: "root", component: "List", children: { componentId: "a", path: "/items" } },
      { id: "a", component: "Card", child: "b" },
      { id: "b", component: "List", children: { componentId: "a", path: "kids" } },
    ]);
    expect(result.problems.map((problem) => [problem.code, problem.component])).toEqual([["recursiveTemplate", "b"]]);
  });

  it("allows one component repeated by two templates side by side", () => {
    const result = derive([
      { id: "root", component: "Column", children: ["left", "right"] },
      { id: "left", component: "List", children: { componentId: "row", path: "/left" } },
      { id: "right", component: "List", children: { componentId: "row", path: "/right" } },
      text("row", "name"),
    ]);
    expect(result.problems).toEqual([]);
    expect(Object.keys(result.populate.properties as object)).toEqual(["left", "right"]);
  });

  it("of a component that holds itself, inside a template, is walked once", () => {
    const result = derive([
      { id: "root", component: "List", children: { componentId: "row", path: "/items" } },
      { id: "row", component: "Column", children: ["row", "name"] },
      text("name", "name"),
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({
      items: {
        type: "array",
        items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      },
    });
  });
});

describe("depth", () => {
  const chain = (length: number): SurfaceComponent[] => [
    ...Array.from({ length }, (_, index) => ({
      id: index === 0 ? "root" : `c${index}`,
      component: "Card",
      child: `c${index + 1}`,
    })),
    text(`c${length}`, "/deepest"),
  ];

  it("of components is read to 100 levels", () => {
    const result = derive(chain(99));
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ deepest: { type: "string" } });
  });

  // What's below the limit is walked from the top afterwards, as any component the root doesn't reach is.
  it("past 100 levels is a problem, reported once", () => {
    const result = derive(chain(3000));
    expect(result.problems).toEqual([
      {
        code: "tooDeep",
        component: "c100",
        message: "c100 is nested more than 100 levels deep; the walk goes no deeper there.",
      },
    ]);
    expect(result.populate.properties).toEqual({ deepest: { type: "string" } });
  });

  it("of checks nested in and is bounded too", () => {
    let condition: unknown = { "@call": "required", args: { value: { "@path": "/v" } } };
    for (let index = 0; index < 5000; index += 1) condition = { "@call": "and", args: { values: [condition] } };
    const result = derive([
      {
        id: "root",
        component: "TextField",
        label: "v",
        value: { "@path": "/v" },
        "@checks": [{ condition, message: "m" }],
      },
    ]);
    expect(result.problems.map((problem) => problem.code)).toEqual(["tooDeep"]);
  });

  it("of a path is read to 100 keys", () => {
    const keys = Array.from({ length: 100 }, (_, index) => `k${index}`);
    const result = derive([text("root", `/${keys.join("/")}`)]);
    expect(result.problems).toEqual([]);
  });

  it("past 100 keys is a problem", () => {
    const path = "/a".repeat(5000);
    const result = derive([text("root", path)]);
    expect(result.problems).toEqual([
      {
        code: "tooDeep",
        component: "root",
        path,
        message: `root binds a path more than 100 keys deep, which isn't read.`,
      },
    ]);
    expect(result.populate.properties).toEqual({});
  });
});

describe("checks", () => {
  const checked = (condition: object) =>
    derive([
      {
        id: "root",
        component: "TextField",
        label: "v",
        value: { "@path": "/v" },
        "@checks": [{ condition, message: "m" }],
      },
    ]);
  const v = { "@path": "/v" };

  it("refuse a pattern that isn't a regular expression, and leave it out", () => {
    const result = checked({ "@call": "regex", args: { value: v, pattern: "(" } });
    expect(result.problems).toEqual([
      {
        code: "invalidCheck",
        component: "root",
        message: `root's regex check has a pattern that isn't a regular expression: "(".`,
      },
    ]);
    expect(result.submit.properties).toEqual({ v: { type: "string" } });
  });

  it("refuse a pattern longer than 256 characters, as the renderer does", () => {
    expect(checked({ "@call": "regex", args: { value: v, pattern: "a".repeat(256) } }).problems).toEqual([]);
    expect(checked({ "@call": "regex", args: { value: v, pattern: "a".repeat(257) } }).problems).toEqual([
      {
        code: "invalidCheck",
        component: "root",
        message: "root's regex check has a pattern longer than 256 characters.",
      },
    ]);
  });

  it("cap a pattern's value at 4096 characters, as the renderer does", () => {
    expect(checked({ "@call": "regex", args: { value: v, pattern: "^[a-z]+$" } }).submit.properties).toEqual({
      v: { type: "string", pattern: "^[a-z]+$", maxLength: 4096 },
    });
  });

  it("read a pattern with the u flag, as the renderer does", () => {
    expect(checked({ "@call": "regex", args: { value: v, pattern: String.raw`\p{L}` } }).problems).toEqual([]);
    expect(checked({ "@call": "regex", args: { value: v, pattern: String.raw`\-` } }).problems).toHaveLength(1);
  });

  it("refuse a length that isn't a whole number of 0 or more", () => {
    for (const args of [{ min: -1 }, { max: 1.5 }, { min: 1, max: -2 }, { max: "9" }, { min: null }]) {
      const result = checked({ "@call": "length", args: { value: v, ...args } });
      expect(result.problems).toEqual([
        {
          code: "invalidCheck",
          component: "root",
          message: "root's length check has min and max that aren't whole numbers of 0 or more.",
        },
      ]);
      expect(result.submit.properties).toEqual({ v: { type: "string" } });
    }
  });

  it("measure a length by the type the catalog gives the value", () => {
    expect(checked({ "@call": "length", args: { value: v, min: 0, max: 3 } }).submit.properties).toEqual({
      v: { type: "string", minLength: 0, maxLength: 3 },
    });
  });

  it("make required turn away null, an empty string and an empty list, as the renderer does", () => {
    const result = checked({ "@call": "required", args: { value: v } });
    expect(result.submit).toMatchObject({
      properties: { v: { type: "string", not: { enum: [null, "", []] } } },
      required: ["v"],
    });
  });
});

// A catalog whose checks take any value and bound arguments, as a catalog may declare them.
describe("checks a catalog declares loosely", () => {
  const dynamic = (name: string) => ({ $ref: `common_types.json#/$defs/${name}` });
  const loose = {
    catalogId: "loose",
    components: {
      Field: { type: "object", properties: { value: dynamic("DynamicValue"), "@checks": { type: "array" } } },
      Choices: { type: "object", properties: { value: dynamic("DynamicStringList"), "@checks": { type: "array" } } },
    },
    functions: {
      length: {
        type: "object",
        properties: {
          args: {
            type: "object",
            properties: {
              value: dynamic("DynamicValue"),
              min: dynamic("DynamicNumber"),
              max: dynamic("DynamicNumber"),
            },
          },
        },
      },
      regex: {
        type: "object",
        properties: {
          args: { type: "object", properties: { value: dynamic("DynamicValue"), pattern: dynamic("DynamicString") } },
        },
      },
    },
  } as unknown as CatalogDocument;
  const field = (name: string, args: object, component = "Field") =>
    surfaceSchema(
      loose,
      [
        {
          id: "root",
          component,
          value: { "@path": "/v" },
          "@checks": [{ condition: { "@call": name, args: { value: { "@path": "/v" }, ...args } }, message: "m" }],
        },
      ],
      { problems: "collect" },
    );

  it("measure a value nothing types as a string or a list, as the renderer does", () => {
    const result = field("length", { min: 1, max: 3 });
    expect(result.problems).toEqual([]);
    expect(result.submit.properties).toEqual({ v: { minLength: 1, minItems: 1, maxLength: 3, maxItems: 3 } });
  });

  it("measure a list by its items alone", () => {
    const result = field("length", { min: 1, max: 3 }, "Choices");
    expect(result.problems).toEqual([]);
    expect(result.submit.properties).toEqual({
      v: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 3 },
    });
  });

  it("take a bound pattern or length as nothing to constrain", () => {
    const bound = { "@path": "/rule" };
    const pattern = field("regex", { pattern: bound });
    expect(pattern.problems).toEqual([]);
    expect((pattern.submit.properties as Record<string, unknown>).v).toEqual({});
    const length = field("length", { min: bound, max: 3 });
    expect(length.problems).toEqual([]);
    expect((length.submit.properties as Record<string, unknown>).v).toEqual({ maxLength: 3, maxItems: 3 });
    const most = field("length", { min: 1, max: bound });
    expect(most.problems).toEqual([]);
    expect((most.submit.properties as Record<string, unknown>).v).toEqual({ minLength: 1, minItems: 1 });
  });
});

describe("keys the renderer refuses", () => {
  it("in a path are a problem, and the path isn't read", () => {
    const result = derive([
      { id: "root", component: "Column", children: ["a", "b", "c"] },
      text("a", "/__proto__/x"),
      text("b", "/user/constructor"),
      text("c", "/prototype"),
    ]);
    expect(result.problems).toEqual([
      {
        code: "forbiddenKey",
        component: "a",
        path: "/__proto__/x",
        message: `a binds "/__proto__/x", whose key "__proto__" the renderer refuses.`,
      },
      {
        code: "forbiddenKey",
        component: "b",
        path: "/user/constructor",
        message: `b binds "/user/constructor", whose key "constructor" the renderer refuses.`,
      },
      {
        code: "forbiddenKey",
        component: "c",
        path: "/prototype",
        message: `c binds "/prototype", whose key "prototype" the renderer refuses.`,
      },
    ]);
    expect(result.populate.properties).toEqual({});
    expect(Object.getPrototypeOf(result.populate.properties)).toBe(Object.prototype);
  });

  it("as an event's name or a context's key are a problem, and left out", () => {
    const button = (id: string, event: object) => ({ id, component: "Button", child: "label", action: { event } });
    const result = derive([
      { id: "root", component: "Column", children: ["a", "b"] },
      { id: "label", component: "Text", text: "Go" },
      button("a", { name: "__proto__", context: {} }),
      button("b", { name: "go", context: JSON.parse('{"__proto__": 1, "kept": 2}') }),
    ]);
    expect(result.problems).toEqual([
      {
        code: "forbiddenKey",
        component: "a",
        message: `a sends an event named "__proto__", which can't be used as a key.`,
      },
      {
        code: "forbiddenKey",
        component: "b",
        message: `b's "go" event carries "__proto__", which can't be used as a key.`,
      },
    ]);
    expect(Object.keys(result.events)).toEqual(["go"]);
    expect(result.events.go).toMatchObject({ properties: { kept: { const: 2 } }, required: ["kept"] });
  });
});

describe("a record field the surface names", () => {
  const grid = {
    catalogId: "grid",
    components: {
      Grid: {
        type: "object",
        properties: { rows: { $ref: "common_types.json#/$defs/DynamicValue" }, columns: { type: "array" } },
        metadata: {
          extensions: {
            com_jwcarman_valueSchema: {
              binds: { rows: { container: "array", fields: [{ name: "/columns/*", default: "text" }] } },
            },
          },
        },
      },
    },
  } as unknown as CatalogDocument;

  it("named as a key the renderer refuses is a problem, and left out", () => {
    const result = surfaceSchema(
      grid,
      [{ id: "root", component: "Grid", rows: { "@path": "/rows" }, columns: ["name", "__proto__"] }],
      { problems: "collect" },
    );
    expect(result.problems).toEqual([
      {
        code: "forbiddenKey",
        component: "root",
        message: `root.rows names a field "__proto__", which can't be used as a key.`,
      },
    ]);
    expect(result.populate.properties).toEqual({
      rows: {
        type: "array",
        items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      },
    });
  });
});

describe("an index in a path", () => {
  it("reads a list, whose other items needn't have what that one shows", () => {
    const result = derive([
      { id: "root", component: "Column", children: ["a", "b"] },
      text("a", "/items/0/name"),
      text("b", "/grid/12/2"),
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({
      items: { type: "array", items: { type: "object", properties: { name: { type: "string" } } } },
      grid: { type: "array", items: { type: "array", items: { type: "string" } } },
    });
    expect(result.populate.required).toEqual(["items", "grid"]);
  });

  it("is the list a template repeats over, whose items need what the template shows", () => {
    const result = derive([
      { id: "root", component: "Column", children: ["first", "list"] },
      text("first", "/items/0/name"),
      { id: "list", component: "List", children: { componentId: "row", path: "/items" } },
      text("row", "name"),
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({
      items: {
        type: "array",
        items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      },
    });
  });

  it("read by an event's context is typed as the list's items", () => {
    const result = derive([
      { id: "root", component: "Column", children: ["first", "go"] },
      { id: "first", component: "Text", text: { "@path": "/items/0" } },
      { id: "label", component: "Text", text: "Go" },
      {
        id: "go",
        component: "Button",
        child: "label",
        action: { event: { name: "go", context: { f: { "@path": "/items/0" } } } },
      },
    ]);
    expect((result.events.go as { properties: object }).properties).toEqual({ f: { type: "string" } });
  });

  it("is a list, not an object, whichever is read first", () => {
    const indexFirst = derive([
      { id: "root", component: "Column", children: ["a", "b"] },
      text("a", "/items/0/name"),
      text("b", "/items/name"),
    ]);
    expect(indexFirst.problems.map((problem) => problem.message)).toEqual([
      "/items is used as an array (a) and as an object (b); keeping the first.",
    ]);
    const objectFirst = derive([
      { id: "root", component: "Column", children: ["a", "b"] },
      text("a", "/items/name"),
      text("b", "/items/0/name"),
    ]);
    expect(objectFirst.problems.map((problem) => problem.message)).toEqual([
      "/items is used as an object (a) and as an array (b); keeping the first.",
    ]);
    const repeatedFirst = derive([
      { id: "root", component: "Column", children: ["list", "b"] },
      { id: "list", component: "List", children: { componentId: "row", path: "/items" } },
      text("row", "name"),
      text("b", "/items/name"),
    ]);
    expect(repeatedFirst.problems.map((problem) => problem.message)).toEqual([
      "/items is used as an array (list, row) and as an object (b); keeping the first.",
    ]);
  });

  it("isn't a key that only looks like one", () => {
    const result = derive([text("root", "/codes/007/x")]);
    expect(result.populate.properties).toEqual({
      codes: {
        type: "object",
        properties: { "007": { type: "object", properties: { x: { type: "string" } }, required: ["x"] } },
        required: ["007"],
      },
    });
  });
});

describe("a large surface", () => {
  // Every use of the walk and the merge is linear: 20,000 components took about 10 seconds when it wasn't.
  it("derives in time that grows with its size", () => {
    const texts = Array.from({ length: 20_000 }, (_, index) => text(`t${index}`, `/p${index}`));
    const started = performance.now();
    const result = derive([{ id: "root", component: "Column", children: texts.map((t) => t.id) }, ...texts]);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(Object.keys(result.populate.properties as object)).toHaveLength(20_000);
  });
});

describe("a template over a list of plain values", () => {
  it("binds the item itself with an empty path or a dot, as the renderer reads them", () => {
    const result = derive([
      { id: "root", component: "Column", children: ["tags", "names"] },
      { id: "tags", component: "List", children: { componentId: "tag", path: "/tags" } },
      text("tag", ""),
      { id: "names", component: "List", children: { componentId: "name", path: "/names" } },
      text("name", "."),
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({
      tags: { type: "array", items: { type: "string" } },
      names: { type: "array", items: { type: "string" } },
    });
  });

  it("can't also read fields of its items", () => {
    const result = derive([
      { id: "root", component: "List", children: { componentId: "row", path: "/rows" } },
      { id: "row", component: "Column", children: ["self", "field"] },
      text("self", "."),
      text("field", "name"),
    ]);
    expect(result.problems.map((problem) => [problem.code, problem.path])).toEqual([["conflictingTypes", "/rows/*"]]);
  });
});

describe("the schemas returned", () => {
  it("share nothing with the next call's", () => {
    const list = [{ id: "root", component: "ChoicePicker", options: [], value: { "@path": "/v" } }];
    const first = derive(list).populate.properties as { v: { items: { type: string } } };
    first.v.items.type = "changed";
    expect(derive(list).populate.properties).toEqual({ v: { type: "array", items: { type: "string" } } });
  });
});

describe("a value with a type, constraints and checks, each with an allOf", () => {
  it("keeps every allOf", () => {
    const result = surfaceSchema(
      catalog,
      [
        { id: "root", component: "Column", children: ["picker", "shown"] },
        {
          id: "picker",
          component: "DateTimeInput",
          label: "when",
          value: { "@path": "/n" },
          "@checks": ["^2", "5$"].map((pattern) => ({
            condition: { "@call": "regex", args: { value: { "@path": "/n" }, pattern } },
            message: "m",
          })),
        },
        {
          id: "shown",
          component: "Text",
          text: { "@call": "formatDate", args: { value: { "@path": "/n" }, format: "d" } },
        },
      ],
      { sidecar: BASIC_CATALOG_SIDECAR, problems: "collect" },
    );
    expect(result.problems).toEqual([]);
    const n = (result.submit.properties as { n: { allOf: unknown[] } }).n;
    expect(n).toMatchObject({ pattern: "^2", maxLength: 4096 });
    expect(n.allOf).toHaveLength(3);
    expect(n.allOf[2]).toEqual({ pattern: "5$" });
  });
});
