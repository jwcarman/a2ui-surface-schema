// The A2UI v1.0 basic catalog has no valueSchema annotations, so every type here is inferred from the common types
// its props are declared with. The fixture is the catalog @a2ui/web_core 0.17.0 publishes (Apache-2.0).
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import { surfaceSchema, type CatalogDocument, type SurfaceComponent } from "../src";
import basic from "./fixtures/basic-catalog.json";

const catalog = basic as unknown as CatalogDocument;

const surface: SurfaceComponent[] = [
  { id: "root", component: "Column", children: ["title", "name", "email", "subscribe", "topics", "rating", "people", "save"] },
  { id: "title", component: "Text", text: { "@path": "/page/title" } },
  {
    id: "name",
    component: "TextField",
    label: "Name",
    value: { "@path": "/contact/name" },
    "@checks": [
      { condition: { "@call": "required", args: { value: { "@path": "/contact/name" } } }, message: "Required" },
      { condition: { "@call": "length", args: { value: { "@path": "/contact/name" }, max: 80 } } },
    ],
  },
  {
    id: "email",
    component: "TextField",
    label: "Email",
    value: { "@path": "/contact/email" },
    "@checks": [{ condition: { "@call": "email", args: { value: { "@path": "/contact/email" } } } }],
  },
  { id: "subscribe", component: "CheckBox", label: "Subscribe", value: { "@path": "/contact/subscribe" } },
  {
    id: "topics",
    component: "ChoicePicker",
    label: "Topics",
    options: [{ label: { "@path": "/labels/news" }, value: "news" }],
    value: { "@path": "/contact/topics" },
  },
  { id: "rating", component: "Slider", label: "Rating", max: 5, value: { "@path": "/contact/rating" } },
  { id: "people", component: "List", children: { componentId: "person", path: "/people" } },
  { id: "person", component: "Text", text: { "@path": "name" } },
  { id: "saveLabel", component: "Text", text: "Save" },
  {
    id: "save",
    component: "Button",
    child: "saveLabel",
    action: { event: { name: "save", context: { name: { "@path": "/contact/name" }, version: { "@path": "/contact/version" } } } },
  },
];

describe("a catalog without annotations", () => {
  const result = surfaceSchema(catalog, surface);

  it("types every bound path from its prop's common type", () => {
    expect(result.problems).toEqual([]);
    expect(result.populate).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        page: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
        contact: {
          type: "object",
          properties: {
            name: { type: "string", maxLength: 80 },
            email: { type: "string", format: "email" },
            subscribe: { type: "boolean" },
            topics: { type: "array", items: { type: "string" } },
            rating: { type: "number" },
            version: {},
          },
          required: ["version"],
        },
        labels: { type: "object", properties: { news: { type: "string" } }, required: ["news"] },
        people: {
          type: "array",
          items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
        },
      },
      required: ["page", "contact", "labels", "people"],
    });
  });

  it("keeps only the inputs' paths for a submit, requiring what a check requires", () => {
    expect(result.submit).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        contact: {
          type: "object",
          properties: {
            name: { type: "string", maxLength: 80 },
            email: { type: "string", format: "email" },
            subscribe: { type: "boolean" },
            topics: { type: "array", items: { type: "string" } },
            rating: { type: "number" },
          },
          required: ["name"],
        },
      },
      required: ["contact"],
    });
  });

  it("reports the paths nothing types", () => {
    expect(result.unresolved).toEqual(["/contact/version"]);
  });

  it("produces schemas a validator accepts and that check data", () => {
    const ajv = new Ajv2020({ strict: false });
    const populate = ajv.compile(result.populate);
    const good = {
      page: { title: "Contact" },
      contact: { version: 3 },
      labels: { news: "News" },
      people: [{ name: "Ada" }],
    };
    expect(populate(good)).toBe(true);
    expect(populate({ ...good, people: [{ name: 7 }] })).toBe(false);
    expect(populate({ ...good, page: {} })).toBe(false);
    const submit = ajv.compile(result.submit);
    expect(submit({ contact: { name: "Ada", subscribe: true } })).toBe(true);
    expect(submit({ contact: { subscribe: true } })).toBe(false);
  });
});

describe("events", () => {
  const header = { $schema: "https://json-schema.org/draft/2020-12/schema" };

  it("type each event's context from the data the surface binds", () => {
    expect(surfaceSchema(catalog, surface).events).toEqual({
      save: {
        ...header,
        type: "object",
        properties: { name: { type: "string", maxLength: 80 }, version: {} },
        required: ["name", "version"],
        additionalProperties: false,
      },
    });
  });

  it("read a template's item, keep literals exact, type a call by its return, and accept either of two contexts", () => {
    const { events, problems } = surfaceSchema(catalog, [
      { id: "root", component: "Column", children: ["people", "help"] },
      { id: "people", component: "List", children: { componentId: "row", path: "/people" } },
      { id: "row", component: "Row", children: ["who", "open"] },
      { id: "who", component: "Text", text: { "@path": "name" } },
      { id: "openLabel", component: "Text", text: "Open" },
      {
        id: "open",
        component: "Button",
        child: "openLabel",
        action: {
          event: {
            name: "open",
            context: {
              id: { "@path": "id" },
              kind: "person",
              title: { "@call": "formatString", args: { value: { "@path": "name" } } },
            },
          },
        },
      },
      { id: "helpLabel", component: "Text", text: "Help" },
      { id: "help", component: "Button", child: "helpLabel", action: { event: { name: "open", context: { kind: "help" } } } },
    ]);
    expect(problems).toEqual([]);
    expect(events.open).toEqual({
      ...header,
      anyOf: [
        {
          type: "object",
          properties: { id: {}, kind: { const: "person" }, title: { type: "string" } },
          required: ["id", "kind", "title"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: { kind: { const: "help" } },
          required: ["kind"],
          additionalProperties: false,
        },
      ],
    });
    const validate = new Ajv2020({ strict: false }).compile(events.open as object);
    expect(validate({ id: 7, kind: "person", title: "Ada" })).toBe(true);
    expect(validate({ kind: "help" })).toBe(true);
    expect(validate({ kind: "help", extra: true })).toBe(false);
    expect(validate({ kind: "person" })).toBe(false);
  });

  it("are absent for an action that calls a function instead", () => {
    const { events } = surfaceSchema(catalog, [
      { id: "root", component: "Button", child: "label", action: { functionCall: { "@call": "openUrl", args: { url: "https://a2ui.org" } } } },
      { id: "label", component: "Text", text: "Docs" },
    ]);
    expect(events).toEqual({});
  });
});

describe("function calls", () => {
  it("type the paths passed to them by the function's definition", () => {
    const { populate, problems } = surfaceSchema(catalog, [
      {
        id: "root",
        component: "Text",
        text: { "@call": "formatCurrency", args: { value: { "@path": "/total" }, currency: "USD" } },
      },
    ]);
    expect(problems).toEqual([]);
    expect(populate.properties).toEqual({ total: { type: "number" } });
  });
});

describe("problems", () => {
  it("reports a path used as two types", () => {
    const { problems } = surfaceSchema(catalog, [
      { id: "root", component: "Column", children: ["a", "b"] },
      { id: "a", component: "Text", text: { "@path": "/x" } },
      { id: "b", component: "CheckBox", label: "X", value: { "@path": "/x" } },
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toMatch(/\/x is used as \{"type":"string"\} \(a\) and as \{"type":"boolean"\} \(b\)/);
  });

  it("reports a component the catalog doesn't define and a missing child", () => {
    const { problems } = surfaceSchema(catalog, [
      { id: "root", component: "Column", children: ["gone", "odd"] },
      { id: "odd", component: "Gizmo" },
    ]);
    expect(problems.map((problem) => problem.message)).toEqual([
      'A component lists the child "gone", which the surface doesn\'t define.',
      'odd is a "Gizmo", which the catalog doesn\'t define.',
    ]);
  });
});
