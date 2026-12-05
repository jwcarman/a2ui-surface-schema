// Events a surface sends, and templates repeated over the records of another prop (a table's row actions): one event
// name must carry one shape of context, and a row template must repeat over where the rows are.
import { describe, expect, it } from "vitest";
import { surfaceSchema, SurfaceSchemaError, type CatalogDocument, type SurfaceComponent, type TypeRef } from "../src";

const common = (name: string) => ({ $ref: `common_types.json#/$defs/${name}` });
const header = { $schema: "https://json-schema.org/draft/2020-12/schema" };

const table = (
  container: TypeRef | undefined,
  extension: Record<string, unknown> = { templates: { rowActions: "rows" } },
) => ({
  type: "object",
  properties: { rows: common("DynamicValue"), columns: { type: "array" }, rowActions: common("ChildList") },
  metadata: {
    extensions: {
      com_jwcarman_valueSchema: {
        binds: {
          rows: {
            ...(container === undefined ? {} : { container }),
            fields: [{ name: "/columns/*/field", type: "text" }],
          },
        },
        ...extension,
      },
    },
  },
});

const catalog: CatalogDocument = {
  catalogId: "rows",
  metadata: {
    extensions: {
      com_jwcarman_valueSchema: {
        types: {
          page: {
            type: "object",
            required: ["data"],
            properties: { data: { type: "array", items: { $record: true } }, total: { type: "integer" } },
          },
          single: { type: "object", properties: { item: { $record: true } } },
          // Containers with no array of records: strings, an untyped array of records, untyped properties.
          strings: { type: "object", properties: { data: { type: "array", items: { type: "string" } } } },
          untypedArray: { items: { $record: true } },
          untypedObject: { properties: { data: { type: "array", items: { $record: true } } } },
        },
      },
    },
  },
  components: {
    Column: { type: "object", properties: { children: common("ChildList") } },
    Button: { type: "object", properties: { label: common("DynamicString"), action: common("Action") } },
    Display: { type: "object", properties: { value: common("DynamicValue"), count: common("DynamicNumber") } },
    Table: table("array"),
    PagedTable: table("page"),
    SingleTable: table("single"),
    OneTable: table("one"),
    PlainTable: {
      type: "object",
      properties: { rows: common("DynamicValue"), rowActions: common("ChildList") },
      metadata: { extensions: { com_jwcarman_valueSchema: { templates: { rowActions: "rows" } } } },
    },
    LooseTable: table("array", {}),
    BareTable: table(undefined),
    StringsTable: table("strings"),
    UntypedArrayTable: table("untypedArray"),
    UntypedObjectTable: table("untypedObject"),
    Maybe: {
      type: "object",
      properties: { value: common("DynamicValue") },
      metadata: { extensions: { com_jwcarman_valueSchema: { binds: { value: { type: "text", nullable: true } } } } },
    },
  },
};

const run = (components: SurfaceComponent[]) => surfaceSchema(catalog, components, { problems: "collect" });
const button = (id: string, context: Record<string, unknown>, name = "go"): SurfaceComponent => ({
  id,
  component: "Button",
  label: "Go",
  action: { event: { name, context } },
});
const root = (...children: string[]): SurfaceComponent => ({ id: "root", component: "Column", children });

describe("one event name sent from several places", () => {
  it("is one shape when the contexts differ only in their literal values", () => {
    const result = run([root("a", "b"), button("a", { page: 1 }), button("b", { page: 2 })]);
    expect(result.problems).toEqual([]);
    expect(result.events.go).toEqual({
      ...header,
      anyOf: [
        { type: "object", properties: { page: { const: 1 } }, required: ["page"], additionalProperties: false },
        { type: "object", properties: { page: { const: 2 } }, required: ["page"], additionalProperties: false },
      ],
    });
  });

  it("is one shape when a literal and a bound path hold the same type", () => {
    const result = run([
      root("a", "b", "show"),
      button("a", { who: "Ada", count: 1.5 }),
      button("b", { who: { "@path": "/name" }, count: { "@path": "/count" } }),
      { id: "show", component: "Display", value: { "@path": "/name" }, count: { "@path": "/count" } },
    ]);
    expect(result.problems).toEqual([]);
  });

  it("is one shape when one side's value is untyped, or integer meets number", () => {
    const result = run([
      root("a", "b", "c"),
      button("a", { who: "Ada", n: { "@path": "/n" } }),
      button("b", { who: { "@path": "/anything" }, n: 1 }),
      { id: "c", component: "Display", count: { "@path": "/n" } },
    ]);
    expect(result.problems).toEqual([]);
  });

  it("is one shape when an integer meets a number", () => {
    const listed = (first: SurfaceComponent, second: SurfaceComponent) =>
      run([
        { id: "root", component: "Column", children: ["first", "list", "second"] },
        { id: "list", component: "Column", children: { componentId: "at", path: "/items" } },
        button("at", { n: { "@call": "@index" } }),
        first,
        second,
      ]).problems;
    expect(listed(button("first", { n: 2 }), button("second", { n: 3 }))).toEqual([]);
    expect(listed(button("first", { n: "2" }), button("second", { n: 3 })).map((problem) => problem.message)).toEqual([
      '"go" is sent with different contexts: { n: string } by first, { n: number } by at; give each its own event name.',
    ]);
  });

  it("is one shape when an untyped value comes first", () => {
    const result = run([root("a", "b"), button("a", { who: { "@path": "/anything" } }), button("b", { who: "Ada" })]);
    expect(result.problems).toEqual([]);
  });

  it("is one shape when a nullable value meets one of its types, and names each type a value allows", () => {
    const maybe: SurfaceComponent = { id: "m", component: "Maybe", value: { "@path": "/maybe" } };
    expect(
      run([root("a", "b", "m"), button("a", { v: { "@path": "/maybe" } }), button("b", { v: "x" }), maybe]).problems,
    ).toEqual([]);
    expect(
      run([root("a", "b", "m"), button("a", { v: { "@path": "/maybe" } }), button("b", { v: 1 }), maybe]).problems.map(
        (problem) => problem.message,
      ),
    ).toEqual([
      '"go" is sent with different contexts: { v: string | null } by a, { v: number } by b; give each its own event name.',
    ]);
  });

  it("is a problem when one context has a key the other lacks", () => {
    const result = run([root("a", "b"), button("a", { id: 1 }), button("b", { id: 1, extra: 2 })]);
    expect(result.problems.map((problem) => problem.message)).toEqual([
      '"go" is sent with different contexts: { id: number } by a, { id: number, extra: number } by b; ' +
        "give each its own event name.",
    ]);
  });

  it("is a problem when the contexts have different keys", () => {
    const result = run([root("a", "b"), button("a", { id: 1 }), button("b", { jobId: 1 })]);
    expect(result.problems).toEqual([
      {
        code: "eventContextsDiffer",
        component: "b",
        message:
          '"go" is sent with different contexts: { id: number } by a, { jobId: number } by b; give each its own event name.',
      },
    ]);
    expect(result.events.go).toMatchObject({ anyOf: [{ required: ["id"] }, { required: ["jobId"] }] });
  });

  it("is a problem when a key holds different types", () => {
    const result = run([
      root("a", "b", "c", "d"),
      button("a", { id: "J-1" }),
      button("b", { id: 7 }),
      button("c", { id: true }),
      button("d", { id: null }),
    ]);
    expect(result.problems).toEqual([
      {
        code: "eventContextsDiffer",
        component: "b",
        message:
          '"go" is sent with different contexts: { id: string } by a, { id: number } by b, { id: boolean } by c, ' +
          "{ id: null } by d; give each its own event name.",
      },
    ]);
  });

  it("names object, array and either-typed values by their types", () => {
    const result = run([
      root("a", "b", "c"),
      button("a", { v: { x: 1 } }),
      button("b", { v: [1] }),
      {
        id: "c",
        component: "Button",
        label: "Go",
        action: { event: { name: "go", context: { v: { "@path": "/v" } } } },
      },
      { id: "d", component: "Display", value: { "@path": "/v" } },
    ]);
    expect(result.problems.map((problem) => problem.message)).toEqual([
      '"go" is sent with different contexts: { v: object } by a, { v: array } by b; give each its own event name.',
    ]);
  });

  it("throws by default", () => {
    expect(() => surfaceSchema(catalog, [root("a", "b"), button("a", { id: 1 }), button("b", {})])).toThrow(
      SurfaceSchemaError,
    );
  });

  it("is one problem per event name, however many places send it", () => {
    const result = run([
      root("a", "b", "c", "x", "y"),
      button("a", { id: 1 }),
      button("b", { id: 2 }),
      button("c", {}),
      button("x", { n: 1 }, "other"),
      button("y", { n: "1" }, "other"),
    ]);
    expect(result.problems.map((problem) => [problem.code, problem.component, problem.message])).toEqual([
      [
        "eventContextsDiffer",
        "c",
        '"go" is sent with different contexts: { id: number } by a, {} by c; give each its own event name.',
      ],
      [
        "eventContextsDiffer",
        "y",
        '"other" is sent with different contexts: { n: number } by x, { n: string } by y; give each its own event name.',
      ],
    ]);
  });
});

describe("a template repeated over another prop's records", () => {
  const hello = button("hello", { firstName: { "@path": "firstName" }, row: { "@call": "@index" } }, "sayHello");

  it("types an event from each row's fields", () => {
    const result = run([
      {
        id: "root",
        component: "Table",
        rows: { "@path": "/people" },
        columns: [{ field: "lastName" }, { field: "firstName" }],
        rowActions: { componentId: "hello", path: "/people" },
      },
      hello,
    ]);
    expect(result.problems).toEqual([]);
    expect(result.events.sayHello).toEqual({
      ...header,
      type: "object",
      properties: { firstName: { type: "string" }, row: { type: "integer", minimum: 0 } },
      // A row's index is always there; a field the data lacks is left out.
      required: ["row"],
      additionalProperties: false,
    });
    expect(result.populate.properties).toEqual({
      people: {
        type: "array",
        items: {
          type: "object",
          properties: { lastName: { type: "string" }, firstName: { type: "string" } },
          required: ["lastName", "firstName"],
        },
      },
    });
  });

  it("must repeat over where a container holds the rows", () => {
    const paged = (path: string): SurfaceComponent[] => [
      {
        id: "root",
        component: "PagedTable",
        rows: { "@path": "/jobs" },
        columns: [{ field: "firstName" }],
        rowActions: { componentId: "hello", path },
      },
      hello,
    ];
    expect(run(paged("/jobs/data")).problems).toEqual([]);
    expect(run(paged("/jobs")).problems).toContainEqual({
      code: "templatePathMismatch",
      component: "root",
      path: "/jobs",
      message: 'root repeats rowActions over "/jobs", but its rows are at "/jobs/data"; write "path": "/jobs/data".',
    });
  });

  it("must repeat over the bound path itself when the prop has no records annotated", () => {
    const plain = (path: string): SurfaceComponent[] => [
      { id: "root", component: "PlainTable", rows: { "@path": "/people" }, rowActions: { componentId: "hello", path } },
      hello,
    ];
    expect(run(plain("/people")).problems).toEqual([]);
    expect(run(plain("/folks")).problems.map((problem) => problem.message)).toEqual([
      'root repeats rowActions over "/folks", but its rows are at "/people"; write "path": "/people".',
    ]);
  });

  it("is reported apart from a conflict at the same path", () => {
    const result = run([
      { id: "root", component: "Column", children: ["table", "count"] },
      {
        id: "table",
        component: "PlainTable",
        rows: { "@path": "/people" },
        rowActions: { componentId: "hello", path: "/folks" },
      },
      hello,
      { id: "count", component: "Display", count: { "@path": "/folks" } },
    ]);
    expect(result.problems.map((problem) => problem.message)).toEqual([
      'table repeats rowActions over "/folks", but its rows are at "/people"; write "path": "/people".',
      '/folks is used as an array (table, hello) and as {"type":"number"} (count); keeping the first.',
    ]);
  });

  it("reads relative paths in a template the component itself repeats in", () => {
    const result = run([
      { id: "root", component: "Column", children: { componentId: "group", path: "/groups" } },
      {
        id: "group",
        component: "Table",
        rows: { "@path": "people" },
        columns: [{ field: "firstName" }],
        rowActions: { componentId: "hello", path: "people" },
      },
      hello,
    ]);
    expect(result.problems).toEqual([]);
    expect(result.events.sayHello?.properties).toEqual({
      firstName: { type: "string" },
      row: { type: "integer", minimum: 0 },
    });
  });

  it("compares relative paths in that template too", () => {
    const result = run([
      { id: "root", component: "Column", children: { componentId: "group", path: "/groups" } },
      {
        id: "group",
        component: "Table",
        rows: { "@path": "people" },
        rowActions: { componentId: "hello", path: "folks" },
      },
      hello,
    ]);
    expect(result.problems).toContainEqual({
      code: "templatePathMismatch",
      component: "group",
      path: "folks",
      message:
        'group repeats rowActions over "folks", but its rows are at "/groups/*/people"; write "path": "/groups/*/people".',
    });
  });

  it("isn't checked when the records' container defaults to one, which holds no array", () => {
    expect(
      run([
        {
          id: "root",
          component: "BareTable",
          rows: { "@path": "/r" },
          rowActions: { componentId: "hello", path: "/s" },
        },
        hello,
      ]).problems,
    ).toEqual([]);
  });

  it("isn't checked when the rows aren't bound, the template isn't one, or no array holds the records", () => {
    const codes = (components: SurfaceComponent[]) => run(components).problems.map((problem) => problem.code);
    expect(
      codes([
        root("t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10"),
        { id: "t1", component: "Table", rows: [], rowActions: { componentId: "hello", path: "/x" } },
        { id: "t2", component: "Table", rows: { "@path": "/a" }, rowActions: ["hello"] },
        {
          id: "t3",
          component: "SingleTable",
          rows: { "@path": "/b" },
          rowActions: { componentId: "hello", path: "/c" },
        },
        { id: "t4", component: "OneTable", rows: { "@path": "/d" }, rowActions: { componentId: "hello", path: "/e" } },
        {
          id: "t5",
          component: "LooseTable",
          rows: { "@path": "/f" },
          rowActions: { componentId: "hello", path: "/g" },
        },
        { id: "t6", component: "Table", rows: { "@path": "/h" } },
        { id: "t7", component: "Table", rows: { "@path": "/i" }, rowActions: { componentId: "hello", path: 5 } },
        {
          id: "t8",
          component: "StringsTable",
          rows: { "@path": "/j" },
          rowActions: { componentId: "hello", path: "/k" },
        },
        {
          id: "t9",
          component: "UntypedArrayTable",
          rows: { "@path": "/l" },
          rowActions: { componentId: "hello", path: "/m" },
        },
        {
          id: "t10",
          component: "UntypedObjectTable",
          rows: { "@path": "/n" },
          rowActions: { componentId: "hello", path: "/o" },
        },
        hello,
      ]),
    ).toEqual([]);
  });

  it("leaves a path the walk already reports to that report", () => {
    const codes = (rows: string, path: string) =>
      run([
        { id: "root", component: "Table", rows: { "@path": rows }, rowActions: { componentId: "hello", path } },
        hello,
      ]).problems.map((problem) => problem.code);
    // The rows are relative outside a template; the template still runs over /other.
    expect(codes("people", "/other")).toEqual(["outsideTemplate"]);
    // The template names nothing, so it never runs and its button is read outside one, as any unreached component is.
    expect(codes("/people", "/")).toEqual(["emptyPath", "outsideTemplate", "outsideTemplate"]);
  });
});
