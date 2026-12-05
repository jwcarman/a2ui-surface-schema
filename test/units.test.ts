// The building blocks on their own: JSON Pointers, value types, the node tree and the error, each checked exactly.
import { describe, expect, it } from "vitest";
import { SurfaceSchemaError } from "../src";
import { baseOf, ITEMS, matchAll, pathKeys, pointerOf, valueAt } from "../src/pointer";
import {
  arrayNode,
  insert,
  leaf,
  lookup,
  merge,
  objectNode,
  populateSchema,
  submitSchema,
  unresolvedPaths,
  type Node,
} from "../src/tree";
import { DEFAULT_VALUE_TYPES, resolver } from "../src/valueTypes";
import type { Problem } from "../src/types";

describe("pointers", () => {
  it("unescape a path's keys and read a relative one against its scope", () => {
    expect(pathKeys("/a~1b/c~0d//e", "")).toEqual(["a/b", "c~d", "e"]);
    // A written * is a key, as the renderer reads it; a template's items are ITEMS.
    expect(pathKeys("name", "/rows/*")).toEqual(["rows", "*", "name"]);
    expect(pathKeys("name", baseOf(["a/b", "c~d", "*"]))).toEqual(["a/b", "c~d", "*", ITEMS, "name"]);
  });

  it("write keys back as a path, a template's items as *", () => {
    expect(pointerOf(["a/b", ITEMS, "c~d"])).toBe("/a~1b/*/c~0d");
    expect(pointerOf([])).toBe("");
  });

  it("match every item a star reaches, with the indexes it took", () => {
    const root = { rows: [{ cells: ["a", "b"] }, { cells: ["c"] }], byKey: { x: 1, y: 2 } };
    expect(matchAll(root, "/rows/*/cells/*")).toEqual([
      { value: "a", stars: [0, 0] },
      { value: "b", stars: [0, 1] },
      { value: "c", stars: [1, 0] },
    ]);
    expect(matchAll(root, "byKey/*")).toEqual([
      { value: 1, stars: [0] },
      { value: 2, stars: [1] },
    ]);
  });

  it("match nothing past a scalar, a null or a missing key", () => {
    expect(matchAll({ a: 5 }, "/a/*")).toEqual([]);
    expect(matchAll({ a: null }, "/a/*")).toEqual([]);
    expect(matchAll({ a: "text" }, "/a/length")).toEqual([]);
    expect(matchAll({ a: null }, "/a/b")).toEqual([]);
    expect(matchAll({}, "/toString")).toEqual([]);
    expect(matchAll({ a: 1 }, "/b")).toEqual([]);
  });

  it("read the value each star's index picks", () => {
    const root = { rows: [{ cells: [1, 2] }, { cells: [3, 4] }], byKey: { x: "X", y: "Y" } };
    expect(valueAt(root, "/rows/*/cells/*", [1, 0])).toBe(3);
    expect(valueAt(root, "/rows/*/cells/*", [0, 1])).toBe(2);
    expect(valueAt(root, "/byKey/*", [1])).toBe("Y");
    expect(valueAt(root, "/rows/*", [])).toBeUndefined();
    expect(valueAt({ a: null }, "/a/b", [])).toBeUndefined();
    expect(valueAt({ a: "text" }, "/a/length", [])).toBeUndefined();
    expect(valueAt({}, "/constructor", [])).toBeUndefined();
    expect(valueAt({ a: { b: 1 } }, "a/b", [])).toBe(1);
  });
});

describe("value types", () => {
  it("default to these", () => {
    expect(DEFAULT_VALUE_TYPES).toEqual({
      any: {},
      text: { type: "string" },
      id: { type: "string" },
      email: { type: "string", format: "email" },
      url: { type: "string", format: "uri" },
      date: { type: "string", format: "date" },
      time: { type: "string", pattern: "^\\d{2}:\\d{2}(:\\d{2})?$" },
      dateTime: { type: "string", format: "date-time" },
      number: { type: "number" },
      integer: { type: "integer" },
      boolean: { type: "boolean" },
      textList: { type: "array", items: { type: "string" } },
    });
  });

  it("resolve names, arrays of a type and inline schemas, each a copy", () => {
    const unknown: string[] = [];
    const resolve = resolver({ money: { type: "integer" } }, (name) => unknown.push(name));
    expect(resolve("money")).toEqual({ type: "integer" });
    expect(resolve({ array: "date" })).toEqual({ type: "array", items: { type: "string", format: "date" } });
    expect(resolve({ array: "text", description: "not an array ref" })).toEqual({
      array: "text",
      description: "not an array ref",
    });
    expect(resolve({ type: "null" })).toEqual({ type: "null" });
    expect(resolve("toString")).toEqual({});
    expect(unknown).toEqual(["toString"]);
    const copy = resolve("textList");
    (copy.items as Record<string, unknown>).type = "number";
    expect(resolve("textList")).toEqual({ type: "array", items: { type: "string" } });
  });
});

const problems = (): Problem[] => [];
const string = (source: string, use = {}) => leaf({ type: "string" }, { source, ...use });
const any = (source: string, use = {}) => leaf({}, { source, ...use });

describe("merging", () => {
  it("combines how each use reads, writes, requires and allows a node", () => {
    const merged = merge(
      "/a",
      string("x", { reads: true, optional: true }),
      string("y", { writes: true, required: true }),
      problems(),
    );
    expect(merged).toMatchObject({
      reads: true,
      writes: true,
      required: true,
      optional: false,
      sources: new Set(["x", "y"]),
    });
    const reversed = merge(
      "/a",
      string("y", { writes: true }),
      string("x", { reads: true, optional: true }),
      problems(),
    );
    expect(reversed).toMatchObject({ reads: true, writes: true, required: false, optional: false });
    expect(merge("/a", string("x", { optional: true }), string("x", { optional: true }), problems())).toMatchObject({
      reads: false,
      optional: true,
      sources: new Set(["x"]),
    });
  });

  it("allows null only where both typed uses allow it; an untyped use defers", () => {
    const nullable = (source: string) => leaf({ type: "string" }, { source }, true);
    const at = (a: Node, b: Node) => (merge("/a", a, b, problems()) as { nullable: boolean }).nullable;
    expect(at(nullable("x"), string("y"))).toBe(false);
    expect(at(string("x"), nullable("y"))).toBe(false);
    expect(at(nullable("x"), nullable("y"))).toBe(true);
    expect(at(any("x"), nullable("y"))).toBe(true);
    expect(at(nullable("x"), any("y"))).toBe(true);
    expect(at(leaf({}, { source: "x" }, true), string("y"))).toBe(false);
    expect(at(string("x"), leaf({}, { source: "y" }, true))).toBe(false);
  });

  it("keeps the tighter bound and both of any other differing constraint", () => {
    const a = leaf({ type: "number" }, { source: "a" });
    a.constraints = {
      minimum: 1,
      maximum: 9,
      exclusiveMinimum: 0,
      exclusiveMaximum: 10,
      minLength: 1,
      maxLength: 5,
      minItems: 2,
      maxItems: 4,
      format: "x",
    };
    const b = leaf({ type: "number" }, { source: "b" });
    b.constraints = {
      minimum: 3,
      maximum: 7,
      exclusiveMinimum: 2,
      exclusiveMaximum: 8,
      minLength: 0,
      maxLength: 9,
      minItems: 1,
      maxItems: 3,
      format: "y",
      multipleOf: 2,
    };
    const merged = merge("/n", a, b, problems()) as { constraints: Record<string, unknown> };
    expect(merged.constraints).toEqual({
      minimum: 3,
      maximum: 7,
      exclusiveMinimum: 2,
      exclusiveMaximum: 8,
      minLength: 1,
      maxLength: 5,
      minItems: 2,
      maxItems: 3,
      format: "x",
      multipleOf: 2,
      allOf: [{ format: "y" }],
    });
    const c = leaf({ type: "number" }, { source: "c" });
    c.constraints = { allOf: [{ pattern: "p" }], format: "x" };
    expect((merge("/n", c, a, problems()) as { constraints: Record<string, unknown> }).constraints.allOf).toEqual([
      { pattern: "p" },
    ]);
  });

  it("keeps a structure when an untyped use meets it, either way round", () => {
    const list = arrayNode(string("list"), "list");
    expect(merge("/a", list, any("ctx", { reads: true }), problems())).toMatchObject({
      kind: "array",
      reads: true,
      sources: new Set(["list", "ctx"]),
    });
    expect(merge("/a", any("ctx", { reads: true }), list, problems())).toMatchObject({
      kind: "array",
      reads: true,
      sources: new Set(["ctx", "list"]),
    });
    const object = objectNode("o");
    expect(merge("/a", any("ctx"), object, problems()).kind).toBe("object");
  });

  it("merges arrays item by item, reporting where items conflict", () => {
    const found = problems();
    const merged = merge(
      "/a",
      arrayNode(string("x"), "x"),
      arrayNode(leaf({ type: "number" }, { source: "y" }), "y"),
      found,
    );
    expect(merged).toMatchObject({ kind: "array", items: { schema: { type: "string" } } });
    expect(found).toEqual([
      {
        code: "conflictingTypes",
        path: "/a/*",
        message: '/a/* is used as {"type":"string"} (x) and as {"type":"number"} (y); keeping the first.',
      },
    ]);
  });

  it("reports an object meeting an array, at the root as /", () => {
    const found = problems();
    const merged = merge("", objectNode("x"), arrayNode(string("y"), "y"), found);
    expect(merged.kind).toBe("object");
    expect(found).toEqual([
      {
        code: "conflictingTypes",
        path: "/",
        message: "/ is used as an object (x) and as an array (y); keeping the first.",
      },
    ]);
    const reversed = problems();
    merge("/c", arrayNode(string("y"), "y"), objectNode("x"), reversed);
    expect(reversed[0]?.message).toBe("/c is used as an array (y) and as an object (x); keeping the first.");
    const many = problems();
    merge(
      "/d",
      string("a"),
      merge("/d", leaf({ type: "number" }, { source: "b" }), leaf({ type: "number" }, { source: "c" }), problems()),
      many,
    );
    expect(many[0]?.message).toBe(
      '/d is used as {"type":"string"} (a) and as {"type":"number"} (b, c); keeping the first.',
    );
    const twice = problems();
    merge("/b", arrayNode(string("y"), "y"), string("x"), twice);
    expect(twice[0]?.message).toBe('/b is used as an array (y) and as {"type":"string"} (x); keeping the first.');
  });

  it("keeps the narrower of two types some value has, or both, and reports types no value has", () => {
    const refined = (a: Record<string, unknown>, b: Record<string, unknown>) => {
      const found = problems();
      const node = merge("/v", leaf(a, { source: "a" }), leaf(b, { source: "b" }), found);
      return found.length > 0 ? "conflict" : (node as { schema: unknown }).schema;
    };
    const date = { type: "string", format: "date" };
    const temporal = { anyOf: [date, { type: "string", format: "date-time" }] };
    // A bare type gives way to a narrower one, whichever comes first.
    expect(refined({ type: "string" }, temporal)).toEqual(temporal);
    expect(refined(temporal, { type: "string" })).toEqual(temporal);
    expect(refined({ type: "number" }, { type: "integer" })).toEqual({ type: "integer" });
    expect(refined({ type: ["string", "number"] }, { type: "string" })).toEqual({ type: "string" });
    expect(refined({ type: "string" }, { type: ["string", "null"] })).toEqual({ type: "string" });
    expect(refined({ type: "string" }, { enum: ["a", "b"] })).toEqual({ enum: ["a", "b"] });
    expect(refined({ type: "boolean" }, { const: true })).toEqual({ const: true });
    expect(refined({ type: "string" }, { oneOf: [date] })).toEqual({ oneOf: [date] });
    expect(refined({ type: "null" }, { const: null })).toEqual({ const: null });
    expect(refined({ type: "array" }, { const: [1] })).toEqual({ const: [1] });
    expect(refined(date, { ...date })).toEqual(date);
    // Otherwise both hold, the earlier first.
    expect(refined({ type: ["integer", "boolean"] }, { type: "number" })).toEqual({
      allOf: [{ type: ["integer", "boolean"] }, { type: "number" }],
    });
    expect(refined({ type: "number" }, { type: ["integer", "boolean"] })).toEqual({
      allOf: [{ type: "number" }, { type: ["integer", "boolean"] }],
    });
    expect(refined({ type: "integer" }, { type: "number", minimum: 1 })).toEqual({
      allOf: [{ type: "integer" }, { type: "number", minimum: 1 }],
    });
    expect(refined({ type: "string" }, { format: "date" })).toEqual({
      allOf: [{ type: "string" }, { format: "date" }],
    });
    expect(refined({ anyOf: [date, { format: "x" }] }, { type: "string" })).toEqual({
      allOf: [{ anyOf: [date, { format: "x" }] }, { type: "string" }],
    });
    expect(refined({ type: "integer", minimum: 0 }, { type: "number" })).toEqual({ type: "integer", minimum: 0 });
    // Types no value has.
    expect(refined({ type: "string" }, { type: "number" })).toBe("conflict");
    expect(refined({ type: "integer" }, { type: "string" })).toBe("conflict");
    expect(refined({ enum: [1] }, { const: null })).toBe("conflict");
    expect(refined({ const: [1] }, { type: "object" })).toBe("conflict");
    expect(refined({ type: "number" }, temporal)).toBe("conflict");
  });

  it("inserts a node under every key of a path, labelled with its sources", () => {
    const node = merge("", string("a", { reads: true }), string("b"), problems());
    const root = insert(objectNode(""), ["rows", ITEMS, "name"], node, problems());
    const rows = root.props.get("rows");
    expect(rows).toMatchObject({
      kind: "array",
      sources: new Set(["a, b"]),
      items: { kind: "object", sources: new Set(["a, b"]) },
    });
    expect(lookup(root, ["rows", ITEMS, "name"])).toBe(node);
    expect(lookup(root, ["rows"])).toBe(rows);
    expect(lookup(root, ["rows", "name"])).toBeUndefined();
    expect(lookup(root, ["rows", ITEMS, ITEMS])).toBeUndefined();
    expect(lookup(root, ["rows", ITEMS, "name", "deeper"])).toBeUndefined();
    expect(lookup(root, ["missing", "x"])).toBeUndefined();
  });
});

describe("writing out", () => {
  it("adds null to a nullable leaf's type, or offers it beside a schema with none", () => {
    const write = (schema: Record<string, unknown>) => populateSchema(leaf(schema, { source: "s" }, true));
    expect(write({ type: "string" })).toEqual({ type: ["string", "null"] });
    expect(write({})).toEqual({});
    expect(write({ enum: ["a"] })).toEqual({ anyOf: [{ enum: ["a"] }, { type: "null" }] });
    expect(write({ type: ["string", "number"] })).toEqual({ type: ["string", "number", "null"] });
    expect(write({ type: ["string", "null"] })).toEqual({ type: ["string", "null"] });
    expect(write({ type: "string", enum: ["a"] })).toEqual({
      anyOf: [{ type: "string", enum: ["a"] }, { type: "null" }],
    });
    expect(write({ type: ["string"], const: "a" })).toEqual({
      anyOf: [{ type: ["string"], const: "a" }, { type: "null" }],
    });
  });

  it("requires what is read and not written, at any depth, unless optional", () => {
    const root = objectNode("");
    root.props.set("shown", string("s", { reads: true }));
    root.props.set("edited", string("s", { reads: true, writes: true }));
    root.props.set("maybe", string("s", { reads: true, optional: true }));
    const list = arrayNode(string("s", { reads: true }), "s");
    root.props.set("list", list);
    const nested = objectNode("s");
    nested.props.set("inner", string("s", { reads: true }));
    root.props.set("nested", nested);
    root.props.set("unused", string("s"));
    expect(populateSchema(root).required).toEqual(["shown", "list", "nested"]);
    expect(populateSchema(objectNode(""))).toEqual({ type: "object", properties: {} });
  });

  it("submits only what is written, requiring what a check requires", () => {
    const root = objectNode("");
    root.props.set("shown", string("s", { reads: true }));
    root.props.set("edited", string("s", { writes: true }));
    root.props.set("needed", string("s", { writes: true, required: true }));
    root.props.set("requiredOnly", string("s", { required: true }));
    root.props.set("rows", arrayNode(string("s", { writes: true, required: true }), "s"));
    const nested = objectNode("s");
    nested.props.set("inner", string("s", { writes: true, required: true }));
    root.props.set("nested", nested);
    const plain = objectNode("s");
    plain.props.set("inner", string("s", { writes: true }));
    root.props.set("plain", plain);
    root.props.set("plainRows", arrayNode(string("s", { writes: true }), "s"));
    expect(submitSchema(root)).toEqual({
      type: "object",
      properties: {
        edited: { type: "string" },
        needed: { type: "string" },
        rows: { type: "array", items: { type: "string" } },
        nested: { type: "object", properties: { inner: { type: "string" } }, required: ["inner"] },
        plain: { type: "object", properties: { inner: { type: "string" } } },
        plainRows: { type: "array", items: { type: "string" } },
      },
      required: ["needed", "rows", "nested"],
    });
  });

  it("lists untyped leaves, the root as /", () => {
    const root = objectNode("");
    root.props.set("a", any("s"));
    root.props.set("rows", arrayNode(any("s"), "s"));
    root.props.set("b", string("s"));
    expect(unresolvedPaths(root)).toEqual(["/a", "/rows/*"]);
    expect(unresolvedPaths(any("s"))).toEqual(["/"]);
  });
});

describe("SurfaceSchemaError", () => {
  it("lists every problem, counting them", () => {
    const one = new SurfaceSchemaError([{ code: "emptyPath", message: "m1" }]);
    expect(one.message).toBe("The surface has 1 problem:\n- [emptyPath] m1");
    expect(one.name).toBe("SurfaceSchemaError");
    const two = new SurfaceSchemaError([
      { code: "emptyPath", message: "m1" },
      { code: "unknownFunction", message: "m2" },
    ]);
    expect(two.message).toBe("The surface has 2 problems:\n- [emptyPath] m1\n- [unknownFunction] m2");
    expect(two.problems).toHaveLength(2);
  });
});
