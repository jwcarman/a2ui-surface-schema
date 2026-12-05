// A DataList, as a2ui-chakra's catalog writes it: its `items` are a list of facts written out, or bound as a whole.
// A fact's `value` may be bound, and a pointer bind key types it by the fact's own `format`.
import { describe, expect, it } from "vitest";
import { surfaceSchema, type CatalogDocument } from "../src";

const common = (name: string) => ({ $ref: `common_types.json#/$defs/${name}` });
const fact = {
  type: "object",
  properties: {
    label: { type: "string" },
    value: { anyOf: [common("DynamicString"), common("DynamicNumber"), common("DynamicBoolean")] },
    format: { enum: ["money", "phone"] },
  },
};
const items = { anyOf: [{ type: "array", items: fact }, common("DataBinding")] };

const catalogOf = (binds?: Record<string, unknown>): CatalogDocument =>
  ({
    catalogId: "https://example.test/data-list",
    components: {
      DataList: {
        type: "object",
        properties: { items },
        ...(binds === undefined ? {} : { metadata: { extensions: { com_jwcarman_valueSchema: { binds } } } }),
      },
    },
  }) as CatalogDocument;

const MONEY = { type: "number", multipleOf: 0.01 };
const PHONE = { type: "string", pattern: "^\\+?[0-9 ]+$" };
const TEXT = { type: "string" };
const byFormat = {
  "/items/*/value": { select: "/items/*/format", cases: { money: MONEY, phone: PHONE }, default: TEXT },
};

const derive = (catalog: CatalogDocument, list: unknown) =>
  surfaceSchema(catalog, [{ id: "root", component: "DataList", items: list }], {
    problems: "collect",
  });

describe("a binding inside a bindable prop's literal", () => {
  it("is typed by the catalog, as it is in a plain list", () => {
    const result = derive(catalogOf(), [{ label: "Total", value: { "@path": "/order/total" }, format: "money" }]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({
      order: {
        type: "object",
        properties: { total: { type: ["string", "number", "boolean"] } },
        required: ["total"],
      },
    });
  });
});

describe("a pointer bind key", () => {
  it("types each item's binding by that item's own format", () => {
    const result = derive(catalogOf(byFormat), [
      { label: "Total", value: { "@path": "/total" }, format: "money" },
      { label: "Phone", value: { "@path": "/phone" }, format: "phone" },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ total: MONEY, phone: PHONE });
  });

  it("takes the key's item in a when rule's pointers too", () => {
    const binds = {
      "/items/*/value": { when: [{ match: { "/items/*/format": "phone" }, type: PHONE }], default: MONEY },
    };
    const result = derive(catalogOf(binds), [
      { label: "Total", value: { "@path": "/total" }, format: "money" },
      { label: "Phone", value: { "@path": "/phone" }, format: "phone" },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ total: MONEY, phone: PHONE });
  });

  it("replaces the catalog's type, as a prop's annotation does", () => {
    const record = { type: "object", properties: { amount: { type: "number" } } };
    const result = derive(catalogOf({ "/items/*/value": { type: record } }), [
      { label: "Total", value: { "@path": "/total" } },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ total: record });
  });

  it("takes each of its stars' items, in order", () => {
    const groups = {
      anyOf: [{ type: "array", items: { type: "object", properties: { items } } }, common("DataBinding")],
    };
    const catalog = {
      catalogId: "https://example.test/groups",
      components: {
        Groups: {
          type: "object",
          properties: { groups },
          metadata: {
            extensions: { com_jwcarman_valueSchema: { binds: { "/groups/*/items/*/value": { type: "number" } } } },
          },
        },
      },
    } as CatalogDocument;
    const list = [
      { items: [{ value: { "@path": "/x/y" } }] },
      { items: [{ value: { "@path": "/b" } }, { value: { "@path": "/x" } }] },
    ];
    const result = surfaceSchema(catalog, [{ id: "root", component: "Groups", groups: list }], { problems: "collect" });
    expect(result.populate.properties).toMatchObject({ b: { type: "number" } });
    expect(result.problems.map((problem) => problem.message)).toEqual([
      expect.stringContaining("root/groups/1/items/1/value"),
    ]);
  });

  it("types an item with no format by the default", () => {
    const result = derive(catalogOf(byFormat), [{ label: "Name", value: { "@path": "/name" } }]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ name: TEXT });
  });

  it("skips an item whose value is written out", () => {
    const result = derive(catalogOf(byFormat), [
      { label: "Fixed", value: 5, format: "money" },
      { label: "Total", value: { "@path": "/total" }, format: "money" },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ total: MONEY });
  });

  it("reaches nothing in an empty list", () => {
    const result = derive(catalogOf(byFormat), []);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({});
  });

  it("reaches nothing when the list is bound as a whole, which is typed as it was", () => {
    const annotated = derive(catalogOf(byFormat), { "@path": "/facts" });
    const plain = derive(catalogOf(), { "@path": "/facts" });
    expect(annotated.problems).toEqual([]);
    expect(annotated.populate).toEqual(plain.populate);
  });

  it("types a call's args, not the call", () => {
    const lookup = {
      type: "object",
      properties: { args: { type: "object", properties: { key: common("DynamicString") } } },
    };
    const catalog: CatalogDocument = { ...catalogOf(byFormat), functions: { lookup } };
    const result = derive(catalog, [
      { label: "Total", value: { "@call": "lookup", args: { key: { "@path": "/key" } } }, format: "money" },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ key: TEXT });
  });

  it("names the item in a conflict", () => {
    const result = derive(catalogOf(byFormat), [
      { label: "Total", value: { "@path": "/x" }, format: "money" },
      { label: "Phone", value: { "@path": "/x" }, format: "phone" },
    ]);
    expect(result.problems.map((problem) => problem.message)).toEqual([expect.stringContaining("root/items/1/value")]);
  });

  it.each([
    ["a pointer into nothing", { "/nothing/*/value": { type: "number" } }],
    ["a pointer past a scalar", { "/items/*/label/x": { type: "number" } }],
    ["a pointer to the root", { "/": { type: "number" } }],
    ["a star that isn't a whole segment", { "/items/*x/value": { type: "number" } }],
  ])("reaches nothing with %s, leaving the catalog's typing", (_, binds) => {
    const list = [{ label: "Total", value: { "@path": "/total" } }];
    const result = derive(catalogOf(binds), list);
    expect(result.problems).toEqual([]);
    expect(result.populate).toEqual(derive(catalogOf(), list).populate);
  });

  it("is reported when the extension's schema refuses its annotation, and types nothing", () => {
    const list = [{ label: "Total", value: { "@path": "/total" } }];
    const result = derive(catalogOf({ "/items/*/value": { type: 5 } }), list);
    expect(result.problems).toEqual([
      {
        code: "invalidAnnotation",
        message: `DataList's annotation binds./items/*/value isn't used: its type isn't a type.`,
      },
    ]);
    expect(result.populate).toEqual(derive(catalogOf(), list).populate);
  });

  it("without a leading slash names a prop, even one named like a pointer", () => {
    const result = derive(catalogOf({ "*": { type: "number" } }), { "@path": "/facts" });
    expect(result.problems).toEqual([]);
    expect(result.populate).toEqual(derive(catalogOf(), { "@path": "/facts" }).populate);
  });

  it("leaves a bare prop name meaning the prop", () => {
    const result = derive(catalogOf({ items: { type: { array: "number" } } }), { "@path": "/facts" });
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ facts: { type: "array", items: { type: "number" } } });
  });
});
