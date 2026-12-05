// A small catalog annotated the way roux's would be: a Stat whose `format` picks its value's type, a NumberField with
// constraints from its props, and a DataTable whose columns name the fields of a page of records.
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import { surfaceSchema, type CatalogDocument, type Sidecar } from "../src";
import extension from "../schema/value-schema.schema.json";
import basic from "../node_modules/@a2ui/web_core/src/v1_0/schemas/catalogs/basic/catalog.json";

const dynamic = (type: string) => ({ $ref: `common_types.json#/$defs/Dynamic${type}` });

const catalog: CatalogDocument = {
  catalogId: "https://example.com/catalog.json",
  metadata: {
    extensions: {
      com_jwcarman_valueSchema: {
        version: "1",
        types: {
          money: {
            title: "Money",
            type: "object",
            properties: { minorUnits: { type: "integer" }, currency: { type: "string", pattern: "^[A-Z]{3}$" } },
            required: ["minorUnits", "currency"],
          },
          page: {
            type: "object",
            properties: {
              data: { type: "array", items: { $record: true } },
              pagination: { type: "object", properties: { page: { type: "integer" }, total: { type: "integer" } } },
            },
            required: ["data", "pagination"],
          },
        },
      },
    },
  },
  components: {
    Column: { type: "object", properties: { children: { $ref: "common_types.json#/$defs/ChildList" } } },
    Stat: {
      type: "object",
      properties: { label: { type: "string" }, value: dynamic("Value"), format: { enum: ["number", "money"] } },
      metadata: {
        extensions: {
          com_jwcarman_valueSchema: { binds: { value: { select: "/format", cases: { money: "money" }, default: "number" } } },
        },
      },
    },
    NumberField: {
      type: "object",
      properties: { value: dynamic("Value"), min: { type: "number" }, max: { type: "number" } },
      metadata: {
        extensions: {
          com_jwcarman_valueSchema: {
            binds: {
              value: {
                type: "number",
                nullable: true,
                mode: "readWrite",
                constraints: { minimum: { "@prop": "/min" }, maximum: { "@prop": "/max" } },
              },
            },
          },
        },
      },
    },
    DataTable: {
      type: "object",
      properties: { rows: dynamic("Value"), columns: { type: "array" }, actions: { type: "array" } },
      metadata: {
        extensions: {
          com_jwcarman_valueSchema: {
            binds: {
              rows: {
                container: "page",
                fields: [
                  {
                    name: "/columns/*/field",
                    select: "/columns/*/format",
                    cases: { money: "money", date: "date", number: "number" },
                    default: "text",
                    nullable: true,
                  },
                  { name: "/actions/*/when", type: "boolean" },
                  { name: "/actions/*/context/*" },
                ],
              },
            },
          },
        },
      },
    },
  },
};

describe("an annotated catalog", () => {
  const result = surfaceSchema(catalog, [
    { id: "root", component: "Column", children: ["owed", "count", "qty", "jobs"] },
    { id: "owed", component: "Stat", label: "Owed", value: { "@path": "/summary/owed" }, format: "money" },
    { id: "count", component: "Stat", label: "Jobs", value: { "@path": "/summary/count" } },
    { id: "qty", component: "NumberField", value: { "@path": "/draft/quantity" }, min: 1, max: 99 },
    {
      id: "jobs",
      component: "DataTable",
      rows: { "@path": "/jobs" },
      columns: [
        { header: "Customer", field: "customer" },
        { header: "Due", field: "due", format: "date" },
        { header: "Total", field: "total", format: "money" },
      ],
      actions: [{ label: "Complete", event: "completeJob", context: { id: "id" }, when: "canComplete" }],
    },
  ]);

  it("picks a leaf's type from a sibling prop, falling back to the default", () => {
    expect(result.problems).toEqual([]);
    const summary = (result.populate.properties as Record<string, { properties: Record<string, unknown> }>).summary;
    expect(summary?.properties.owed).toMatchObject({ title: "Money", type: "object" });
    expect(summary?.properties.count).toEqual({ type: "number" });
  });

  it("takes constraints from the component's props and leaves an edited value out of what populates", () => {
    const draft = (result.populate.properties as Record<string, unknown>).draft;
    expect(draft).toEqual({
      type: "object",
      properties: { quantity: { type: ["number", "null"], minimum: 1, maximum: 99 } },
    });
    expect(result.populate.required).not.toContain("draft");
    expect(result.submit.properties).toEqual({ draft });
  });

  it("builds a generic component's records from the fields its literal props name, in its container", () => {
    const jobs = (result.populate.properties as Record<string, unknown>).jobs;
    expect(jobs).toEqual({
      type: "object",
      properties: {
        data: {
          type: "array",
          items: {
            type: "object",
            properties: {
              customer: { type: ["string", "null"] },
              due: { type: ["string", "null"], format: "date" },
              total: expect.objectContaining({ title: "Money", type: ["object", "null"] }),
              canComplete: { type: "boolean" },
              id: {},
            },
            required: ["customer", "due", "total", "canComplete", "id"],
          },
        },
        pagination: {
          type: "object",
          properties: { page: { type: "integer" }, total: { type: "integer" } },
        },
      },
      required: ["data", "pagination"],
    });
    expect(result.unresolved).toEqual(["/jobs/data/*/id"]);
  });
});

describe("a sidecar", () => {
  const sidecar: Sidecar = {
    catalogId: (basic as { catalogId: string }).catalogId,
    components: {
      // For an app whose date inputs pick a date, or a date and a time.
      DateTimeInput: {
        binds: { value: { select: "/enableTime", cases: { true: "dateTime" }, default: "date", mode: "readWrite" } },
      },
    },
  };

  it("annotates a catalog you don't own", () => {
    const result = surfaceSchema(
      basic as unknown as CatalogDocument,
      [
        { id: "root", component: "Column", children: ["day", "at"] },
        { id: "day", component: "DateTimeInput", enableDate: true, value: { "@path": "/visit/day" } },
        { id: "at", component: "DateTimeInput", enableDate: true, enableTime: true, value: { "@path": "/visit/at" } },
      ],
      { sidecar },
    );
    expect(result.problems).toEqual([]);
    expect(result.submit.properties).toEqual({
      visit: {
        type: "object",
        properties: { day: { type: "string", format: "date" }, at: { type: "string", format: "date-time" } },
      },
    });
  });

  it("is refused when it names another catalog", () => {
    expect(() =>
      surfaceSchema(basic as unknown as CatalogDocument, [], { sidecar: { ...sidecar, catalogId: "x" } }),
    ).toThrow(/\[sidecarMismatch\] The sidecar is for x/);
  });
});

describe("a function's annotated args", () => {
  const basicCatalog = basic as unknown as CatalogDocument;
  const sidecar: Sidecar = {
    catalogId: basicCatalog.catalogId,
    functions: { formatDate: { args: { value: { type: "date" } } } },
  };
  const at = (path: string) => ({ "@path": path });
  const text = (id: string, call: string, args: Record<string, unknown>) => ({
    id,
    component: "Text",
    text: { "@call": call, args },
  });

  it("type the paths a call's args are bound to, from a sidecar", () => {
    const result = surfaceSchema(basicCatalog, [text("root", "formatDate", { value: at("/due"), format: "d" })], {
      sidecar,
    });
    expect(result.populate.properties).toEqual({ due: { type: "string", format: "date" } });
    expect(result.unresolved).toEqual([]);
  });

  it("take the function's own annotation over the sidecar's, arg by arg", () => {
    const formatDate = basicCatalog.functions?.formatDate as object;
    const own: CatalogDocument = {
      ...basicCatalog,
      functions: {
        ...basicCatalog.functions,
        formatDate: {
          ...formatDate,
          metadata: { extensions: { com_jwcarman_valueSchema: { args: { value: { type: "dateTime" } } } } },
        },
      },
    };
    const both: Sidecar = {
      ...sidecar,
      functions: { formatDate: { args: { ...sidecar.functions?.formatDate?.args, format: { type: "id" } } } },
    };
    const result = surfaceSchema(own, [text("root", "formatDate", { value: at("/due"), format: at("/pattern") })], {
      sidecar: both,
    });
    expect(result.populate.properties).toEqual({
      due: { type: "string", format: "date-time" },
      pattern: { type: "string" },
    });
  });

  it("ignore a function's metadata that holds no extensions", () => {
    const formatDate = basicCatalog.functions?.formatDate as object;
    const bare: CatalogDocument = {
      ...basicCatalog,
      functions: { ...basicCatalog.functions, formatDate: { ...formatDate, metadata: {} } },
    };
    const result = surfaceSchema(bare, [text("root", "formatDate", { value: at("/due") })], { sidecar });
    expect(result.populate.properties).toEqual({ due: { type: "string", format: "date" } });
  });

  it("read the call's own literal args with select and @prop, and walk a call passed as an arg", () => {
    const own: Sidecar = {
      catalogId: basicCatalog.catalogId,
      functions: {
        formatNumber: {
          args: {
            value: {
              select: "/decimals",
              cases: { "0": "integer" },
              default: "number",
              constraints: { maximum: { "@prop": "/decimals" } },
            },
            grouping: { type: "boolean" },
          },
        },
      },
    };
    const result = surfaceSchema(
      basicCatalog,
      [
        { id: "root", component: "Column", children: ["whole", "part"] },
        text("whole", "formatNumber", {
          value: at("/count"),
          decimals: 0,
          grouping: { "@call": "not", args: { value: at("/flat") } },
        }),
        text("part", "formatNumber", { value: at("/ratio"), decimals: 2, grouping: true }),
      ],
      { sidecar: own },
    );
    expect(result.populate.properties).toEqual({
      count: { type: "integer", maximum: 0 },
      flat: { type: "boolean" },
      ratio: { type: "number", maximum: 2 },
    });
  });

  it("name the call and its arg when a path is used two ways", () => {
    const result = surfaceSchema(
      basicCatalog,
      [
        { id: "root", component: "Column", children: ["when", "count"] },
        text("when", "formatDate", { value: at("/x") }),
        { id: "count", component: "Slider", label: "N", value: at("/x") },
      ],
      { sidecar, problems: "collect" },
    );
    expect(result.problems.map((problem) => problem.message)).toEqual([
      '/x is used as {"type":"string","format":"date"} (when.formatDate.value) and as {"type":"number"} (count); ' +
        "keeping the first.",
    ]);
  });

  it("apply to a function the catalog doesn't define, which is still reported", () => {
    const result = surfaceSchema(
      basicCatalog,
      [text("root", "formatDay", { value: at("/due") })],
      { sidecar: { ...sidecar, functions: { formatDay: { args: { value: { type: "date" } } } } }, problems: "collect" },
    );
    expect(result.problems.map((problem) => problem.code)).toEqual(["unknownFunction"]);
    expect(result.populate.properties).toEqual({ due: { type: "string", format: "date" } });
  });
});

describe("a literal where an annotation would type a binding", () => {
  const basicCatalog = basic as unknown as CatalogDocument;
  const sidecar: Sidecar = {
    catalogId: basicCatalog.catalogId,
    components: { Icon: { binds: { name: { type: "text" } } } },
    functions: { formatDate: { args: { value: { type: "date" } } } },
  };

  it("is walked as the catalog declares it, reading any path inside", () => {
    const result = surfaceSchema(
      basicCatalog,
      [
        { id: "root", component: "Column", children: ["plain", "drawn", "dated"] },
        { id: "plain", component: "Icon", name: "home" },
        { id: "drawn", component: "Icon", name: { svgPath: { "@path": "/shape" } } },
        { id: "dated", component: "Text", text: { "@call": "formatDate", args: { value: "2026-12-05", format: "d" } } },
      ],
      { sidecar },
    );
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ shape: { type: "string" } });
  });
});

describe("a literal object whose schema is a union", () => {
  const glyphs: CatalogDocument = {
    catalogId: "glyphs",
    $defs: { Drawn: { type: "object", properties: { path: dynamic("String") } } },
    components: {
      Glyph: {
        type: "object",
        properties: {
          one: { oneOf: [{ enum: ["dot"] }, { $ref: "#/$defs/Drawn" }] },
          any: { anyOf: [{ enum: ["dot"] }, { type: "object", properties: { size: dynamic("Number") } }] },
        },
      },
    },
  };

  it("reads the paths inside any branch, a local reference's too", () => {
    const result = surfaceSchema(glyphs, [
      { id: "root", component: "Glyph", one: { path: { "@path": "/d" } }, any: { size: { "@path": "/size" } } },
    ]);
    expect(result.populate.properties).toEqual({ d: { type: "string" }, size: { type: "number" } });
  });
});

describe("an annotation's unknown value type", () => {
  it("is refused", () => {
    const broken: CatalogDocument = {
      ...catalog,
      components: {
        Stat: {
          ...catalog.components.Stat,
          metadata: { extensions: { com_jwcarman_valueSchema: { binds: { value: { type: "currency" } } } } },
        },
      },
    };
    expect(() => surfaceSchema(broken, [{ id: "root", component: "Stat", label: "X", value: { "@path": "/x" } }])).toThrow(
      /\[unknownValueType\] No value type is named "currency"/,
    );
  });
});

describe("the extension's own schema", () => {
  const ajv = new Ajv2020({ strict: false });
  ajv.addSchema(extension);
  const check = (def: string, value: unknown) => ajv.validate(`${extension.$id}#/$defs/${def}`, value);

  it("accepts the annotations above", () => {
    expect(check("CatalogExtension", catalog.metadata?.extensions?.com_jwcarman_valueSchema)).toBe(true);
    for (const component of Object.values(catalog.components)) {
      const own = component.metadata?.extensions?.com_jwcarman_valueSchema;
      if (own !== undefined) expect(check("ComponentExtension", own)).toBe(true);
    }
  });

  it("refuses a misspelled keyword", () => {
    expect(check("ComponentExtension", { binds: { value: { tpye: "number" } } })).toBe(false);
  });

  it("takes a function's args, on the function or in a sidecar", () => {
    const args = { args: { value: { type: "date" } } };
    expect(check("FunctionExtension", args)).toBe(true);
    expect(check("FunctionExtension", { arg: {} })).toBe(false);
    expect(check("Sidecar", { catalogId: "x", functions: { formatDate: args } })).toBe(true);
  });
});
