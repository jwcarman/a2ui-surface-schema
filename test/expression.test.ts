// A formatString template read as the renderer reads it: every case is checked against web_core's own parser.
import { describe, expect, it } from "vitest";
import { ExpressionParser } from "@a2ui/web_core/expressions";
import { ExpressionError, parseTemplate } from "../src/expression";
import { seeded } from "./seeded";

/** web_core's parts, adapted as its v1.0 formatString adapts them (a catalogId aside). */
function adapt(part: unknown): unknown {
  if (typeof part !== "object" || part === null) return part;
  const node = part as { path?: string; call?: string; args?: Record<string, unknown> };
  if (typeof node.path === "string") return { "@path": node.path };
  const args = Object.fromEntries(Object.entries(node.args ?? {}).map(([key, value]) => [key, adapt(value)]));
  return { "@call": node.call, args };
}

function theirs(input: string): unknown {
  try {
    return new ExpressionParser().parse(input).map(adapt);
  } catch (error) {
    return { error: (error as Error).message };
  }
}

function ours(input: string): unknown {
  try {
    return parseTemplate(input);
  } catch (error) {
    expect(error).toBeInstanceOf(ExpressionError);
    return { error: (error as Error).message };
  }
}

const cases = [
  "",
  "plain text",
  "## ${/origin} to ${formatDate(value: ${/when}, format: 'E')}",
  "${name}",
  "${ /a/b }",
  "${./x}",
  "${a-1.b}",
  "${@index()}",
  "${@index(offset: 1)}",
  "${@}",
  "${@1()}",
  "${@foo}",
  "\\${not} ${/yes}",
  "a\\$b",
  "${'str}ing'}",
  '${"say \\"hi\\""}',
  "${'a\\nb\\tc\\rd\\qe'}",
  "${'unclosed}",
  "${'end\\",
  "${/open",
  "${}",
  "${  }",
  "${true} ${false} ${null} ${trueish}",
  // One number to a template: a template stops at its first refusal, which would hide the rest.
  ...[
    "1",
    "12",
    "-2.5",
    "+.5",
    ".25",
    "+12",
    "1.25",
    "12.5",
    "1e3",
    "1e10",
    "1E-2",
    "1e+2",
    "-0",
    "1e",
    "1e+",
    "1.2.3",
    "1e999",
  ].map((number) => `\${${number}}`),
  "${.}",
  "${f(a: 1e)}",
  "${f(a: 1e,b: 2)}",
  "${f(a: 12)}",
  // Escapes count only in a template that has an interpolation.
  "a\\$b ${/x}",
  "x\\a{y ${/x}",
  "x\\${y} ${/x}",
  '${"a\\"}b"}',
  "${'a\\'}b'}",
  "${'tail\\'}",
  // Identifier characters past U+FFFF.
  "${/𝑥𝑦}",
  "${f(𝑥: 1)}",
  "${𝑥}",
  "${'😀'}",
  "😀${/a}😀",
  "${f(a: 1, b: 'x', c: ${/p}, d: g(e: /q))}",
  "${f(a 1)}",
  "${f(a: 1}",
  "${f(a: 1) extra}",
  "${f()}",
  "${f (a: 1)}",
  "${f(a: 1,)}",
  "${ ${/nested} }",
  "${${/a}}",
  "x${/a}y${/b}z",
  "${/ü/名前}",
  "${😀}",
  "${f(😀: 1)}",
  "${f(__proto__: 1)}",
  "${a{b}c}",
  "${'{'}",
  "$ {x} $${/y}",
  // Spaces wherever a call allows them.
  "${f( a : 1 , b : 2 )}",
  "${f(\ta:1\n,b:\t2\t)}",
  "${ f ( a: ${ /x } ) }",
  "${f(a: 1, a: 2)}",
];

describe("a formatString template", () => {
  it("is literal text, bindings and calls", () => {
    expect(parseTemplate("## ${/origin} to ${formatDate(value: ${/when}, format: 'E')}")).toEqual([
      "## ",
      { "@path": "/origin" },
      " to ",
      { "@call": "formatDate", args: { value: { "@path": "/when" }, format: "E" } },
    ]);
    expect(() => parseTemplate("${/open")).toThrow(new ExpressionError("Unclosed interpolation: missing '}'"));
  });

  it.each(cases)("reads %j as the renderer does", (input) => {
    expect(ours(input)).toEqual(theirs(input));
  });

  it("refuses one longer than 10,000 characters, or of more than 1,000 parts, as the renderer does", () => {
    for (const input of [
      "a".repeat(10_000),
      "a".repeat(10_001),
      "${/a}b".repeat(500),
      "${/a}b".repeat(500) + "${/a}",
      "${/a}b".repeat(501),
    ]) {
      expect(ours(input)).toEqual(theirs(input));
    }
  });

  it("refuses one nested more than 100 deep, as the renderer does", () => {
    for (const depth of [99, 100, 101]) {
      const input = "${".repeat(depth) + "/a" + "}".repeat(depth);
      expect(ours(input)).toEqual(theirs(input));
      const call = "${" + "f(a: ".repeat(depth) + "1" + ")".repeat(depth) + "}";
      expect(ours(call)).toEqual(theirs(call));
    }
  });

  it("reads any template made of the grammar's pieces as the renderer does", () => {
    const pieces = [
      "${",
      "}",
      "\\",
      "$",
      "{",
      "(",
      ")",
      ":",
      ",",
      "'",
      '"',
      " ",
      "/a",
      "x",
      "1",
      "-",
      ".",
      "e",
      "@",
      "f",
    ];
    const { random, pick } = seeded(42);
    for (let run = 0; run < 5000; run += 1) {
      let input = "";
      for (let i = random(12); i >= 0; i -= 1) input += pick(pieces);
      expect(ours(input), input).toEqual(theirs(input));
    }
  });
});
