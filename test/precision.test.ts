// `when` rules, catalog defaults and the constraint forms (@prop anywhere, @prop with cases, @props), against a
// catalog built to reach each branch. Outputs and messages are checked exactly (mutation testing keeps these honest).
import { describe, expect, it } from "vitest";
import { surfaceSchema, type CatalogDocument, type SurfaceComponent } from "../src";

const dynamic = (type: string) => ({ $ref: `common_types.json#/$defs/Dynamic${type}` });
const ext = (extension: object) => ({ extensions: { com_jwcarman_valueSchema: extension } });
const at = (path: string) => ({ "@path": path });

const catalog: CatalogDocument = {
  catalogId: "precision",
  $defs: { Styled: { properties: { style: { type: "string", default: "money" } } } },
  functions: {
    show: {
      type: "object",
      returnType: "string",
      properties: {
        args: {
          type: "object",
          properties: { value: dynamic("Value"), unit: { type: "string", default: "percent" } },
        },
      },
      metadata: ext({
        args: { value: { select: "/unit", cases: { percent: "number" }, default: "text" } },
      }),
    },
    bare: {
      type: "object",
      returnType: "string",
      metadata: ext({ args: { value: { select: "/unit", default: "text" } } }),
    },
  },
  components: {
    Column: { type: "object", properties: { children: { $ref: "common_types.json#/$defs/ChildList" } } },
    Picker: {
      type: "object",
      allOf: [
        { $ref: "#/$defs/Styled" },
        {
          properties: {
            value: dynamic("Value"),
            date: { type: "boolean" },
            time: { type: "boolean" },
            kind: { type: "string", default: "date" },
          },
        },
      ],
      metadata: ext({
        binds: {
          value: {
            when: [
              { match: { "/date": true, "/time": true }, type: "dateTime" },
              { match: { "/time": true }, type: "time" },
              { match: { "/kind": "number" }, type: "number" },
            ],
            default: "date",
          },
        },
      }),
    },
    Loose: {
      type: "object",
      properties: { value: dynamic("Value"), time: { type: "boolean" } },
      metadata: ext({ binds: { value: { when: [{ match: { "/time": true }, type: "time" }] } } }),
    },
    Styled: {
      type: "object",
      allOf: [{ $ref: "#/$defs/Styled" }, { properties: { value: dynamic("Value") } }],
      metadata: ext({
        binds: { value: { select: ["/style/inner", "/style"], cases: { money: "integer" }, default: "text" } },
      }),
    },
    Grid: {
      type: "object",
      properties: { rows: dynamic("Value"), columns: { type: "array" } },
      metadata: ext({
        binds: {
          rows: {
            container: "array",
            fields: [
              {
                name: "/columns/*/field",
                when: [{ match: { "/columns/*/kind": "n" }, type: "number" }],
                default: "text",
              },
            ],
          },
        },
      }),
    },
    Both: {
      type: "object",
      properties: { value: dynamic("Value"), rows: dynamic("Value"), columns: { type: "array" } },
      metadata: ext({
        binds: {
          value: { select: "/x", when: [] },
          rows: { fields: [{ name: "/columns/*", select: "/x", when: [] }] },
        },
      }),
    },
    Ranged: {
      type: "object",
      properties: {
        value: dynamic("Value"),
        min: { type: "number", default: 0 },
        max: { type: "number" },
        variant: { type: "string", default: "single" },
        options: { type: "array" },
        steps: { type: "array" },
      },
      metadata: ext({
        binds: {
          value: {
            type: { type: "array" },
            constraints: {
              items: { minimum: { "@prop": "/min" }, maximum: { "@prop": "/max" } },
              maxItems: { "@prop": "/variant", cases: { single: 1, null: 2, "[object Object]": 3 } },
              minItems: { "@prop": "/variant", cases: "ignored" },
              uniqueItems: true,
              contains: { enum: { "@props": "/options/*/value" } },
              prefixItems: [{ const: { "@prop": "/min" } }, { type: "number" }],
              examples: [{ "@prop": "/max" }],
              not: { enum: { "@props": "/steps/*" } },
            },
          },
        },
      }),
    },
  },
};

const derive = (components: SurfaceComponent[]) => surfaceSchema(catalog, components, { problems: "collect" });
const column = (...components: SurfaceComponent[]): SurfaceComponent[] => [
  { id: "root", component: "Column", children: components.map((component) => component.id) },
  ...components,
];

describe("when rules", () => {
  it("pick the first rule whose literals all match, or the default", () => {
    const result = derive(
      column(
        { id: "both", component: "Picker", date: true, time: true, value: at("/both") },
        { id: "time", component: "Picker", time: true, value: at("/time") },
        { id: "none", component: "Picker", date: true, value: at("/none") },
        { id: "text", component: "Picker", time: "true", value: at("/text") },
        { id: "kind", component: "Picker", kind: "number", value: at("/kind") },
      ),
    );
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({
      both: { type: "string", format: "date-time" },
      time: { type: "string", pattern: String.raw`^\d{2}:\d{2}(:\d{2})?$` },
      none: { type: "string", format: "date" },
      text: { type: "string", format: "date" },
      kind: { type: "number" },
    });
  });

  it("type nothing when no rule matches and there's no default", () => {
    const result = derive(column({ id: "loose", component: "Loose", value: at("/loose") }));
    expect(result.populate.properties).toEqual({ loose: {} });
    expect(result.unresolved).toEqual(["/loose"]);
  });

  it("read a record field's literals beside its name", () => {
    const result = derive(
      column({
        id: "grid",
        component: "Grid",
        rows: at("/rows"),
        columns: [{ field: "count", kind: "n" }, { field: "name" }],
      }),
    );
    expect(result.populate.properties).toEqual({
      rows: {
        type: "array",
        items: {
          type: "object",
          properties: { count: { type: "number" }, name: { type: "string" } },
          required: ["count", "name"],
        },
      },
    });
  });

  it("are refused beside select, on a bind or a field", () => {
    const result = derive(column({ id: "both", component: "Both", value: at("/v"), rows: at("/r"), columns: ["a"] }));
    expect(result.problems).toEqual([
      {
        code: "invalidAnnotation",
        component: "both",
        message: 'both.value is annotated with both "when" and "select"; use one.',
      },
      {
        code: "invalidAnnotation",
        component: "both",
        message: 'both.rows is annotated with both "when" and "select"; use one.',
      },
    ]);
  });
});

describe("catalog defaults", () => {
  it("stand in for a top-level prop the surface leaves out, gathered through allOf and references", () => {
    const result = derive(
      column(
        { id: "omitted", component: "Picker", value: at("/omitted") },
        { id: "styled", component: "Styled", value: at("/styled") },
        { id: "given", component: "Styled", style: "plain", value: at("/given") },
        { id: "bound", component: "Styled", style: at("/style"), value: at("/bound") },
      ),
    );
    expect(result.populate.properties).toMatchObject({
      omitted: { type: "string", format: "date" },
      styled: { type: "integer" },
      given: { type: "string" },
      bound: { type: "string" },
    });
  });

  it("stand in for a call's args the call leaves out", () => {
    const text = (id: string, call: string, args: object): SurfaceComponent => ({
      id,
      component: "Picker",
      value: { "@call": call, args },
    });
    const result = derive(
      column(
        text("shown", "show", { value: at("/shown") }),
        text("units", "show", { value: at("/units"), unit: "km" }),
        text("bare", "bare", { value: at("/bare") }),
      ),
    );
    expect(result.populate.properties).toEqual({
      shown: { type: "number" },
      units: { type: "string" },
      bare: { type: "string" },
    });
  });
});

describe("constraints", () => {
  const ranged = (props: object) =>
    derive(column({ id: "r", component: "Ranged", value: at("/r"), ...props })).populate.properties as Record<
      string,
      unknown
    >;

  it("read literals anywhere inside, map them through cases, and collect a list's", () => {
    expect(
      ranged({
        max: 9,
        options: [{ value: "a" }, { value: "b" }, { value: "a" }],
        steps: [1, 2, true],
      }).r,
    ).toEqual({
      type: "array",
      items: { minimum: 0, maximum: 9 },
      maxItems: 1,
      minItems: "single",
      uniqueItems: true,
      contains: { enum: ["a", "b"] },
      prefixItems: [{ const: 0 }, { type: "number" }],
      examples: [9],
      not: { enum: [1, 2, true] },
    });
  });

  it("leave out a keyword whose literals reach nothing usable, however deep", () => {
    expect(
      ranged({
        min: at("/lowest"),
        variant: "many",
        options: [{ value: "a" }, { value: at("/b") }],
        steps: [{ size: 1 }],
      }).r,
    ).toEqual({ type: "array", minItems: "many", uniqueItems: true });
    expect(ranged({ options: [], steps: [] }).r).toEqual({
      type: "array",
      maxItems: 1,
      minItems: "single",
      uniqueItems: true,
      prefixItems: [{ const: 0 }, { type: "number" }],
    });
  });

  it("name a case by a scalar or null, and none by an object or a list", () => {
    expect(ranged({ variant: null, options: [], steps: [] }).r).toMatchObject({ maxItems: 2 });
    for (const variant of [{}, []]) {
      expect(ranged({ variant, options: [], steps: [] }).r).not.toHaveProperty("maxItems");
    }
  });
});
