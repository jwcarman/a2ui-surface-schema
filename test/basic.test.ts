// The A2UI v1.0 basic catalog has no valueSchema annotations, so every type here is inferred from the common types
// its props are declared with. The fixture is the catalog @a2ui/web_core 0.17.0 publishes (Apache-2.0).
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import { SurfaceSchemaError, surfaceSchema, type CatalogDocument, type SurfaceComponent } from "../src";
import basic from "../node_modules/@a2ui/web_core/src/v1_0/schemas/catalogs/basic/catalog.json";

const catalog = basic as unknown as CatalogDocument;

const surface: SurfaceComponent[] = [
  {
    id: "root",
    component: "Column",
    children: ["title", "name", "email", "subscribe", "topics", "rating", "people", "save"],
  },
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
    action: {
      event: {
        name: "save",
        context: { name: { "@path": "/contact/name" }, version: { "@path": "/contact/version" } },
      },
    },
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
          // A field starts out unfilled, so its checks hold on what a submit sends, not on what populates it.
          properties: {
            name: { type: "string" },
            email: { type: "string" },
            subscribe: { type: "boolean" },
            topics: { type: "array", items: { type: "string" } },
            rating: { type: "number" },
            // Only an event reads it, and the renderer leaves out a value it doesn't have.
            version: {},
          },
        },
        labels: { type: "object", properties: { news: { type: "string" } }, required: ["news"] },
        people: {
          type: "array",
          items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
        },
      },
      required: ["page", "labels", "people"],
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
            name: { type: "string", maxLength: 80, not: { enum: [null, "", []] } },
            // The renderer's own email test; a field with a check must be there for the check to run.
            email: { type: "string", pattern: "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$" },
            subscribe: { type: "boolean" },
            topics: { type: "array", items: { type: "string" } },
            rating: { type: "number" },
          },
          required: ["name", "email"],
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
    expect(populate({ ...good, contact: { version: 3, name: "A".repeat(81) } })).toBe(true);
    const submit = ajv.compile(result.submit);
    expect(submit({ contact: { name: "Ada", email: "ada@example.com", subscribe: true } })).toBe(true);
    expect(submit({ contact: { name: "Ada", email: "ada@example" } })).toBe(false);
    expect(submit({ contact: { email: "ada@example.com", subscribe: true } })).toBe(false);
    expect(submit({ contact: { name: "A".repeat(81), email: "ada@example.com" } })).toBe(false);
  });
});

describe("events", () => {
  const header = { $schema: "https://json-schema.org/draft/2020-12/schema" };

  it("type each event's context from the data the surface binds, each path left out when the data lacks it", () => {
    // Other components' checks don't disable the button, so the renderer sends what the data holds, checked or not.
    expect(surfaceSchema(catalog, surface).events).toEqual({
      save: {
        ...header,
        type: "object",
        properties: { name: { type: "string" }, version: {} },
        additionalProperties: false,
      },
    });
  });

  it("hold the sender's own checks, which disable it until they pass", () => {
    const required = { "@call": "required", args: { value: { "@path": "/contact/name" } } };
    const guarded = surface.map((component) =>
      component.id === "save" ? { ...component, "@checks": [{ condition: required, message: "Name it" }] } : component,
    );
    expect(surfaceSchema(catalog, guarded).events.save).toEqual({
      ...header,
      type: "object",
      properties: { name: { type: "string", not: { enum: [null, "", []] } }, version: {} },
      required: ["name"],
      additionalProperties: false,
    });
  });

  it("hold the sender's checks inside an object or a list the context sends whole", () => {
    const required = (path: string) => ({ condition: { "@call": "required", args: { value: { "@path": path } } } });
    const length = (path: string, bounds: object) => ({
      condition: { "@call": "length", args: { value: { "@path": path }, ...bounds } },
    });
    const { events, problems } = surfaceSchema(
      catalog,
      [
        { id: "root", component: "Column", children: ["name", "email", "tag", "other", "save"] },
        { id: "name", component: "TextField", label: "Name", value: { "@path": "/contact/name" } },
        { id: "email", component: "TextField", label: "Email", value: { "@path": "/contact/email" } },
        { id: "tag", component: "TextField", label: "Tag", value: { "@path": "/tags/0" } },
        { id: "other", component: "TextField", label: "Other", value: { "@path": "/other/x" } },
        { id: "saveLabel", component: "Text", text: "Save" },
        {
          id: "save",
          component: "Button",
          child: "saveLabel",
          // Two checks of one path both hold, each bound the tighter.
          "@checks": [
            required("/contact/name"),
            length("/contact/name", { min: 2 }),
            length("/contact/name", { min: 3, max: 9 }),
            required("/tags/0"),
          ],
          action: {
            event: {
              name: "save",
              context: { contact: { "@path": "/contact" }, tags: { "@path": "/tags" }, other: { "@path": "/other" } },
            },
          },
        },
      ],
      { problems: "collect" },
    );
    const filled = { not: { enum: [null, "", []] } };
    expect(problems).toEqual([]);
    expect(events.save).toEqual({
      ...header,
      type: "object",
      properties: {
        contact: {
          type: "object",
          // One checked key is enough to make the object always sent; the unchecked one may be missing.
          properties: { name: { type: "string", ...filled, minLength: 3, maxLength: 9 }, email: { type: "string" } },
          required: ["name"],
        },
        tags: { type: "array", items: { type: "string", ...filled } },
        // Nothing the sender checks is in it, so it may be missing.
        other: { type: "object", properties: { x: { type: "string" } } },
      },
      required: ["contact", "tags"],
      additionalProperties: false,
    });
  });

  it("read a template's item, keep literals exact, type a call by its return, and report two contexts but accept either", () => {
    const { events, problems } = surfaceSchema(
      catalog,
      [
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
        {
          id: "help",
          component: "Button",
          child: "helpLabel",
          action: { event: { name: "open", context: { kind: "help" } } },
        },
      ],
      { problems: "collect" },
    );
    expect(problems).toEqual([
      {
        code: "eventContextsDiffer",
        component: "help",
        message:
          '"open" is sent with different contexts: { id: any, kind: string, title: string } by open, { kind: string } by help; ' +
          "give each its own event name.",
      },
    ]);
    expect(events.open).toEqual({
      ...header,
      anyOf: [
        {
          type: "object",
          // A path or a call with nothing to give is left out; a literal is always there.
          properties: { id: {}, kind: { const: "person" }, title: { type: "string" } },
          required: ["kind"],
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
    expect(validate({ kind: "person" })).toBe(true);
    expect(validate({ id: 7 })).toBe(false);
  });

  it("are absent for an action that calls a function instead", () => {
    const { events } = surfaceSchema(catalog, [
      {
        id: "root",
        component: "Button",
        child: "label",
        action: { functionCall: { "@call": "openUrl", args: { url: "https://a2ui.org" } } },
      },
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

describe("a formatString template", () => {
  const text = (value: unknown): SurfaceComponent => ({
    id: "root",
    component: "Text",
    text: { "@call": "formatString", args: { value } },
  });

  it("reads the paths inside it, and those its calls read, as the renderer does", () => {
    const { populate, unresolved, problems } = surfaceSchema(catalog, [
      text("## ${/origin} to ${formatNumber(value: ${/count}, decimals: 0)} \\${/not}"),
    ]);
    expect(problems).toEqual([]);
    expect(populate.properties).toEqual({ origin: {}, count: { type: "number" } });
    expect(populate.required).toEqual(["origin", "count"]);
    expect(unresolved).toEqual(["/origin"]);
  });

  it("reads a template's relative paths against its item", () => {
    const { populate, problems } = surfaceSchema(catalog, [
      { id: "root", component: "List", children: { componentId: "row", path: "/rows" } },
      { ...text("${name} (${@index(offset: 1)})"), id: "row" },
    ]);
    expect(problems).toEqual([]);
    expect(populate.properties).toEqual({
      rows: { type: "array", items: { type: "object", properties: { name: {} }, required: ["name"] } },
    });
  });

  it("is a problem when the renderer can't read it", () => {
    const { populate, problems } = surfaceSchema(catalog, [text("${/a} ${/open")], { problems: "collect" });
    expect(problems).toEqual([
      {
        code: "invalidExpression",
        component: "root",
        message: `root's formatString can't be read: Unclosed interpolation: missing '}'.`,
      },
    ]);
    expect(populate.properties).toEqual({});
  });

  it("bound, says nothing about what it reads", () => {
    const { populate, problems } = surfaceSchema(catalog, [text({ "@path": "/template" })]);
    expect(problems).toEqual([]);
    expect(populate.properties).toEqual({ template: { type: "string" } });
  });
});

describe("unexpected input", () => {
  const codes = (components: SurfaceComponent[]) =>
    surfaceSchema(catalog, components, { problems: "collect" }).problems.map((problem) => problem.code);

  it("throws by default, listing every problem rather than the first", () => {
    const run = () =>
      surfaceSchema(catalog, [
        { id: "root", component: "Column", children: ["gone", "odd"] },
        { id: "odd", component: "Gizmo" },
      ]);
    expect(run).toThrow(SurfaceSchemaError);
    expect(run).toThrow(
      "The surface has 2 problems:\n" +
        '- [missingChild] root lists the child "gone", which the surface doesn\'t define.\n' +
        '- [unknownComponent] odd is a "Gizmo", which the catalog doesn\'t define.',
    );
  });

  it("can collect problems instead, beside schemas made as well as the input allows", () => {
    const result = surfaceSchema(
      catalog,
      [
        { id: "root", component: "Column", children: ["a", "b"] },
        { id: "a", component: "Text", text: { "@path": "/x" } },
        { id: "b", component: "CheckBox", label: "X", value: { "@path": "/x" } },
      ],
      { problems: "collect" },
    );
    expect(result.problems).toEqual([
      {
        code: "conflictingTypes",
        path: "/x",
        message: '/x is used as {"type":"string"} (a) and as {"type":"boolean"} (b); keeping the first.',
      },
    ]);
    expect(result.populate.properties).toEqual({ x: { type: "string" } });
  });

  it("reports a prop the catalog doesn't declare", () => {
    expect(codes([{ id: "root", component: "Text", text: "Hi", colour: { "@path": "/c" } }])).toEqual([
      "undeclaredProp",
    ]);
  });

  it("accepts the props every component takes, and types accessibility bindings", () => {
    const result = surfaceSchema(catalog, [
      { id: "root", component: "Text", text: "Hi", "@accessibility": { label: { "@path": "/a11y/label" } } },
    ]);
    expect(result.populate.properties).toEqual({
      a11y: { type: "object", properties: { label: { type: "string" } }, required: ["label"] },
    });
  });

  it("reports a binding where the catalog wants a literal", () => {
    expect(codes([{ id: "root", component: "Text", text: "Hi", variant: { "@path": "/v" } }])).toEqual([
      "unexpectedBinding",
    ]);
  });

  it("reports a relative path or @index outside a template, and a path that names nothing", () => {
    expect(
      codes([
        { id: "root", component: "Column", children: ["a", "b", "c"] },
        { id: "a", component: "Text", text: { "@path": "name" } },
        { id: "b", component: "Text", text: { "@call": "formatNumber", args: { value: { "@call": "@index" } } } },
        { id: "c", component: "Text", text: { "@path": "/" } },
      ]),
    ).toEqual(["outsideTemplate", "outsideTemplate", "emptyPath"]);
  });

  it("types @index inside a template", () => {
    const { events } = surfaceSchema(catalog, [
      { id: "root", component: "List", children: { componentId: "row", path: "/rows" } },
      { id: "label", component: "Text", text: "Pick" },
      {
        id: "row",
        component: "Button",
        child: "label",
        action: { event: { name: "pick", context: { at: { "@call": "@index" } } } },
      },
    ]);
    expect(events.pick?.properties).toEqual({ at: { type: "integer", minimum: 0 } });
  });

  it("finds nothing in Object's own names", () => {
    expect(
      codes([
        { id: "root", component: "Column", children: ["a", "b"] },
        { id: "a", component: "constructor" },
        { id: "b", component: "Text", text: { "@call": "toString", args: {} } },
      ]),
    ).toEqual(["unknownComponent", "unknownFunction"]);
  });

  it("reports a function the catalog doesn't define", () => {
    expect(codes([{ id: "root", component: "Text", text: { "@call": "shout", args: { value: "hi" } } }])).toEqual([
      "unknownFunction",
    ]);
  });
});

describe("an object holding a shown and an edited value", () => {
  it("must be supplied, for the value it shows", () => {
    const { populate, problems } = surfaceSchema(
      catalog,
      [
        { id: "root", component: "Column", children: ["shown", "edited"] },
        { id: "shown", component: "Text", text: { "@path": "/form/title" } },
        { id: "edited", component: "TextField", label: "Note", value: { "@path": "/form/note" } },
      ],
      { problems: "collect" },
    );
    expect(problems).toEqual([]);
    expect(populate.required).toEqual(["form"]);
    expect(populate.properties).toEqual({
      form: {
        type: "object",
        properties: { title: { type: "string" }, note: { type: "string" } },
        required: ["title"],
      },
    });
  });
});

describe("a check condition, case by case", () => {
  const v = { "@path": "/v" };
  const call = (name: string, args: object) => ({ "@call": name, args });
  const required = (value: unknown) => call("required", { value });
  const filled = { not: { enum: [null, "", []] } };
  const literal = "root binds a value the catalog says must be written literally.";
  const derive = (component: string, condition: unknown) =>
    surfaceSchema(
      catalog,
      [{ id: "root", component, label: "L", value: v, "@checks": [{ condition, message: "m" }] }],
      { problems: "collect" },
    );
  const cases: [string, unknown, JsonSchemaLike, string[]][] = [
    // A bound argument isn't known until the user acts: under not, it says nothing.
    [
      "not of a regex with a bound pattern",
      call("not", { value: call("regex", { value: v, pattern: { "@path": "/p" } }) }),
      {},
      [literal],
    ],
    [
      "not of a length with a bound bound",
      call("not", { value: call("length", { value: v, min: { "@path": "/m" }, max: 5 }) }),
      {},
      [literal],
    ],
    // A literal argument is known: under not, it holds negated.
    [
      "not of a regex",
      call("not", { value: call("regex", { value: v, pattern: "^a" }) }),
      { not: { pattern: "^a", maxLength: 4096 } },
      [],
    ],
    [
      "not of an email",
      call("not", { value: call("email", { value: v }) }),
      { not: { pattern: "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$" } },
      [],
    ],
    ["not of a required", call("not", { value: required(v) }), { enum: [null, "", []] }, []],
    [
      "not of an and",
      call("not", { value: call("and", { values: [required(v), call("length", { value: v, min: 2 })] }) }),
      { not: { ...filled, minLength: 2 } },
      [],
    ],
    // false never holds, and an or of nothing that holds doesn't either.
    ["an and with false", call("and", { values: [required(v), false] }), { not: {} }, []],
    [
      "an and with an or of falses",
      call("and", { values: [required(v), call("or", { values: [false, false] })] }),
      { not: {} },
      [],
    ],
    // Only and and or read values; any other call says nothing of the path.
    ["values on a call that isn't and or or", call("formatString", { values: [required(v)] }), {}, []],
    ["values on a check", call("required", { value: v, values: [false] }), filled, []],
    [
      "an and with a call that isn't a check",
      call("and", { values: [required(v), call("formatString", { value: v })] }),
      filled,
      [],
    ],
    // A path the surface reads already is reported once, by that reading.
    [
      "a check of a relative path",
      required({ "@path": "rel" }),
      {},
      ['root reads "rel", a relative path outside a template; write it as "/rel".'],
    ],
    [
      "an and with a check of a relative path",
      call("and", { values: [required(v), required({ "@path": "rel" })] }),
      filled,
      ['root reads "rel", a relative path outside a template; write it as "/rel".'],
    ],
    // Each check's type holds: a number check of a text field fails whatever it holds.
    [
      "a numeric and a length check of one path",
      call("and", { values: [call("numeric", { value: v, min: 0 }), call("length", { value: v, min: 1 })] }),
      { allOf: [{ type: "string" }, { type: "number" }], minimum: 0, minLength: 1 },
      ['/v is used as {"type":"string"} (root) and as {"type":"number"} (root); keeping the first.'],
    ],
    [
      "a length of a fraction",
      call("length", { value: v, min: 1.5 }),
      {},
      ["root's length check has min and max that aren't whole numbers of 0 or more."],
    ],
    [
      "a length below 0",
      call("length", { value: v, min: -1 }),
      {},
      ["root's length check has min and max that aren't whole numbers of 0 or more."],
    ],
  ];
  type JsonSchemaLike = Record<string, unknown>;

  it.each(cases)("reads %s", (_, condition, schema, problems) => {
    const result = derive("TextField", condition);
    expect(result.problems.map((problem) => problem.message)).toEqual(problems);
    expect(result.submit.properties).toEqual({ v: { type: "string", ...schema } });
  });

  it("reads a numeric check's bounds as any numbers", () => {
    const result = derive("Slider", call("numeric", { value: v, min: 1.5, max: -2 }));
    expect(result.problems).toEqual([]);
    expect(result.submit.properties).toEqual({ v: { type: "number", minimum: 1.5, maximum: -2 } });
    expect(
      derive("Slider", call("numeric", { value: v, min: "x" })).problems.map((problem) => problem.message),
    ).toEqual(["root's numeric check has min and max that aren't numbers."]);
  });
});

describe("an event's context, at its edges", () => {
  const button = (id: string, context: unknown) => ({
    id,
    component: "Button",
    child: "label",
    action: { event: { name: "go", context } },
  });
  const derive = (...components: object[]) =>
    surfaceSchema(
      catalog,
      [
        { id: "root", component: "Column", children: components.map((component) => (component as { id: string }).id) },
        { id: "label", component: "Text", text: "Go" },
        ...components,
      ] as SurfaceComponent[],
      { problems: "collect" },
    );
  const header = { $schema: "https://json-schema.org/draft/2020-12/schema" };
  const nested = (depth: number) => {
    let value: unknown = 1;
    for (let level = 0; level < depth; level += 1) value = { a: value };
    return value;
  };

  it("types a literal up to 101 objects deep, and no deeper", () => {
    const deepest = derive(button("b", { d: nested(101) }));
    expect(deepest.problems).toEqual([]);
    expect(deepest.events.go).toMatchObject({ properties: { d: { const: nested(101) } } });
    const deeper = derive(button("b", { d: nested(102) }));
    expect(deeper.problems.map((problem) => problem.message)).toEqual([
      "b sends a value nested more than 100 levels deep, which isn't typed.",
    ]);
    expect(deeper.events.go).toMatchObject({ properties: { d: {} } });
  });

  it("resolves an object with an escaped @ key, which unescapes it", () => {
    expect(derive(button("b", { o: { a: 1, "@@x": 2 } })).events.go).toEqual({
      ...header,
      type: "object",
      properties: {
        o: {
          type: "object",
          properties: { a: { const: 1 }, "@x": { const: 2 } },
          required: ["a", "@x"],
          additionalProperties: false,
        },
      },
      required: ["o"],
      additionalProperties: false,
    });
  });

  it("leaves out a value holding a key the renderer refuses, however deep", () => {
    for (const value of [{ a: { "@x": 1 } }, [{ "@x": 1 }]]) {
      const result = derive(button("b", { o: value }));
      expect(result.problems.map((problem) => problem.message)).toEqual([
        'b sends a value with the key "@x", which the renderer refuses; write "@@x" for a key that starts with @.',
      ]);
      expect(result.events.go).toEqual({ ...header, type: "object", properties: {}, additionalProperties: false });
    }
  });

  it("names the first few shapes that differ, and counts the rest", () => {
    const result = derive(...[0, 1, 2, 3, 4, 5, 6].map((i) => button(`b${i}`, { [`k${i}`]: 1 })));
    expect(result.problems).toEqual([
      {
        code: "eventContextsDiffer",
        component: "b1",
        message:
          '"go" is sent with different contexts: { k0: number } by b0, { k1: number } by b1, { k2: number } by b2, ' +
          "{ k3: number } by b3, { k4: number } by b4, and 2 more; give each its own event name.",
      },
    ]);
  });

  it("sends an @index only from inside a template", () => {
    const result = derive(button("b", { i: { "@call": "@index" } }));
    expect(result.problems.map((problem) => problem.message)).toEqual(["b calls @index outside a template."]);
    expect(result.events.go).toEqual({
      ...header,
      type: "object",
      properties: { i: { type: "integer", minimum: 0 } },
      additionalProperties: false,
    });
  });

  it("reads a template only in formatString's value", () => {
    const result = derive(
      { id: "t", component: "Text", text: { "@call": "formatString" } },
      { id: "u", component: "Text", text: { "@call": "formatNumber", args: { value: "${/x}" } } },
    );
    expect(result.populate.properties).toEqual({});
  });
});
