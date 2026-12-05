// A catalog serialized from code (web_core's Catalog.toJson, as a2ui-chakra's is) writes bindable props as
// `anyOf: [<literal type>, DataBinding, FunctionCall]` and actions inline. Both are read as the Dynamic* types and
// the Action they stand for.
import { describe, expect, it } from "vitest";
import { surfaceSchema, type CatalogDocument } from "../src";

const binding = { $ref: "common_types.json#/$defs/DataBinding" };
const call = { $ref: "common_types.json#/$defs/FunctionCall", description: "A function call." };
const bindable = (literal: Record<string, unknown>) => ({ anyOf: [literal, binding, call], description: "Prose." });

const catalog = {
  catalogId: "https://example.test/serialized",
  components: {
    Column: {
      type: "object",
      properties: { component: { const: "Column" }, children: { $ref: "common_types.json#/$defs/ChildList" } },
      required: ["component", "children"],
    },
    NumberInput: {
      type: "object",
      properties: {
        component: { const: "NumberInput" },
        label: bindable({ type: "string" }),
        value: bindable({ type: "number", description: "Prose about the number." }),
        "@checks": { type: "array", items: { $ref: "common_types.json#/$defs/CheckRule" } },
      },
      required: ["component", "label", "value"],
    },
    RadioGroup: {
      type: "object",
      properties: {
        component: { const: "RadioGroup" },
        value: bindable({ type: "string" }),
        options: {
          anyOf: [
            {
              type: "array",
              description: "The choices.",
              items: {
                type: "object",
                properties: { label: { type: "string", description: "Shown." }, value: { type: "string" } },
                required: ["label", "value"],
                additionalProperties: false,
              },
            },
            binding,
          ],
        },
        either: { anyOf: [{ type: "string" }, { type: "number" }, binding] },
        tone: bindable({ type: "string", enum: ["calm", "loud"], description: "Prose." }),
        kind: bindable({ const: "radio" }),
        size: { anyOf: [{ type: "string", enum: ["sm", "lg"] }, { type: "number" }] },
      },
      required: ["component", "value", "options"],
    },
    Button: {
      type: "object",
      properties: {
        component: { const: "Button" },
        label: bindable({ type: "string" }),
        action: {
          anyOf: [
            {
              type: "object",
              properties: {
                event: {
                  type: "object",
                  properties: { name: { type: "string" }, context: { type: "object" } },
                  required: ["name"],
                },
              },
              required: ["event"],
            },
            { type: "object", properties: { functionCall: call }, required: ["functionCall"] },
          ],
        },
      },
      required: ["component", "label"],
    },
  },
} as unknown as CatalogDocument;

describe("a catalog serialized with anyOf unions", () => {
  const result = surfaceSchema(catalog, [
    { id: "root", component: "Column", children: ["count", "pick", "go"] },
    { id: "count", component: "NumberInput", label: "Count", value: { "@path": "/count" } },
    {
      id: "pick",
      component: "RadioGroup",
      value: { "@path": "/pick" },
      options: { "@path": "/choices" },
      either: { "@path": "/either" },
      tone: { "@path": "/tone" },
      kind: { "@path": "/kind" },
      size: "sm",
    },
    {
      id: "go",
      component: "Button",
      label: "Go",
      action: { event: { name: "go", context: { count: { "@path": "/count" } } } },
    },
  ]);

  it("reads a bindable prop as its literal type, without the catalog's prose", () => {
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toMatchObject({
      count: { type: "number" },
      pick: { type: "string" },
      choices: {
        type: "array",
        items: {
          type: "object",
          properties: { label: { type: "string" }, value: { type: "string" } },
          required: ["label", "value"],
          additionalProperties: false,
        },
      },
    });
  });

  it("keeps a literal's enum and const, and writes no keyword it lacks", () => {
    const properties = result.populate.properties as Record<string, unknown>;
    expect(properties.tone).toStrictEqual({ type: "string", enum: ["calm", "loud"] });
    expect(properties.kind).toStrictEqual({ const: "radio" });
  });

  it("leaves a union of several literal types untyped", () => {
    expect(result.unresolved).toEqual(["/either"]);
  });

  it("reads an inline event as an action", () => {
    expect(result.events.go).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: { count: { type: "number" } },
      additionalProperties: false,
    });
  });
});

// The basic catalog writes Icon.name as `oneOf: [<icon names>, { svgPath }, DataBinding]`: a union whichever keyword
// holds it.
describe("a bindable prop written as a oneOf union", () => {
  const icons = {
    catalogId: "https://example.test/one-of",
    components: {
      Column: catalog.components.Column,
      Icon: {
        type: "object",
        properties: {
          component: { const: "Icon" },
          name: {
            oneOf: [
              { type: "string", enum: ["star", "heart"] },
              {
                type: "object",
                properties: { svgPath: { $ref: "common_types.json#/$defs/DynamicString" } },
                required: ["svgPath"],
              },
              binding,
            ],
          },
          size: { oneOf: [{ type: "number" }, binding] },
        },
        required: ["component", "name"],
      },
    },
  } as unknown as CatalogDocument;
  const result = surfaceSchema(
    icons,
    [
      { id: "root", component: "Column", children: ["bound", "drawn"] },
      { id: "bound", component: "Icon", name: { "@path": "/icon" }, size: { "@path": "/size" } },
      { id: "drawn", component: "Icon", name: { svgPath: { "@path": "/shape" } } },
    ],
    { problems: "collect" },
  );

  it("binds a path, typed by its one literal type or left untyped among several, and reads paths in a literal", () => {
    expect(result.problems).toEqual([]);
    expect(result.populate.properties).toEqual({ icon: {}, size: { type: "number" }, shape: { type: "string" } });
    expect(result.unresolved).toEqual(["/icon"]);
  });
});
