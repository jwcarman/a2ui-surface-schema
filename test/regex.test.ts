// A regex check's pattern, read as the renderer reads it: every case is checked against web_core's own analyzeRegex.
import { describe, expect, it } from "vitest";
import { analyzeRegex } from "../node_modules/@a2ui/web_core/src/common/regex_subset.js";
import { complement, refusal } from "../src/regex";
import { seeded } from "./seeded";

const SAFETY: Record<string, string> = {
  NESTED_QUANTIFIER: "a repeat inside a repeat",
  OVERLAPPING_ALTERNATION: "repeated branches that start alike",
  ADJACENT_OVERLAP: "repeats that match the same characters",
};

/** What refusal should say of a pattern, from web_core's own analyzeRegex and a compile with the u flag. */
function theirs(pattern: string): string | undefined {
  const analyzed = analyzeRegex(pattern);
  if (!analyzed.ok) {
    if (analyzed.reason === "PATTERN_TOO_LONG") return "a pattern longer than 256 characters";
    if (analyzed.reason === "UNSUPPORTED_SYNTAX") {
      return `a pattern the renderer doesn't read (${analyzed.detail}): "${pattern}"`;
    }
    return `a pattern that could take exponential time (${SAFETY[analyzed.reason]}): "${pattern}"`;
  }
  // Every pattern its dialect reads compiles, as the renderer compiles it.
  new RegExp(pattern, "u");
  return undefined;
}

const cases = [
  "^[A-Z]+$",
  "^\\d{3}-\\d{4}$",
  "^(a)\\1$",
  "^\\p{L}+$",
  "^(?<n>a)$",
  "^(a+)+$",
  "(a|ab)*",
  "(a|b)*",
  "a*a*",
  "a*b*",
  "a*b?a*",
  "a*ba*",
  "(?:a{2,})+",
  "(a{1,2}){3}",
  "(a+){1}",
  "(?=a+)+",
  "(?=a)b",
  "(?!a)b",
  "(?<=a)b",
  "a{65535}",
  "a{65536}",
  "a{2,1}",
  "a{,3}",
  "a{1",
  "{",
  "}",
  "]",
  "a**",
  "a+?",
  "a+?+",
  "*a",
  "^*",
  "\\b+",
  "[a-z]",
  "[z-a]",
  "[]",
  "[^]",
  "[\\d-z]",
  "[a-]",
  "[a--b]",
  "[[a]]",
  "[a&&b]",
  "[\\b]",
  "[\\B]",
  "\\B",
  "\\0",
  "\\01",
  "\\x41",
  "\\x4",
  "\\u0041",
  "\\u{1F600}",
  "\\u{110000}",
  "\\u{}",
  "\\uD800",
  "\\u{D800}",
  "\\q",
  "\\-",
  "[\\-]",
  "\\/",
  "a\\",
  "(a",
  "a)",
  "(?:a|b)",
  "(?x)",
  "😀+",
  "\uD83D",
  "\uDE00",
  ".*.*",
  ".*\\n.*",
  "\\s*\\S*",
  "\\w+\\W+",
  "(a|a)",
  "(a|a)+",
  "(\\d|x)*",
  "(?:a*|b)*",
  "(?:ab)*(?:ac)*",
  // Where a branch can start: through groups, repeats, alternations and what can be skipped.
  "(?:(?:a)b|ac)*",
  "(?:a{0}b|ab)*",
  "(?:a{0}b|bc)*",
  "(?:a{2}|ab)*",
  "(?:a?b|b)*",
  "(?:(?:a|b)c|bd)*",
  "(?:^a|b)*",
  "(?:(?=a)a|b)*",
  "(?:(?=a)b|a)*",
  "(?:|a)*",
  "(?:(?:a?b)c|c)*",
  "(?:(?:a?b?)c|c)*",
  "(?:(?:a|b?)c|c)*",
  "(?:(?:a|b)c|c)*",
  "(?:a*?b|b)*",
  // What a repeat consumes: through groups, alternations, lookaheads and repeats of none.
  "(?:(?:a)c)*a*",
  "(?:a{0}b)*a*",
  "(?:a{1}b)*a*",
  "(?:a|b)*b*",
  "(?:^b)*b*",
  "(?:(?=a)b)*a*",
  "a*(?:b?)a*",
  "a*(?:b|)a*",
  "a*(?:bc?)a*",
  "a*\\b*a*",
  // Escapes read as code points.
  "\\x0a*\\n*",
  "\\x4A*J*",
  "\\x4a*j*",
  "\\x4G",
  "\\xg0",
  "\\u004A*J*",
  "\\u004a*j*",
  "\\u{4A}*J*",
  "\\u{4a}*j*",
  "\\u{4g}",
  "\\u{4",
  "\\u{10FFFF}*\\u{10FFFF}*",
  "\\u{FFFFFF}",
  "\\u{DFFF}",
  "\\u{DBFF}",
  "\\uDBFF\\uDFFF",
  "\\u{00000041}",
  "􏿿*\u{10FFFF}*",
  "𐀀*\u{10000}*",
  "\uD83D",
  "\uD83Da",
  "\uDFFF",
  "\uDBFF",
  // Inside a class.
  "[\\-]*-*",
  "[a\\-z]",
  "[a&&b]",
  "[a&b]*&*",
  "[&]",
  "[a&]",
  "[\\cJ]*\\n*",
  "[\\x41-\\x5A]*J*",
  "[\\u{41}-\\u{5A}]*a*",
  "[\\B]",
  "[\\b]*\\x08*",
  "[",
  "[a",
  "[^",
  "a{1,65535}",
  "a{1,65536}",
  "a{65535,}",
  "a{2,",
  "a{2,3",
  // Bounds, and how far a pattern can be read before it ends.
  "(?:a|ab){2}",
  "(?:a|ab){1,5}",
  "(?:a+){2}",
  "(?:a+){2,3}",
  "(?:a+){0,1}",
  "(?:a+){1}",
  "(?:a+){0}",
  "a{2}a*",
  "a{2,}a*",
  "a*a{2}",
  "(?:a{1}b|b)*",
  "(?:a{1,2}b|b)*",
  "(?:a{0,2}b|b)*",
  "a*(?=a)a*",
  "a*(?=b)a*",
  "(?:(?=a)|b)*",
  "(?:a{2}b)*a*",
  "a{2,2}",
  "a{9}",
  "a{19}",
  "a{2,x}",
  "a{x}",
  "a{",
  "a{2,",
  "[a-",
  "[a-]",
  "[a-a]",
  "[b-a]",
  "[a-\\d]",
  "[\\d-a]",
  "[\\t-\\r]",
  "[\\t]*\\t*",
  "\\x",
  "\\x:0",
  "\\xW0",
  "\\x`0",
  "\\x@0",
  "\\xg0",
  "\\x/0",
  "\\u",
  "\\u{}",
  "\\u{:}",
  "\\c",
  "\\9",
  "\\8",
  "\uDC00",
  "a\uDC00",
  // Classes over the surrogates, which no value holds.
  "[\\u{D7FF}-\\u{E000}]*[\\u{E000}]*",
  "[\\u{D7FF}-\\u{E000}]*[\\u{D7FF}]*",
  "[^\\u{0}-\\u{D7FF}\\u{E000}-\\u{10FFFF}]",
  "[^\\u{0}-\\u{D7FF}\\u{E000}-\\u{10FFFF}]*[\\u{D7FF}-\\u{E000}]*",
  "[^\\u{0}-\\u{10FFFF}]*a*",
  "[^\\u{0}-\\u{10FFFE}]*\\u{10FFFF}*",
  "[^\\u{1}-\\u{10FFFF}]*\\0*",
  "[^a-ca-z]*q*",
  "[^a-zb-c]*q*",
  "[^a-fb-c]*e*",
  "[^c-fa-b]*b*",
  "[^c-fa-b]*g*",
  "[^a-cd-f]*d*",
  "[^a-ce-f]*d*",
  "(?:a?b?|b)*",
  "(?:a?bc|c)*",
  "(?:a?b?c?|c)*",
  "[^\\0]*\\x01*",
  "[^\\0]*\\0*",
  "(?=(?:a+)+)b",
  "(?=(?:a|ab)*)b",
  "(?=a*a*)b",
  "x".repeat(256),
  "x".repeat(257),
  "😀".repeat(256),
];

describe("a regex check's pattern", () => {
  it.each(cases)("%j is refused exactly when, and for the reason, the renderer refuses it", (pattern) => {
    expect(refusal(pattern)).toBe(theirs(pattern));
  });

  it("says why it's refused", () => {
    expect(refusal("^(a)\\1$")).toBe(
      `a pattern the renderer doesn't read (Backreference or octal escape is not supported): "^(a)\\1$"`,
    );
    expect(refusal("^(a+)+$")).toBe(`a pattern that could take exponential time (a repeat inside a repeat): "^(a+)+$"`);
    expect(refusal("(a|ab)*")).toBe(
      `a pattern that could take exponential time (repeated branches that start alike): "(a|ab)*"`,
    );
    expect(refusal("a*a*")).toBe(
      `a pattern that could take exponential time (repeats that match the same characters): "a*a*"`,
    );
    expect(refusal("x".repeat(257))).toBe("a pattern longer than 256 characters");
    expect(refusal("^[a-z]+$")).toBeUndefined();
  });

  it("of any of the dialect's pieces is refused exactly when the renderer refuses it", () => {
    const pieces = [
      "a",
      "b",
      "\\d",
      "\\w",
      "\\s",
      ".",
      "[a-c]",
      "[^a]",
      "(",
      ")",
      "(?:",
      "(?=",
      "|",
      "*",
      "+",
      "?",
      "{2}",
      "{1,}",
      "{0,3}",
      "^",
      "$",
      "\\b",
      "\\1",
      "[",
      "]",
      "-",
      "\\",
      "\uD83D",
      "\uDE00",
      "\uDBFF",
      "\uDFFF",
      "\uE000",
      "😀",
      "\\x4",
      "\\x41",
      "\\u0041",
      "\\u{1F600}",
      "\\u{",
      "}",
      "\\uD83D",
      "\\cA",
      "\\0",
      "\\t",
      "\\D",
      "\\W",
      "\\S",
      "\\p{L}",
      "\\k<a>",
      "(?<a>",
      "(?!",
      "(?<=",
      "{2,1}",
      "{,2}",
      "a",
      "\\.",
      "[\\d]",
      "[a-]",
      "[^\\w]",
      "x",
      "+?",
      "{65536}",
      "\\B",
    ];
    const { random, pick } = seeded(7);
    for (let run = 0; run < 40_000; run += 1) {
      let pattern = "";
      for (let i = random(10); i >= 0; i -= 1) pattern += pick(pieces);
      expect(refusal(pattern), pattern).toBe(theirs(pattern));
    }
  });

  it("of two classes that may share a character is refused exactly as the renderer refuses it", () => {
    const edges = [0x00, 0x01, 0x60, 0x61, 0x62, 0x63, 0x7a, 0x7b, 0xd7fe, 0xd7ff, 0xe000, 0xe001, 0x10fffe, 0x10ffff];
    const { random, pick } = seeded(17);
    const char = () => `\\u{${pick(edges).toString(16)}}`;
    const item = () => {
      if (random(3) === 0) return char();
      const first = pick(edges);
      const second = pick(edges);
      const [low, high] = first <= second ? [first, second] : [second, first];
      return `\\u{${low.toString(16)}}-\\u{${high.toString(16)}}`;
    };
    const charClass = () => `[${random(2) === 0 ? "^" : ""}${Array.from({ length: 1 + random(3) }, item).join("")}]`;
    for (let run = 0; run < 20_000; run += 1) {
      const pattern = random(2) === 0 ? `${charClass()}*${charClass()}*` : `(?:${charClass()}|${charClass()})*`;
      expect(refusal(pattern), pattern).toBe(theirs(pattern));
    }
  });

  it("of two atoms that may share a character is refused exactly as the renderer refuses it", () => {
    // Characters at the edges of the classes, and atoms of every kind the dialect reads them through.
    const chars = [
      0x00, 0x08, 0x09, 0x0a, 0x0b, 0x0d, 0x0e, 0x1f, 0x20, 0x21, 0x2f, 0x30, 0x39, 0x3a, 0x40, 0x41, 0x46, 0x47, 0x5a,
      0x5b, 0x5e, 0x5f, 0x60, 0x61, 0x66, 0x67, 0x7a, 0x7b, 0x9f, 0xa0, 0xa1, 0x167f, 0x1680, 0x1681, 0x1fff, 0x2000,
      0x200a, 0x200b, 0x2027, 0x2028, 0x2029, 0x202a, 0x202f, 0x205f, 0x2fff, 0x3000, 0x3001, 0xd7ff, 0xe000, 0xfefe,
      0xfeff, 0xff00, 0xffff, 0x10000, 0x1f600, 0x1f601, 0x10ffff,
    ];
    const hex = (cp: number, digits: number) => cp.toString(16).padStart(digits, "0");
    const atoms = [
      "\\d",
      "\\D",
      "\\w",
      "\\W",
      "\\s",
      "\\S",
      ".",
      "[^\\s]",
      "[\\s\\d]",
      "[^\\w\\s]",
      "\\t",
      "\\n",
      "\\r",
      "\\v",
      "\\f",
      "\\0",
      "\\cJ",
      "\\cj",
      "\\.",
      "\\/",
      "\\-",
      "[\\b]",
      "[a-f]",
      "[^a-f]",
      "[A-Fa-f]",
      "[0-9a]",
      "[\\u2000-\\u200a]",
      "[\\u{1F600}-\\u{10FFFF}]",
      "[^\\u{10000}-\\u{10FFFF}]",
      "[\\x00-\\x08]",
      "[^\\0]",
      ...chars.flatMap((cp) => {
        const forms = [cp > 0xffff ? `\\u{${hex(cp, 1)}}` : `\\u${hex(cp, 4)}`, `[\\u{${hex(cp, 1)}}]`];
        if (cp <= 0xff) forms.push(`\\x${hex(cp, 2)}`);
        if (!(cp >= 0xd800 && cp <= 0xdfff) && !"^$\\.*+?()[]{}|/-".includes(String.fromCodePoint(cp))) {
          forms.push(String.fromCodePoint(cp));
        }
        return forms;
      }),
    ];
    const shapes = [(x: string, y: string) => `${x}*${y}*`, (x: string, y: string) => `(?:${x}|${y})*`];
    const { pick } = seeded(13);
    for (let run = 0; run < 30_000; run += 1) {
      const shape = pick(shapes);
      const pattern = shape(pick(atoms), pick(atoms));
      expect(refusal(pattern), pattern).toBe(theirs(pattern));
    }
  });

  it("leaves out of a class exactly what its ranges don't hold, and never a surrogate", () => {
    const r = (start: number, end = start) => ({ start, end });
    expect(complement([r(0x61, 0x63), r(0x61, 0x7a)])).toEqual([r(0, 0x60), r(0x7b, 0xd7ff), r(0xe000, 0x10ffff)]);
    expect(complement([r(0x64, 0x66), r(0x61, 0x62)])).toEqual([
      r(0, 0x60),
      r(0x63),
      r(0x67, 0xd7ff),
      r(0xe000, 0x10ffff),
    ]);
    expect(complement([r(0)])).toEqual([r(1, 0xd7ff), r(0xe000, 0x10ffff)]);
    expect(complement([r(0, 0xd7ff), r(0xe000, 0x10ffff)])).toEqual([]);
    expect(complement([r(0xd000, 0xe100)])).toEqual([r(0, 0xcfff), r(0xe101, 0x10ffff)]);
    expect(complement([])).toEqual([r(0, 0xd7ff), r(0xe000, 0x10ffff)]);
  });
});
