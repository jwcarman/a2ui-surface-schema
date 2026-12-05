// The valueSchema annotations, read as the extension's own schema reads them: every case is checked against Ajv.
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import extension from "../schema/value-schema.schema.json";
import { checkedCatalog, checkedComponent, checkedFunction, checkedSidecar } from "../src/annotations";
import { seeded } from "./seeded";

const ajv = new Ajv2020({ strict: false });
ajv.addSchema(extension);
const valid = (def: string, value: unknown) => ajv.validate(`${extension.$id}#/$defs/${def}`, value);

/** What the checker keeps of a value, and what it says it dropped. */
function check(read: (value: unknown, report: (place: string, why: string) => void) => unknown, value: unknown) {
  const reports: string[] = [];
  const kept = read(value, (place, why) => reports.push(`${place}: ${why}`));
  return { kept, reports };
}

const READERS = {
  Sidecar: (value: unknown, report: (place: string, why: string) => void) => checkedSidecar(value, report),
  ComponentExtension: (value: unknown, report: (place: string, why: string) => void) =>
    checkedComponent(value, "X", report),
  FunctionExtension: (value: unknown, report: (place: string, why: string) => void) =>
    checkedFunction(value, "f", report),
  CatalogExtension: (value: unknown, report: (place: string, why: string) => void) => checkedCatalog(value, report),
};

describe("an annotation", () => {
  it("is kept whole and not reported when the extension's schema accepts it", () => {
    const bind = {
      type: { array: "text" },
      select: ["/a", "/b"],
      cases: { x: "number", y: { type: "string" } },
      when: [{ match: { "/on": true, "/n": null }, type: "date" }],
      default: "text",
      nullable: true,
      mode: "readWrite",
      constraints: { minimum: { "@prop": "/min" } },
      fields: [{ name: "/columns/*/field", select: "/columns/*/format", optional: true, nullable: false }],
      container: "array",
    };
    const sidecar = {
      catalogId: "c",
      version: "1",
      types: { x: { type: "string" } },
      components: { X: { binds: { value: bind }, templates: { rowActions: "rows" } } },
      functions: { f: { args: { value: { type: "date" } } } },
    };
    expect(valid("Sidecar", sidecar)).toBe(true);
    expect(check(READERS.Sidecar, sidecar)).toEqual({ kept: sidecar, reports: [] });
  });

  it("is dropped piece by piece, saying where and why", () => {
    expect(
      check(READERS.Sidecar, {
        catalogId: "c",
        version: 2,
        extra: true,
        types: { ok: {}, bad: null },
        components: {
          A: null,
          B: { binds: { ok: {}, typo: { tpye: "number" }, mode: { mode: "edit" } }, templates: { r: 5 } },
          C: { binds: [] },
        },
        functions: { f: { args: { v: { type: 5 } } }, g: { arg: {} } },
      }),
      // Strict: a dropped piece leaves no key behind, not even one holding undefined.
    ).toStrictEqual({
      kept: {
        catalogId: "c",
        types: { ok: {} },
        components: { B: { binds: { ok: {} }, templates: {} }, C: {} },
        functions: { f: { args: {} }, g: {} },
      },
      reports: [
        "the sidecar's version: it isn't \"1\"",
        'the sidecar: "extra" isn\'t a key the extension has',
        "the sidecar's types.bad: it isn't an object",
        "the sidecar's components.A: it isn't an object",
        "the sidecar's components.B.binds.typo: \"tpye\" isn't a key the extension has",
        "the sidecar's components.B.binds.mode: its mode isn't read, write or readWrite",
        "the sidecar's components.B.templates.r: it isn't a prop's name",
        "the sidecar's components.C.binds: it isn't an object",
        "the sidecar's functions.f.args.v: its type isn't a type",
        "the sidecar's functions.g: \"arg\" isn't a key the extension has",
      ],
    });
  });

  it("isn't a sidecar unless it's an object with a catalogId", () => {
    for (const value of [null, 5, "c", [], {}, { catalogId: 7 }]) {
      expect(check(READERS.Sidecar, value)).toEqual({
        kept: undefined,
        reports: ['the sidecar: it isn\'t an object with a string "catalogId"'],
      });
    }
  });

  it("on a component or a function names it", () => {
    expect(check(READERS.ComponentExtension, { binds: { v: { when: {} } } }).reports).toEqual([
      "X's annotation binds.v: its when isn't a list of rules, each a match and a type",
    ]);
    expect(check(READERS.FunctionExtension, 5).reports).toEqual(["f's annotation: it isn't an object"]);
    expect(check(READERS.CatalogExtension, { types: [] }).reports).toEqual([
      "the catalog's annotation types: it isn't an object",
    ]);
    expect(check(READERS.ComponentExtension, 5).reports).toEqual(["X's annotation: it isn't an object"]);
    expect(check(READERS.CatalogExtension, 5).reports).toEqual(["the catalog's annotation: it isn't an object"]);
    expect(check(READERS.FunctionExtension, { args: { v: 5 } }).reports).toEqual([
      "f's annotation args.v: it isn't an object",
    ]);
  });

  // One flaw at a time, in an otherwise valid bind, so that no flaw hides another.
  const FLAWED: [bind: unknown, why: string][] = [
    [5, "it isn't an object"],
    [{ tpye: "text" }, '"tpye" isn\'t a key the extension has'],
    [{ name: "/a" }, '"name" isn\'t a key the extension has'],
    [{ type: 5 }, "its type isn't a type"],
    [{ type: { array: 5 } }, "its type isn't a type"],
    [{ type: { array: "text", items: {} } }, "its type isn't a type"],
    [{ default: 5 }, "its default isn't a type"],
    [{ container: 5 }, "its container isn't a type"],
    [{ select: 5 }, "its select isn't a pointer or a list of them"],
    [{ select: [] }, "its select isn't a pointer or a list of them"],
    [{ select: ["/a", 5] }, "its select isn't a pointer or a list of them"],
    [{ cases: 5 }, "its cases aren't types by value"],
    [{ cases: { a: "text", b: 5 } }, "its cases aren't types by value"],
    [{ when: {} }, "its when isn't a list of rules, each a match and a type"],
    [{ when: [5] }, "its when isn't a list of rules, each a match and a type"],
    [{ when: [{ match: {}, type: "text", x: 1 }] }, "its when isn't a list of rules, each a match and a type"],
    [{ when: [{ match: 5, type: "text" }] }, "its when isn't a list of rules, each a match and a type"],
    [{ when: [{ match: { a: "s", b: {} }, type: "text" }] }, "its when isn't a list of rules, each a match and a type"],
    [{ when: [{ match: {} }] }, "its when isn't a list of rules, each a match and a type"],
    [{ when: [{ type: "text" }] }, "its when isn't a list of rules, each a match and a type"],
    [{ when: [{ match: {}, type: 5 }] }, "its when isn't a list of rules, each a match and a type"],
    [{ when: [{ match: {}, type: "text" }, 5] }, "its when isn't a list of rules, each a match and a type"],
    [{ nullable: "yes" }, "its nullable isn't true or false"],
    [{ mode: "edit" }, "its mode isn't read, write or readWrite"],
    [{ constraints: 5 }, "its constraints aren't an object"],
    [{ fields: {} }, "its fields aren't a list"],
    [{ fields: [5] }, "its fields[0]: it isn't an object"],
    [{ fields: [{ name: "/a" }, {}] }, "its fields[1]: its name isn't a pointer"],
    [{ fields: [{ name: 5 }] }, "its fields[0]: its name isn't a pointer"],
    [{ fields: [{ name: "/a", optional: "yes" }] }, "its fields[0]: its optional isn't true or false"],
    [{ fields: [{ name: "/a", mode: "read" }] }, 'its fields[0]: "mode" isn\'t a key the extension has'],
  ];

  it.each(FLAWED)("refuses the bind %j, as the extension's schema does", (bind, why) => {
    expect(valid("BindAnnotation", bind)).toBe(false);
    expect(check(READERS.ComponentExtension, { binds: { v: bind } })).toStrictEqual({
      kept: { binds: {} },
      reports: [`X's annotation binds.v: ${why}`],
    });
  });

  const SOUND: unknown[] = [
    { mode: "read" },
    { mode: "write" },
    { mode: "readWrite" },
    { type: {} },
    { type: { array: { array: "text" } } },
    { select: ["/a", "/b"] },
    { cases: { a: "text", b: { array: "number" } } },
    {
      when: [
        { match: { a: "s", b: 1, c: true, d: null }, type: "text" },
        { match: {}, type: "number" },
      ],
    },
    { nullable: false },
    { constraints: {} },
    { fields: [{ name: "/a", optional: true, nullable: true, type: "text" }, { name: "/b" }] },
  ];

  it.each(SOUND)("keeps the bind %j, as the extension's schema does", (bind) => {
    expect(valid("BindAnnotation", bind)).toBe(true);
    expect(check(READERS.ComponentExtension, { binds: { v: bind } })).toStrictEqual({
      kept: { binds: { v: bind } },
      reports: [],
    });
  });

  it("keeps only what the extension's schema accepts, and keeps all of what it accepts", () => {
    const { random, pick } = seeded(11);
    const odd = () => pick<unknown>([null, 5, true, "s", [], {}, ["/a"], { array: 5 }, { array: "t" }]);
    const maybe = (make: () => unknown) => (random(5) === 0 ? odd() : make());
    const typeRef = (): unknown =>
      maybe(() => pick<() => unknown>([() => "text", () => ({ array: typeRef() }), () => ({ type: "string" })])());
    const keyed = (make: () => unknown) =>
      maybe(() =>
        Object.fromEntries(
          [
            ["a", make()],
            ["b", make()],
          ].slice(random(3)),
        ),
      );
    const listOf = (make: () => unknown) => maybe(() => [make(), make()].slice(random(3)));
    const some = (make: Record<string, () => unknown>) =>
      maybe(() =>
        Object.fromEntries(
          Object.entries(make)
            .filter(() => random(3) === 0)
            .map(([key, value]) => [key, value()]),
        ),
      );
    const when = () =>
      listOf(() => some({ match: () => keyed(() => pick<unknown>(["s", 1, true, null, {}])), type: typeRef }));
    const common = {
      type: typeRef,
      select: () => maybe(() => pick<unknown>(["/a", ["/a"], []])),
      cases: () => keyed(typeRef),
      when,
      default: typeRef,
      nullable: () => maybe(() => true),
      tpye: () => "x",
    };
    const field = () => some({ ...common, name: () => maybe(() => "/n"), optional: () => maybe(() => false) });
    const bind = () =>
      some({
        ...common,
        mode: () => maybe(() => pick(["read", "write", "readWrite", "edit"])),
        constraints: () => maybe(() => ({ minimum: 1 })),
        fields: () => listOf(field),
        container: typeRef,
      });
    const component = () => some({ binds: () => keyed(bind), templates: () => keyed(() => maybe(() => "rows")) });
    const fn = () => some({ args: () => keyed(bind), arg: () => ({}) });
    const types = () => keyed(() => maybe(() => ({ type: "string" })));
    const catalog = () => some({ version: () => maybe(() => pick<unknown>(["1", "2"])), types });
    const sidecar = () =>
      some({
        catalogId: () => maybe(() => "c"),
        version: () => maybe(() => "1"),
        types,
        components: () => keyed(component),
        functions: () => keyed(fn),
      });
    const makers = {
      Sidecar: sidecar,
      ComponentExtension: component,
      FunctionExtension: fn,
      CatalogExtension: catalog,
    };
    const seen = { valid: 0, invalid: 0 };
    for (let run = 0; run < 20_000; run += 1) {
      for (const [def, make] of Object.entries(makers)) {
        const value = make();
        const { kept, reports } = check(READERS[def as keyof typeof READERS], structuredClone(value));
        const label = `${def} ${JSON.stringify(value)}`;
        if (valid(def, value)) {
          seen.valid += 1;
          expect({ kept, reports }, label).toEqual({ kept: value, reports: [] });
        } else {
          seen.invalid += 1;
          expect(reports.length, label).toBeGreaterThan(0);
        }
        if (kept !== undefined) expect(valid(def, kept), `${label} kept ${JSON.stringify(kept)}`).toBe(true);
      }
    }
    // Both kinds, plenty of each.
    expect(Math.min(seen.valid, seen.invalid)).toBeGreaterThan(10_000);
  });
});
