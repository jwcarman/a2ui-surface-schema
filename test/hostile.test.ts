// A surface the agent wrote is untrusted: whatever it holds comes back as problems, never as a crash, a hang or a
// schema looser than the surface. Outputs and messages are checked exactly (mutation testing keeps these honest).
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { BASIC_CATALOG_SIDECAR, surfaceSchema, type CatalogDocument, type SurfaceComponent } from "../src";
import { LIMITS } from "../src/surfaceSchema";
import { parseTimestamp } from "../node_modules/@a2ui/web_core/src/common/basic_functions.js";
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
        message: `root's regex check has a pattern the renderer doesn't read (Unclosed group): "(".`,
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

  it("refuse a pattern outside the renderer's dialect, or one that could take exponential time", () => {
    expect(checked({ "@call": "regex", args: { value: v, pattern: String.raw`[\-]\u{1F600}` } }).problems).toEqual([]);
    for (const pattern of [String.raw`\p{L}`, String.raw`(a)\1`, "(?<n>a)", "(?<=a)b", "^(a+)+$", "(a|ab)*", "a*a*"]) {
      const result = checked({ "@call": "regex", args: { value: v, pattern } });
      expect(
        result.problems.map((problem) => problem.code),
        pattern,
      ).toEqual(["invalidCheck"]);
      expect(result.submit.properties, pattern).toEqual({ v: { type: "string" } });
    }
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

  it("measure only a string, as the renderer does", () => {
    const result = field("length", { min: 1, max: 3 });
    expect(result.problems).toEqual([]);
    expect(result.submit.properties).toEqual({ v: { type: "string", minLength: 1, maxLength: 3 } });
  });

  it("never pass a list, as the renderer's length check takes only a string", () => {
    const result = field("length", { min: 1, max: 3 }, "Choices");
    expect(result.problems).toEqual([]);
    expect(result.submit.properties).toEqual({
      v: { type: "array", items: { type: "string" }, minLength: 1, maxLength: 3, allOf: [{ type: "string" }] },
    });
  });

  it("take a bound pattern or length as nothing to constrain", () => {
    const bound = { "@path": "/rule" };
    const pattern = field("regex", { pattern: bound });
    expect(pattern.problems).toEqual([]);
    expect((pattern.submit.properties as Record<string, unknown>).v).toEqual({ type: "string" });
    const length = field("length", { min: bound, max: 3 });
    expect(length.problems).toEqual([]);
    expect((length.submit.properties as Record<string, unknown>).v).toEqual({ type: "string", maxLength: 3 });
    const most = field("length", { min: 1, max: bound });
    expect(most.problems).toEqual([]);
    expect((most.submit.properties as Record<string, unknown>).v).toEqual({ type: "string", minLength: 1 });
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
      button("b", { name: "go", context: JSON.parse('{"__proto__": 1, "kept": 2}') as unknown }),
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

  it("into a list a picker holds reads its items, as does a template over it", () => {
    const picker = {
      id: "picker",
      component: "ChoicePicker",
      value: { "@path": "/tags" },
      options: [{ label: "A", value: "a" }],
    };
    const strings = { type: "array", items: { type: "string" } };
    for (const components of [
      [picker, text("first", "/tags/0")],
      [text("first", "/tags/0"), picker],
      [picker, { id: "list", component: "List", children: { componentId: "tag", path: "/tags" } }, text("tag", "")],
      [{ id: "list", component: "List", children: { componentId: "tag", path: "/tags" } }, text("tag", ""), picker],
      [
        picker,
        { id: "list", component: "List", children: { componentId: "icon", path: "/tags" } },
        { id: "icon", component: "Icon", name: "star" },
      ],
    ]) {
      const result = derive([
        { id: "root", component: "Column", children: components.map((c) => c.id) },
        ...components,
      ]);
      expect(result.problems).toEqual([]);
      expect(result.populate.properties).toEqual({ tags: strings });
    }
  });

  it("into a list a picker holds can't read fields of its items", () => {
    const result = derive([
      { id: "root", component: "Column", children: ["picker", "first"] },
      { id: "picker", component: "ChoicePicker", value: { "@path": "/tags" }, options: [] },
      text("first", "/tags/0/name"),
    ]);
    expect(result.problems.map((problem) => problem.message)).toEqual([
      '/tags/* is used as {"type":"string"} (picker) and as an object (first); keeping the first.',
    ]);
    // Read first, the fields are kept, and the conflict is still reported once.
    const fieldsFirst = derive([
      { id: "root", component: "Column", children: ["first", "picker"] },
      text("first", "/tags/0/name"),
      { id: "picker", component: "ChoicePicker", value: { "@path": "/tags" }, options: [] },
    ]);
    expect(fieldsFirst.problems.map((problem) => problem.message)).toEqual([
      '/tags/* is used as an object (first) and as {"type":"string"} (picker); keeping the first.',
    ]);
    expect(fieldsFirst.populate.properties).toEqual({
      tags: { type: "array", items: { type: "object", properties: { name: { type: "string" } } } },
    });
    // Every picker that holds the list is named.
    const twoPickers = derive([
      { id: "root", component: "Column", children: ["p1", "p2", "first"] },
      { id: "p1", component: "ChoicePicker", value: { "@path": "/tags" }, options: [] },
      { id: "p2", component: "ChoicePicker", value: { "@path": "/tags" }, options: [] },
      text("first", "/tags/0/name"),
    ]);
    expect(twoPickers.problems.map((problem) => problem.message)).toEqual([
      '/tags/* is used as {"type":"string"} (p1, p2) and as an object (first); keeping the first.',
    ]);
  });

  it("held by a picker isn't an object, whichever is read first", () => {
    const picker = { id: "picker", component: "ChoicePicker", value: { "@path": "/tags" }, options: [] };
    const list = '{"type":"array","items":{"type":"string"}}';
    const messages = (components: SurfaceComponent[]) =>
      derive([{ id: "root", component: "Column", children: components.map((c) => c.id) }, ...components]).problems.map(
        (problem) => problem.message,
      );
    expect(messages([text("first", "/tags/name"), picker])).toEqual([
      `/tags is used as an object (first) and as ${list} (picker); keeping the first.`,
    ]);
    expect(messages([picker, text("first", "/tags/name")])).toEqual([
      `/tags is used as ${list} (picker) and as an object (first); keeping the first.`,
    ]);
  });

  it("an annotation types as a list without saying its items reads them as their own uses type them", () => {
    for (const type of [{ type: "array" }, { type: "array", items: true }, { type: "array", items: null }]) {
      const result = surfaceSchema(
        catalog,
        [
          { id: "root", component: "Column", children: ["a", "b"] },
          text("a", "/tags"),
          { id: "b", component: "TextField", label: "B", value: { "@path": "/tags/0" } },
        ],
        {
          sidecar: { catalogId: catalog.catalogId, components: { Text: { binds: { text: { type } } } } },
          problems: "collect",
        },
      );
      expect(result.problems).toEqual([]);
      expect(result.populate.properties).toEqual({ tags: { type: "array", items: { type: "string" } } });
    }
  });

  it("an annotation types as a list keeps the rest of its type when its items are read", () => {
    const type = { type: "array", items: { type: "string" }, minItems: 1 };
    const result = surfaceSchema(
      catalog,
      [
        { id: "root", component: "Column", children: ["a", "b"] },
        text("a", "/tags"),
        { id: "b", component: "TextField", label: "B", value: { "@path": "/tags/0" } },
      ],
      {
        sidecar: { catalogId: catalog.catalogId, components: { Text: { binds: { text: { type } } } } },
        problems: "collect",
      },
    );
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ tags: type });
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

describe("a date the basic catalog's sidecar types, as formatDate reads it", () => {
  const validate = (() => {
    const result = surfaceSchema(
      catalog,
      [
        {
          id: "root",
          component: "Text",
          text: { "@call": "formatDate", args: { value: { "@path": "/when" }, format: "d" } },
        },
      ],
      { sidecar: BASIC_CATALOG_SIDECAR, problems: "collect" },
    );
    return new Ajv2020({ strict: false }).compile((result.populate.properties as { when: object }).when);
  })();

  it.each([
    "2025-12-15",
    "2025-12-15T10:15",
    "2025-12-15T10:15:00",
    "2025-12-15 10:15:00",
    "2025-12-15T10:15:00.123456Z",
    "2025-12-15T10:15:00+05:30",
    "2025-12-15T10:15:00+0530",
    "2025-12-15T23:59:59-08:00",
    "+002025-12-15",
    "-002025-12-15T10:15",
    "2024-02-29",
    "2025-04-30",
  ])("takes %j, which formatDate reads", (value) => {
    expect(parseTimestamp(value)).not.toBeNull();
    expect(validate(value)).toBe(true);
  });

  it("takes an empty string, which formatDate shows as nothing", () => {
    expect(validate("")).toBe(true);
  });

  it.each([
    "2025-12-15+05:30",
    "2025-12-15T24:00",
    "2025-12-15T10:60",
    "2025-13-01",
    "2025-02-30",
    "2025-04-31",
    "0000-01-01",
    "-12025-12-15",
    "12/15/2025",
    "today",
  ])("refuses %j, which formatDate can't read", (value) => {
    expect(parseTimestamp(value)).toBeNull();
    expect(validate(value)).toBe(false);
  });
});

describe("an odd catalog or sidecar", () => {
  const collect = (odd: unknown, components: unknown[], options = {}) =>
    surfaceSchema(odd as CatalogDocument, components as SurfaceComponent[], { problems: "collect", ...options });

  it("leaves out a sidecar that isn't one, and the pieces of one it can't read", () => {
    expect(collect(catalog, [text("root", "/a")], { sidecar: null }).problems).toEqual([
      { code: "invalidAnnotation", message: "The sidecar isn't used: it isn't an object with a string \"catalogId\"." },
    ]);
    const odd = { ...BASIC_CATALOG_SIDECAR, components: { Text: { binds: { text: { type: 5 } } } } };
    const result = collect(catalog, [text("root", "/a")], { sidecar: odd });
    expect(result.problems).toEqual([
      {
        code: "invalidAnnotation",
        message: "The sidecar's components.Text.binds.text isn't used: its type isn't a type.",
      },
    ]);
    // The catalog's own type stands.
    expect(result.populate.properties).toEqual({ a: { type: "string" } });
  });

  it("leaves out a component's own annotation it can't read, once however often the component is used", () => {
    const own = {
      catalogId: "c",
      components: {
        X: {
          type: "object",
          properties: { v: { $ref: "common_types.json#/$defs/DynamicString" } },
          metadata: { extensions: { com_jwcarman_valueSchema: { binds: { v: { mode: "edit" } } } } },
        },
      },
    };
    const result = collect(own, [
      { id: "root", component: "X", v: { "@path": "/a" } },
      { id: "again", component: "X", v: { "@path": "/b" } },
    ]);
    expect(result.problems).toEqual([
      {
        code: "invalidAnnotation",
        message: "X's annotation binds.v isn't used: its mode isn't read, write or readWrite.",
      },
    ]);
  });

  it("reads a catalog without components as defining none", () => {
    expect(collect({ catalogId: "c", components: null }, [{ id: "root", component: "X" }]).problems).toEqual([
      { code: "unknownComponent", component: "root", message: 'root is a "X", which the catalog doesn\'t define.' },
    ]);
  });

  it("reads a component defined as something other than a schema as undefined", () => {
    for (const definition of [null, 5, "X", []]) {
      expect(
        collect({ catalogId: "c", components: { X: definition } }, [{ id: "root", component: "X" }]).problems,
      ).toEqual([
        { code: "unknownComponent", component: "root", message: 'root is a "X", which the catalog doesn\'t define.' },
      ]);
    }
  });

  it("reads a part or a function that isn't a schema as declaring nothing", () => {
    const odd = {
      catalogId: "c",
      components: { X: { properties: null, allOf: [null, 5, { properties: { v: null } }] } },
      functions: { f: null },
    };
    const result = collect(odd, [{ id: "root", component: "X", v: { "@call": "f", args: {}, returnType: "string" } }]);
    expect(result.problems).toEqual([
      { code: "unknownFunction", component: "root", message: 'root calls "f", which the catalog doesn\'t define.' },
    ]);
  });

  it("reads a branch of a literal's union that isn't a schema as declaring nothing", () => {
    const odd = {
      catalogId: "c",
      components: {
        X: {
          properties: {
            option: {
              anyOf: [
                null,
                { type: "object", properties: { label: { $ref: "common_types.json#/$defs/DynamicString" } } },
              ],
            },
          },
        },
      },
    };
    const result = collect(odd, [{ id: "root", component: "X", option: { label: { "@path": "/label" } } }]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ label: { type: "string" } });
  });

  it("reads a prop's default only for a pointer to the prop itself, whatever the prop is named", () => {
    const odd = {
      catalogId: "c",
      components: {
        X: {
          properties: { undefined: { type: "string", default: "money" } },
          metadata: {
            extensions: {
              com_jwcarman_valueSchema: {
                binds: { v: { select: "/undefined/deeper", cases: { money: "number" }, default: "text" } },
              },
            },
          },
        },
      },
    };
    const result = collect(odd, [{ id: "root", component: "X", v: { "@path": "/v" } }]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ v: { type: "string" } });
  });

  it("reads a part that isn't a schema as giving no defaults to an annotated prop", () => {
    const odd = {
      catalogId: "c",
      components: {
        X: {
          allOf: [null, { properties: { v: { default: 1 } } }],
          metadata: { extensions: { com_jwcarman_valueSchema: { binds: { v: { type: "number" } } } } },
        },
      },
    };
    const result = collect(odd, [{ id: "root", component: "X", v: { "@path": "/v" } }]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ v: { type: "number" } });
  });

  it("reads a reference that leads back to itself as allowing anything", () => {
    const cyclic = {
      catalogId: "c",
      components: {
        X: { allOf: [{ $ref: "#/$defs/Self" }, { type: "object", properties: { v: { $ref: "#/$defs/Loop" } } }] },
      },
      $defs: { Self: { $ref: "#/$defs/Self" }, Loop: { anyOf: [{ $ref: "#/$defs/Loop" }, { $ref: "#/$defs/Self" }] } },
    };
    const result = collect(cyclic, [{ id: "root", component: "X", v: { "@path": "/a" } }]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ a: {} });
  });
});

describe("an annotation without a mode", () => {
  it("leaves an input's value edited, as it is without an annotation", () => {
    const sidecar = { catalogId: catalog.catalogId, components: { TextField: { binds: { value: { type: "text" } } } } };
    const components = [
      { id: "root", component: "Column", children: ["name", "shown"] },
      { id: "name", component: "TextField", label: "Name", value: { "@path": "/name" } },
      { id: "shown", component: "Text", text: { "@path": "/title" } },
    ];
    const annotated = surfaceSchema(catalog, components, { sidecar, problems: "collect" });
    expect(annotated.submit.properties).toEqual({ name: { type: "string" } });
    expect(annotated).toEqual(surfaceSchema(catalog, components, { problems: "collect" }));
  });

  it("is read when it says read, even on an input's value", () => {
    const sidecar = {
      catalogId: catalog.catalogId,
      components: { TextField: { binds: { value: { type: "text", mode: "read" as const } } } },
    };
    const result = surfaceSchema(
      catalog,
      [{ id: "root", component: "TextField", label: "Name", value: { "@path": "/name" } }],
      { sidecar, problems: "collect" },
    );
    expect(result.populate.required).toEqual(["name"]);
    expect(result.submit.properties).toEqual({});
  });

  it("on one function says nothing of another", () => {
    const fn = (extension?: object) => ({
      type: "object",
      returnType: "string",
      properties: {
        args: { type: "object", properties: { value: { $ref: "common_types.json#/$defs/DynamicValue" } } },
      },
      ...(extension === undefined ? {} : { metadata: { extensions: { com_jwcarman_valueSchema: extension } } }),
    });
    const functions = {
      f: fn({ args: { value: { type: "number" } } }),
      g: fn(),
    };
    const result = surfaceSchema(
      { ...catalog, functions },
      [
        { id: "root", component: "Column", children: ["a", "b"] },
        { id: "a", component: "Text", text: { "@call": "f", args: { value: { "@path": "/n" } } } },
        { id: "b", component: "Text", text: { "@call": "g", args: { value: { "@path": "/x" } } } },
      ],
      { problems: "collect" },
    );
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ n: { type: "number" }, x: {} });
  });

  it("leaves any other prop, or a function's arg, read", () => {
    const sidecar = {
      catalogId: catalog.catalogId,
      components: { TextField: { binds: { label: { type: "text" } } } },
      functions: { formatNumber: { args: { value: { type: "number" } } } },
    };
    const result = surfaceSchema(
      catalog,
      [
        { id: "root", component: "Column", children: ["name", "count"] },
        { id: "name", component: "TextField", label: { "@path": "/label" }, value: { "@path": "/name" } },
        { id: "count", component: "Text", text: { "@call": "formatNumber", args: { value: { "@path": "/n" } } } },
      ],
      { sidecar, problems: "collect" },
    );
    expect(result.problems).toEqual([]);
    expect(result.populate.required).toEqual(["label", "n"]);
    expect(result.submit.properties).toEqual({ name: { type: "string" } });
  });
});

describe("a path's keys, as the renderer reads them", () => {
  it("reads a literal * as a key, not as an array's items", () => {
    const result = derive([text("root", "/a/*/b")]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({
      a: {
        type: "object",
        properties: { "*": { type: "object", properties: { b: { type: "string" } }, required: ["b"] } },
        required: ["*"],
      },
    });
  });

  it("keeps a template's escaped keys whole in the paths it reads", () => {
    const result = derive([
      { id: "root", component: "List", children: { componentId: "row", path: "/a~1b/~0c" } },
      text("row", "x"),
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({
      "a/b": {
        type: "object",
        properties: {
          "~c": {
            type: "array",
            items: { type: "object", properties: { x: { type: "string" } }, required: ["x"] },
          },
        },
        required: ["~c"],
      },
    });
  });
});

describe("a combined date and time picker's value, as the renderer writes it", () => {
  const validate = (() => {
    const result = surfaceSchema(
      catalog,
      [{ id: "root", component: "DateTimeInput", value: { "@path": "/when" }, enableDate: true, enableTime: true }],
      { sidecar: BASIC_CATALOG_SIDECAR, problems: "collect" },
    );
    return new Ajv2020({ strict: false }).compile((result.submit.properties as { when: object }).when);
  })();

  it.each([
    "2025-12-15T10:15",
    "2025-12-15T10:15:00",
    "2025-12-15T00:00:00",
    "",
    "T10:15:00",
    "2025-12-15T:00",
    "T:00",
  ])("takes %j, which it writes as the date or the time is picked or cleared", (value) => {
    expect(validate(value)).toBe(true);
  });

  it.each(["2025-12-15", "10:15", "T", "2025-12-15T", "T:01", "garbage"])(
    "refuses %j, which it never writes",
    (value) => {
      expect(validate(value)).toBe(false);
    },
  );
});

describe("work a surface can make", () => {
  it("is bounded when templates branch into the same components, and the cut is reported", () => {
    // Each level repeats the next over two paths, doubling the places it's walked: 2^40 if nothing stopped it.
    const levels = 40;
    const components: unknown[] = [];
    for (let level = 0; level < levels; level += 1) {
      const id = level === 0 ? "root" : `c${level}`;
      components.push({ id, component: "Column", children: [`a${level}`, `b${level}`] });
      const under = level === 0 ? "/" : "";
      components.push({
        id: `a${level}`,
        component: "List",
        children: { componentId: `c${level + 1}`, path: `${under}a` },
      });
      components.push({
        id: `b${level}`,
        component: "List",
        children: { componentId: `c${level + 1}`, path: `${under}b` },
      });
    }
    components.push(text(`c${levels}`, "leaf"));
    // The limit is 100,000; a lower one reaches the cut without walking that far.
    expect(LIMITS.visits).toBe(100_000);
    LIMITS.visits = 1000;
    try {
      const result = derive(components);
      expect(result.problems.filter((problem) => problem.code === "tooDeep")).toEqual([
        {
          code: "tooDeep",
          message: "The surface's templates repeat its components more than 1000 times in all; the walk stops there.",
        },
      ]);
    } finally {
      LIMITS.visits = 100_000;
    }
  });

  it("walks a surface of exactly the limit's visits whole", () => {
    const components = [{ id: "root", component: "Column", children: ["a", "b"] }, text("a", "/a"), text("b", "/b")];
    LIMITS.visits = 3;
    try {
      expect(derive(components).problems).toEqual([]);
      LIMITS.visits = 2;
      expect(derive(components).problems).toEqual([
        {
          code: "tooDeep",
          message: "The surface's templates repeat its components more than 2 times in all; the walk stops there.",
        },
      ]);
    } finally {
      LIMITS.visits = 100_000;
    }
  });

  it("names a conflicting path once, and at most a few of its uses", () => {
    const components = [];
    for (let i = 0; i < 2000; i += 1) components.push(text(`s${i}`, "/x"));
    for (let i = 0; i < 2000; i += 1) {
      components.push({ id: `b${i}`, component: "CheckBox", label: "B", value: { "@path": "/x" } });
    }
    const result = derive([{ id: "root", component: "Column", children: components.map((c) => c.id) }, ...components]);
    expect(result.problems).toEqual([
      {
        code: "conflictingTypes",
        path: "/x",
        message:
          '/x is used as {"type":"string"} (s0, s1, s2, s3, s4 and 1995 more) and as {"type":"boolean"} (b0); keeping the first.',
      },
    ]);
    // Five are all named; a conflict at another path is its own.
    const five = [0, 1, 2, 3, 4].map((i) => text(`s${i}`, "/x"));
    const boxes = ["/x", "/y"].map((path, i) => ({
      id: `b${i}`,
      component: "CheckBox",
      label: "B",
      value: { "@path": path },
    }));
    const others = [...five, text("y", "/y"), ...boxes];
    expect(
      derive([{ id: "root", component: "Column", children: others.map((c) => c.id) }, ...others]).problems,
    ).toEqual([
      {
        code: "conflictingTypes",
        path: "/x",
        message:
          '/x is used as {"type":"string"} (s0, s1, s2, s3, s4) and as {"type":"boolean"} (b0); keeping the first.',
      },
      {
        code: "conflictingTypes",
        path: "/y",
        message: '/y is used as {"type":"string"} (y) and as {"type":"boolean"} (b1); keeping the first.',
      },
    ]);
  });

  it("refuses a components list that isn't a list, instead of crashing", () => {
    for (const components of [undefined, null, {}, "root"]) {
      expect(derive(components as unknown[]).problems).toEqual([
        { code: "invalidComponent", message: "The components aren't a list." },
      ]);
    }
  });

  it("is linear in the contexts one event is sent with", () => {
    const buttons = [];
    for (let i = 0; i < 8000; i += 1) {
      buttons.push({
        id: `b${i}`,
        component: "Button",
        child: "label",
        action: { event: { name: "pick", context: { id: i } } },
      });
    }
    const started = performance.now();
    const result = derive([
      { id: "root", component: "Column", children: buttons.map((b) => b.id) },
      { id: "label", component: "Text", text: "Pick" },
      ...buttons,
    ]);
    expect(performance.now() - started).toBeLessThan(2000);
    expect((result.events.pick as { anyOf: unknown[] }).anyOf).toHaveLength(8000);
  });
});

describe("an event's context, as the renderer resolves it", () => {
  const send = (context: unknown, extra: object = {}) =>
    derive([
      { id: "root", component: "Column", children: ["name", "go"] },
      { id: "name", component: "TextField", label: "Name", value: { "@path": "/name" } },
      { id: "label", component: "Text", text: "Go" },
      { id: "go", component: "Button", child: "label", action: { event: { name: "go", context, ...extra } } },
    ]);

  it("resolves the paths inside a literal object or array, and sends a missing one in an array as null", () => {
    const result = send({ nested: { deep: { "@path": "/id" }, kept: 1 }, list: [{ "@path": "/id" }, "x"] });
    expect(result.problems).toEqual([]);
    expect(result.events.go).toMatchObject({
      properties: {
        nested: {
          type: "object",
          properties: { deep: {}, kept: { const: 1 } },
          required: ["kept"],
          additionalProperties: false,
        },
        list: { type: "array", prefixItems: [{}, { const: "x" }], items: false, minItems: 2 },
      },
      required: ["nested", "list"],
    });
    // Only a context reads it, so it needn't be supplied: the renderer sends what's there.
    expect(result.populate.properties).toMatchObject({ id: {} });
    expect(result.populate.required).toBeUndefined();
    const validate = new Ajv2020({ strict: false }).compile(result.events.go as object);
    expect(validate({ nested: { deep: 7, kept: 1 }, list: [7, "x"] })).toBe(true);
    expect(validate({ nested: { kept: 1 }, list: [null, "x"] })).toBe(true);
    expect(validate({ nested: { deep: { "@path": "/id" }, kept: 1 }, list: [7, "x"] })).toBe(true);
    expect(validate({ nested: { kept: 1 }, list: [7] })).toBe(false);
  });

  it("types a missing path in an array as itself or null", () => {
    const result = send({ list: [{ "@path": "/name" }] });
    expect(result.events.go).toMatchObject({
      properties: { list: { prefixItems: [{ anyOf: [{ type: "string" }, { type: "null" }] }] } },
    });
  });

  it("unescapes a key that starts with @@, and refuses one with a single @ the renderer doesn't know", () => {
    const escaped = send({ wrapped: { "@@type": "card", id: { "@path": "/id" } } });
    expect(escaped.problems).toEqual([]);
    expect(escaped.events.go).toMatchObject({
      properties: { wrapped: { properties: { "@type": { const: "card" }, id: {} }, required: ["@type"] } },
    });
    const refused = send({ wrapped: { "@type": "card" }, kept: 1 });
    expect(refused.problems).toEqual([
      {
        code: "invalidExpression",
        component: "go",
        message: `go sends a value with the key "@type", which the renderer refuses; write "@@type" for a key that starts with @.`,
      },
    ]);
    expect(refused.events.go).toMatchObject({ properties: { kept: { const: 1 } } });
  });

  it("sends a literal with no paths inside as it is, however it's written", () => {
    expect(send({ plain: { a: [1, { b: null }] } }).events.go).toMatchObject({
      properties: { plain: { const: { a: [1, { b: null }] } } },
    });
  });

  it("reports a literal nested past the walk's limit instead of crashing", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 5000; i += 1) deep = [deep];
    const result = send({ deep, kept: 1 });
    expect(result.problems).toEqual([
      {
        code: "tooDeep",
        component: "go",
        message: "go sends a value nested more than 100 levels deep, which isn't typed.",
      },
    ]);
    expect(result.events.go).toMatchObject({
      properties: { deep: {}, kept: { const: 1 } },
      required: ["deep", "kept"],
    });
  });

  it("refuses an event with no name, as the renderer does", () => {
    const result = derive([
      { id: "label", component: "Text", text: "Go" },
      { id: "root", component: "Button", child: "label", action: { event: { name: "" } } },
    ]);
    expect(result.problems).toEqual([
      {
        code: "invalidExpression",
        component: "root",
        message: "root sends an event with no name, which the renderer refuses.",
      },
    ]);
    expect(result.events).toEqual({});
  });

  it("types the text a userMessage reads, which may be missing", () => {
    const result = send({}, { userMessage: { "@path": "/message" } });
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toMatchObject({ message: { type: "string" } });
    expect(result.populate.required).toBeUndefined();
    // It names its component in a conflict, and a call it makes is walked like any other.
    expect(send({}, { userMessage: { "@path": "/name/first" } }).problems.map((problem) => problem.message)).toEqual([
      '/name is used as {"type":"string"} (name) and as an object (go); keeping the first.',
    ]);
    const called = send({}, { userMessage: { "@call": "formatString", args: { value: "Hi ${/who}" } } });
    expect(called.problems).toEqual([]);
    expect(called.populate.properties).toMatchObject({ who: {} });
  });
});

describe("a check, as the renderer runs it", () => {
  const field = (condition: unknown) =>
    derive([{ id: "root", component: "TextField", label: "V", value: { "@path": "/v" }, "@checks": [{ condition }] }]);
  const v = { "@path": "/v" };
  const accepts = (condition: unknown, data: unknown) =>
    new Ajv2020({ strict: false }).compile(field(condition).submit)(data);

  it("takes empty, or valid, as the renderer does: an empty field passes, a missing one fails", () => {
    const emptyOrEmail = {
      "@call": "or",
      args: {
        values: [
          { "@call": "not", args: { value: { "@call": "required", args: { value: v } } } },
          { "@call": "email", args: { value: v } },
        ],
      },
    };
    expect(accepts(emptyOrEmail, { v: "" })).toBe(true);
    expect(accepts(emptyOrEmail, { v: "ada@example.com" })).toBe(true);
    expect(accepts(emptyOrEmail, { v: "ada" })).toBe(false);
    expect(accepts(emptyOrEmail, {})).toBe(false);
  });

  it("fails any check on a missing value, whatever the logic around it", () => {
    for (const name of ["email", "regex", "length", "numeric"]) {
      const check = { "@call": name, args: { value: v, pattern: "^a", min: 1 } };
      expect(field({ "@call": "or", args: { values: [true, check] } }).submit.required, name).toEqual(["v"]);
    }
  });

  it("tests an email as the renderer does, not as JSON Schema's email format", () => {
    const email = { "@call": "email", args: { value: v } };
    expect(accepts(email, { v: "a@b.c" })).toBe(false);
    expect(accepts(email, { v: "a..b@x.com" })).toBe(true);
    expect(accepts(email, { v: "a!b@x.co" })).toBe(false);
  });

  it("is a problem with neither a min nor a max", () => {
    expect(field({ "@call": "length", args: { value: v } }).problems).toEqual([
      { code: "invalidCheck", component: "root", message: "root's length check has neither a min nor a max." },
    ]);
  });
});

describe("a check and the value's own constraints", () => {
  it("both hold, a bound the tighter of the two", () => {
    const result = surfaceSchema(
      catalog,
      [
        {
          id: "root",
          component: "Slider",
          min: 5,
          max: 10,
          value: { "@path": "/v" },
          "@checks": [{ condition: { "@call": "numeric", args: { value: { "@path": "/v" }, min: 1, max: 100 } } }],
        },
      ],
      { sidecar: BASIC_CATALOG_SIDECAR, problems: "collect" },
    );
    expect(result.problems).toEqual([]);
    expect(result.submit.properties).toEqual({ v: { type: "number", minimum: 5, maximum: 10 } });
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
