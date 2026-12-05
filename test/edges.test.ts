// The less travelled paths: every standard check and how two of them combine, annotations' other shapes, local
// references in a catalog's schemas, and merging uses of different kinds.
import { describe, expect, it } from "vitest";
import { surfaceSchema, type CatalogDocument, type SurfaceComponent } from "../src";
import basic from "../node_modules/@a2ui/web_core/src/v1_0/schemas/catalogs/basic/catalog.json";

const catalog = basic as unknown as CatalogDocument;
const dynamicValue = { $ref: "common_types.json#/$defs/DynamicValue" };

const props = (result: { populate: Record<string, unknown> }) => result.populate.properties as Record<string, unknown>;
const submitted = (result: { submit: Record<string, unknown> }) => result.submit.properties as Record<string, unknown>;
const field = (id: string, path: string, checks: unknown[]): SurfaceComponent => ({
  id,
  component: "TextField",
  label: id,
  value: { "@path": path },
  "@checks": checks,
});
const call = (name: string, args: Record<string, unknown>) => ({ condition: { "@call": name, args } });

describe("checks", () => {
  it("turn regex, numeric and an and of both into constraints", () => {
    const result = surfaceSchema(catalog, [
      { id: "root", component: "Column", children: ["code", "age"] },
      field("code", "/form/code", [call("regex", { value: { "@path": "/form/code" }, pattern: "^[A-Z]+$" })]),
      {
        id: "age",
        component: "Slider",
        max: 120,
        value: { "@path": "/form/age" },
        "@checks": [
          {
            condition: {
              "@call": "and",
              args: {
                values: [
                  { "@call": "numeric", args: { value: { "@path": "/form/age" }, min: 18 } },
                  { "@call": "numeric", args: { value: { "@path": "/form/age" }, max: 99 } },
                  true,
                ],
              },
            },
          },
        ],
      },
    ]);
    expect((result.submit.properties as Record<string, unknown>).form).toEqual({
      type: "object",
      properties: {
        code: { type: "string", pattern: "^[A-Z]+$", maxLength: 4096 },
        age: { type: "number", minimum: 18, maximum: 99 },
      },
      // A check runs only on a value that's there.
      required: ["code", "age"],
    });
  });

  it("keep the tighter of two bounds, and both of two different patterns", () => {
    const value = { "@path": "/name" };
    const result = surfaceSchema(catalog, [
      field("root", "/name", [
        call("length", { value, min: 2 }),
        call("length", { value, min: 5, max: 40 }),
        call("length", { value, max: 30 }),
        call("regex", { value, pattern: "^a" }),
        call("regex", { value, pattern: "z$" }),
      ]),
    ]);
    expect(props(result).name).toEqual({ type: "string" });
    expect(submitted(result).name).toEqual({
      type: "string",
      minLength: 5,
      maxLength: 30,
      pattern: "^a",
      allOf: [{ pattern: "z$" }],
    });
  });

  it("read a bound condition as a yes or no or a validation result, and ignore what they can't use", () => {
    const result = surfaceSchema(
      catalog,
      [
        field("root", "/name", [
          { condition: { "@path": "/form/valid" } },
          "not a rule",
          call("required", { value: "a literal" }),
          call("or", { values: [true, false] }),
          call("regex", { value: { "@path": "/name" } }),
        ]),
      ],
      { problems: "collect" },
    );
    expect(result.problems).toEqual([
      { code: "invalidCheck", component: "root", message: "root's regex check has no pattern." },
    ]);
    expect(props(result)).toEqual({
      name: { type: "string" },
      form: {
        type: "object",
        properties: {
          valid: {
            anyOf: [
              { type: "boolean" },
              {
                type: "object",
                properties: { valid: { type: "boolean" }, message: { type: "string" } },
                required: ["valid"],
              },
            ],
          },
        },
        required: ["valid"],
      },
    });
    // The regex check runs on a value that's there, though its missing pattern makes it fail.
    expect(result.submit.properties).toEqual({ name: { type: "string" } });
    expect(result.submit.required).toEqual(["name"]);
  });
});

describe("templates and events", () => {
  it("type @index's offset as a number and report a template over a path that names nothing", () => {
    const result = surfaceSchema(
      catalog,
      [
        { id: "root", component: "Column", children: ["rows", "none"] },
        { id: "rows", component: "List", children: { componentId: "n", path: "/rows" } },
        {
          id: "n",
          component: "Text",
          text: {
            "@call": "formatNumber",
            args: { value: { "@call": "@index", args: { offset: { "@path": "/start" } } } },
          },
        },
        { id: "none", component: "List", children: { componentId: "n", path: "/" } },
      ],
      { problems: "collect" },
    );
    expect(result.problems.map((problem) => problem.code)).toEqual(["emptyPath"]);
    expect(props(result).start).toEqual({ type: "number" });
  });

  it("skip an action that isn't an object and report a context path outside a template", () => {
    const result = surfaceSchema(
      catalog,
      [
        { id: "root", component: "Column", children: ["a", "b"] },
        { id: "label", component: "Text", text: "Go" },
        { id: "a", component: "Button", child: "label", action: "go" },
        {
          id: "b",
          component: "Button",
          child: "label",
          action: { event: { name: "go", context: { id: { "@path": "id" } } } },
        },
      ],
      { problems: "collect" },
    );
    expect(result.problems.map((problem) => problem.code)).toEqual(["outsideTemplate"]);
    expect(result.events.go?.properties).toEqual({});
  });

  it("send an input's value from a template as an array of what it edits", () => {
    const result = surfaceSchema(catalog, [
      { id: "root", component: "List", children: { componentId: "done", path: "/todos" } },
      { id: "done", component: "CheckBox", label: "Done", value: { "@path": "done" } },
    ]);
    expect(result.submit.properties).toEqual({
      todos: { type: "array", items: { type: "object", properties: { done: { type: "boolean" } } } },
    });
  });
});

describe("merging uses", () => {
  it("lets an untyped use of an object take the object's shape, and refuses an object used as text", () => {
    const result = surfaceSchema(
      catalog,
      [
        { id: "root", component: "Column", children: ["name", "whole", "flat"] },
        { id: "name", component: "Text", text: { "@path": "/customer/name" } },
        { id: "label", component: "Text", text: "Go" },
        {
          id: "whole",
          component: "Button",
          child: "label",
          action: { event: { name: "go", context: { c: { "@path": "/customer" } } } },
        },
        { id: "flat", component: "Text", text: { "@path": "/customer" } },
      ],
      { problems: "collect" },
    );
    expect(result.problems[0]?.message).toMatch(
      /^\/customer is used as an object \(name, whole\) and as \{"type":"string"\}/,
    );
    expect(result.events.go?.properties).toEqual({
      c: { type: "object", properties: { name: { type: "string" } } },
    });
  });
});

/** A catalog of one component whose props carry the annotations under test. */
function annotated(binds: Record<string, unknown>, extra: Record<string, unknown> = {}): CatalogDocument {
  return {
    catalogId: "edges",
    functions: catalog.functions,
    $defs: { Shown: { type: "object", properties: { shown: dynamicValue } } },
    components: {
      Column: { ...catalog.components.Column },
      Thing: {
        type: "object",
        allOf: [{ $ref: "#/$defs/Shown" }, { type: "object", properties: { value: dynamicValue, ...extra } }],
        metadata: { extensions: { com_jwcarman_valueSchema: { binds } } },
      } as CatalogDocument["components"][string],
    },
  };
}

describe("annotations", () => {
  it("read props through a local reference, and take inline and array type references", () => {
    const result = surfaceSchema(annotated({ value: { type: { array: { type: "string", format: "uuid" } } } }), [
      { id: "root", component: "Thing", value: { "@path": "/ids" }, shown: { "@path": "/note" } },
    ]);
    expect(props(result)).toEqual({ ids: { type: "array", items: { type: "string", format: "uuid" } }, note: {} });
  });

  it("let a bound call type its own arguments, and keep literal constraints", () => {
    const result = surfaceSchema(
      annotated(
        { value: { type: "integer", constraints: { multipleOf: 5, maximum: { "@prop": "/max" } } } },
        { max: {} },
      ),
      [
        { id: "root", component: "Column", children: ["a", "b"] },
        { id: "a", component: "Thing", value: { "@call": "formatNumber", args: { value: { "@path": "/n" } } } },
        { id: "b", component: "Thing", value: { "@path": "/m" }, max: { "@path": "/limit" } },
      ],
    );
    expect(props(result)).toEqual({ n: { type: "number" }, m: { type: "integer", multipleOf: 5 }, limit: {} });
  });

  it("hold records one at a time or in an array, reading fields through objects too", () => {
    const fields = [
      { name: "/columns/*/field", select: "/columns/*/format", cases: { date: "date" }, default: "text" },
    ];
    const components = (columns: unknown): SurfaceComponent[] => [
      { id: "root", component: "Thing", value: { "@path": "/rows" }, columns },
    ];
    const one = surfaceSchema(
      annotated({ value: { fields } }, { columns: {} }),
      components({ a: { field: "due", format: "date" } }),
    );
    expect(props(one).rows).toEqual({
      type: "object",
      properties: { due: { type: "string", format: "date" } },
      required: ["due"],
    });
    const many = surfaceSchema(
      annotated({ value: { fields, container: "array" } }, { columns: {} }),
      components([{ field: "name" }, { field: 7 }, "not a column"]),
    );
    expect(props(many).rows).toEqual({
      type: "array",
      items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    });
    expect(props(surfaceSchema(annotated({ value: { fields } }, { columns: {} }), components("none"))).rows).toEqual({
      type: "object",
      properties: {},
    });
  });

  it("keep a nullable leaf nullable when an untyped use meets it, and leave an untyped nullable as anything", () => {
    const result = surfaceSchema(annotated({ value: { type: "number", nullable: true } }), [
      { id: "root", component: "Column", children: ["a", "b"] },
      { id: "a", component: "Thing", value: { "@path": "/n" } },
      { id: "b", component: "Thing", shown: { "@path": "/n" } },
    ]);
    expect(props(result).n).toEqual({ type: ["number", "null"] });
    const untyped = surfaceSchema(annotated({ value: { nullable: true } }), [
      { id: "root", component: "Thing", value: { "@path": "/x" } },
    ]);
    expect(props(untyped).x).toEqual({});
    expect(untyped.unresolved).toEqual(["/x"]);
  });

  it("let an edited record's fields be sent but not required to populate", () => {
    const result = surfaceSchema(
      annotated(
        { value: { mode: "write", container: "array", fields: [{ name: "/columns/*", type: "text" }] } },
        { columns: {} },
      ),
      [{ id: "root", component: "Thing", value: { "@path": "/rows" }, columns: ["a"] }],
    );
    expect(result.populate.required).toBeUndefined();
    expect(result.submit.properties).toEqual({
      rows: { type: "array", items: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } },
    });
  });
});

describe("boolean schemas", () => {
  const box: CatalogDocument = {
    catalogId: "boxes",
    components: {
      Box: {
        type: "object",
        properties: {
          text: { $ref: "common_types.json#/$defs/DynamicString" },
          extra: true,
          never: false,
          list: { type: "array", items: true },
        },
      },
    },
  };

  it("take true as anything, and a false prop as undeclared", () => {
    const result = surfaceSchema(
      box,
      [
        {
          id: "root",
          component: "Box",
          text: { "@path": "/t" },
          extra: { "@path": "/e" },
          list: [{ "@path": "/i" }],
          never: 1,
        },
      ],
      { problems: "collect" },
    );
    expect(result.populate.properties).toEqual({ t: { type: "string" }, e: {}, i: {} });
    expect(result.problems).toEqual([
      { code: "undeclaredProp", component: "root", message: `root has a "never", which a Box doesn't declare.` },
    ]);
  });
});
