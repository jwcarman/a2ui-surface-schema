// The A2UI regex dialect, as the renderer reads a regex check's pattern (web_core's analyzeRegex): a portable subset of
// ECMAScript syntax, parsed into a tree, then refused if it could backtrack catastrophically. A pattern it refuses
// makes the check fail on any value.

/** The longest pattern the renderer takes, in code points; the largest bound a `{n,m}` quantifier may give. */
export const MAX_PATTERN = 256;
const MAX_BOUND = 65_535;
const MAX_CODE_POINT = 0x10ffff;

/** An inclusive range of code points. */
export interface Range {
  start: number;
  end: number;
}

type RegexNode =
  | { kind: "anchor" }
  | { kind: "chars"; ranges: Range[] }
  | { kind: "group"; child: RegexNode }
  | { kind: "lookahead"; child: RegexNode }
  | { kind: "repeat"; child: RegexNode; min: number; max: number | null }
  | { kind: "concat"; items: RegexNode[] }
  | { kind: "alt"; branches: RegexNode[] };

/** A pattern the renderer refuses, with its reason. */
class Refused extends Error {}

const range = (start: number, end = start): Range => ({ start, end });

/** The ranges with the surrogates (never a code point of a value) taken out. */
function normalize(ranges: Range[]): Range[] {
  return ranges
    .flatMap(({ start, end }) => [range(start, Math.min(end, 0xd7ff)), range(Math.max(start, 0xe000), end)])
    .filter((part) => part.start <= part.end);
}

/** Every code point the ranges leave out, surrogates aside. Exported for its tests; the package doesn't export it. */
export function complement(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  // Each gap runs from the end of what came before (the furthest any range reached) to the next range's start.
  // Each gap runs from past the furthest end before it to just before its range.
  const gaps = sorted.map((part, i) =>
    range(Math.max(-1, ...sorted.slice(0, i).map((before) => before.end)) + 1, part.start - 1),
  );
  const last = Math.max(-1, ...sorted.map((part) => part.end));
  return normalize([...gaps, range(last + 1, MAX_CODE_POINT)]);
}

function overlap(a: Range[], b: Range[]): boolean {
  return a.some((x) => b.some((y) => x.start <= y.end && y.start <= x.end));
}

const DIGIT = [range(0x30, 0x39)];
const WORD = [range(0x30, 0x39), range(0x41, 0x5a), range(0x5f), range(0x61, 0x7a)];
const SPACE = normalize(
  [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff]
    .map((cp) => range(cp))
    .concat([range(0x2000, 0x200a)]),
);
const DOT = complement([range(0x0a), range(0x0d), range(0x2028), range(0x2029)]);
const CLASSES = new Map<number, Range[]>([
  [0x64, DIGIT],
  [0x44, complement(DIGIT)],
  [0x77, WORD],
  [0x57, complement(WORD)],
  [0x73, SPACE],
  [0x53, complement(SPACE)],
]);
const CONTROLS = new Map([
  [0x66, 0x0c],
  [0x6e, 0x0a],
  [0x72, 0x0d],
  [0x74, 0x09],
  [0x76, 0x0b],
]);
/** The characters an escape may make literal: `^$\.*+?()[]{}|/`. */
const SYNTAX = new Set(Array.from(String.raw`^$\.*+?()[]{}|/`, (char) => char.codePointAt(0)));

const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

/** Reads a pattern's code points; a lone surrogate is refused. */
class Scanner {
  readonly cps: number[];
  pos = 0;

  constructor(pattern: string) {
    // Read by code point, a surrogate is one only when it has no partner.
    const lone = LONE_SURROGATE.exec(pattern)?.[0];
    if (lone !== undefined) throw new Refused(`Lone ${lone <= "\uDBFF" ? "high" : "low"} surrogate in pattern`);
    this.cps = Array.from(pattern, (char) => char.codePointAt(0) ?? 0);
  }

  end(): boolean {
    return this.pos >= this.cps.length;
  }

  peek(offset = 0): number | undefined {
    return this.cps[this.pos + offset];
  }

  next(): number {
    const cp = this.cps[this.pos];
    if (cp === undefined) throw new Refused("Unexpected end of pattern");
    this.pos += 1;
    return cp;
  }

  eat(cp: number): boolean {
    if (this.cps[this.pos] !== cp) return false;
    this.pos += 1;
    return true;
  }
}

const isDigit = (cp: number | undefined): boolean => (cp ?? 0) >= 0x30 && (cp ?? 0) <= 0x39;

/** A hex digit's value; -1 for anything else. */
const hexValue = (cp: number | undefined): number =>
  cp === undefined ? -1 : "0123456789abcdef".indexOf(String.fromCodePoint(cp).toLowerCase());

function fixedHex(s: Scanner, digits: number): number {
  let value = 0;
  for (let i = 0; i < digits; i += 1) {
    const digit = hexValue(s.peek());
    if (digit < 0) throw new Refused("Invalid hexadecimal escape");
    s.next();
    value = value * 16 + digit;
  }
  return value;
}

const isSurrogate = (cp: number): boolean => cp >= 0xd800 && cp <= 0xdfff;

/** `\uXXXX` or `\u{X...}`, after the `\u`. */
function unicodeEscape(s: Scanner): number {
  if (!s.eat(0x7b)) {
    const cp = fixedHex(s, 4);
    if (isSurrogate(cp)) throw new Refused("Surrogate code point escape is not supported");
    return cp;
  }
  let value = 0;
  const start = s.pos;
  while (!s.end() && s.peek() !== 0x7d) {
    const digit = hexValue(s.peek());
    if (digit < 0) throw new Refused("Invalid braced Unicode escape");
    s.next();
    value = value * 16 + digit;
    if (value > MAX_CODE_POINT) throw new Refused("Unicode escape exceeds U+10FFFF");
  }
  if (s.pos === start || !s.eat(0x7d)) throw new Refused("Malformed braced Unicode escape");
  if (isSurrogate(value)) throw new Refused("Surrogate code point escape is not supported");
  return value;
}

type Escape = { kind: "single"; cp: number } | { kind: "ranges"; ranges: Range[] } | { kind: "anchor" };

/** What follows a `\`, in a class or out of one. */
/** `\b` and `\B`: an anchor, or in a class a backspace (`\b`) or refused (`\B`). */
function boundaryEscape(cp: number, inClass: boolean): Escape | undefined {
  if (cp === 0x62) return inClass ? { kind: "single", cp: 0x08 } : { kind: "anchor" };
  if (cp !== 0x42) return undefined;
  if (inClass) throw new Refused(String.raw`\B is not supported inside a character class`);
  return { kind: "anchor" };
}

/** A class (`\d`) or a control character (`\n`) by its letter. */
function namedEscape(cp: number): Escape | undefined {
  const ranges = CLASSES.get(cp);
  if (ranges !== undefined) return { kind: "ranges", ranges };
  const control = CONTROLS.get(cp);
  return control === undefined ? undefined : { kind: "single", cp: control };
}

/** A character by number: `\0`, `\xHH` or `\uHHHH`; a backreference or octal escape is refused. */
function numericEscape(s: Scanner, cp: number): Escape | undefined {
  if (cp === 0x30) {
    if (isDigit(s.peek())) throw new Refused("Octal escape is not supported");
    return { kind: "single", cp: 0 };
  }
  if (cp >= 0x31 && cp <= 0x39) throw new Refused("Backreference or octal escape is not supported");
  if (cp === 0x78) return { kind: "single", cp: fixedHex(s, 2) };
  if (cp === 0x75) return { kind: "single", cp: unicodeEscape(s) };
  return undefined;
}

function escape(s: Scanner, inClass: boolean): Escape {
  if (s.end()) throw new Refused("Trailing backslash in pattern");
  const cp = s.next();
  const known = boundaryEscape(cp, inClass) ?? namedEscape(cp) ?? numericEscape(s, cp);
  if (known !== undefined) return known;
  if (SYNTAX.has(cp) || (inClass && cp === 0x2d)) return { kind: "single", cp };
  throw new Refused("Unsupported escape sequence");
}

/** One member of a class: a character (which may start a range) or a class escape. */
function classAtom(s: Scanner): { single?: number; ranges: Range[] } {
  const cp = s.peek();
  if (cp === 0x5c) {
    s.next();
    const found = escape(s, true);
    if (found.kind === "single") return { single: found.cp, ranges: [range(found.cp)] };
    // In a class, `\b` is a backspace and `\B` refused, so an escape that isn't a character is a class.
    return found as { kind: "ranges"; ranges: Range[] };
  }
  if (cp === 0x5b) throw new Refused("Nested character class is not supported");
  if (cp === 0x26 && s.peek(1) === 0x26) throw new Refused("Character class intersection is not supported");
  const literal = s.next();
  return { single: literal, ranges: [range(literal)] };
}

function classItem(s: Scanner): Range[] {
  const first = classAtom(s);
  if (s.peek() !== 0x2d || s.peek(1) === 0x5d) return first.ranges;
  s.next();
  if (s.peek() === 0x2d) throw new Refused("Character class subtraction is not supported");
  const second = classAtom(s);
  if (first.single === undefined || second.single === undefined) {
    throw new Refused("Character class escape cannot form a range");
  }
  if (first.single > second.single) throw new Refused("Character class range out of order");
  return [range(first.single, second.single)];
}

/** `[...]`, after the `[`. */
function charClass(s: Scanner): RegexNode {
  const negated = s.eat(0x5e);
  const ranges: Range[] = [];
  while (!s.end() && s.peek() !== 0x5d) ranges.push(...classItem(s));
  if (!s.eat(0x5d)) throw new Refused("Unclosed character class");
  if (ranges.length === 0) throw new Refused("Empty character class");
  return { kind: "chars", ranges: negated ? complement(ranges) : normalize(ranges) };
}

function decimal(s: Scanner): number {
  if (!isDigit(s.peek())) throw new Refused("Malformed brace quantifier");
  let value = 0;
  while (isDigit(s.peek())) value = value * 10 + (s.next() - 0x30);
  return value;
}

/** `{n}`, `{n,}` or `{n,m}`, after the `{`. */
function braced(s: Scanner): { min: number; max: number | null } {
  const min = decimal(s);
  if (min > MAX_BOUND) throw new Refused(`Quantifier lower bound ${min} exceeds ${MAX_BOUND}`);
  if (s.eat(0x7d)) return { min, max: min };
  if (!s.eat(0x2c)) throw new Refused("Malformed brace quantifier");
  if (s.eat(0x7d)) return { min, max: null };
  const max = decimal(s);
  if (!s.eat(0x7d)) throw new Refused("Malformed brace quantifier");
  if (max > MAX_BOUND) throw new Refused(`Quantifier upper bound ${max} exceeds ${MAX_BOUND}`);
  if (max < min) throw new Refused("Quantifier minimum exceeds maximum");
  return { min, max };
}

/** `*`, `+` and `?`, as the bounds they stand for. */
const SHORTHANDS = new Map<number, { min: number; max: number | null }>([
  [0x2a, { min: 0, max: null }],
  [0x2b, { min: 1, max: null }],
  [0x3f, { min: 0, max: 1 }],
]);

const startsQuantifier = (cp: number | undefined): boolean => cp === 0x2a || cp === 0x2b || cp === 0x3f || cp === 0x7b;

function quantifier(s: Scanner, child: RegexNode): RegexNode {
  const q = s.next();
  const bounds = SHORTHANDS.get(q) ?? braced(s);
  // Lazy or greedy, it backtracks the same.
  s.eat(0x3f);
  if (startsQuantifier(s.peek())) throw new Refused("Possessive or chained quantifiers are not supported");
  return { kind: "repeat", child, ...bounds };
}

/** `(...)`, `(?:...)`, `(?=...)` or `(?!...)`, after the `(`. */
function group(s: Scanner): RegexNode {
  let lookahead = false;
  if (s.eat(0x3f)) {
    const modifier = s.peek();
    if (modifier !== 0x3a && modifier !== 0x3d && modifier !== 0x21) throw new Refused("Unsupported group extension");
    s.next();
    lookahead = modifier !== 0x3a;
  }
  const child = disjunction(s);
  if (!s.eat(0x29)) throw new Refused("Unclosed group");
  return { kind: lookahead ? "lookahead" : "group", child };
}

function atom(s: Scanner): RegexNode {
  const cp = s.next();
  if (cp === 0x5e || cp === 0x24) return { kind: "anchor" };
  if (cp === 0x2e) return { kind: "chars", ranges: DOT };
  if (cp === 0x5b) return charClass(s);
  if (cp === 0x28) return group(s);
  if (cp === 0x5c) {
    const found = escape(s, false);
    if (found.kind === "anchor") return found;
    return { kind: "chars", ranges: found.kind === "ranges" ? found.ranges : [range(found.cp)] };
  }
  if (cp === 0x7b || cp === 0x7d || cp === 0x5d) throw new Refused("Unescaped brace or bracket is not supported");
  if (cp === 0x2a || cp === 0x2b || cp === 0x3f) throw new Refused("Nothing to repeat");
  return { kind: "chars", ranges: [range(cp)] };
}

function term(s: Scanner): RegexNode {
  const found = atom(s);
  if (!startsQuantifier(s.peek())) return found;
  if (found.kind === "anchor" || found.kind === "lookahead") {
    throw new Refused("Quantifier on an assertion is not supported");
  }
  return quantifier(s, found);
}

function* terms(s: Scanner): Generator<RegexNode> {
  while (!s.end() && s.peek() !== 0x7c && s.peek() !== 0x29) yield term(s);
}

/** A sequence of terms; an empty one matches the empty string. */
function alternative(s: Scanner): RegexNode {
  return { kind: "concat", items: Array.from(terms(s)) };
}

/** Alternatives; one alone is an alternation of one. */
function disjunction(s: Scanner): RegexNode {
  const branches = [alternative(s)];
  while (s.eat(0x7c)) branches.push(alternative(s));
  return { kind: "alt", branches };
}

// The four safety rules. Each looks through groups; the code points a node consumes are its `chars`.

const unwrap = (node: RegexNode): RegexNode => (node.kind === "group" ? unwrap(node.child) : node);

/** A repeat's bounds; undefined for any other node. */
const least = (node: RegexNode): number | undefined => (node as { min?: number }).min;
const most = (node: RegexNode): number | null | undefined => (node as { max?: number | null }).max;

/** An unbounded repeat (`*`, `+`, `{n,}`): only a repeat has bounds, and only an unbounded one has no most. */
const isStar = (node: RegexNode): node is Extract<RegexNode, { kind: "repeat" }> => most(node) === null;

/** It can match the empty string. */
function nullable(node: RegexNode): boolean {
  if (node.kind === "chars") return false;
  if (node.kind === "lookahead" || least(node) === 0) return true;
  if (node.kind === "alt") return node.branches.some(nullable);
  return children(node).every(nullable);
}

/** The children whose code points it consumes: none of a lookahead's, or a repeat of none. */
const consumed = (node: RegexNode): RegexNode[] =>
  children(node).filter(() => node.kind !== "lookahead" && most(node) !== 0);

/** The code points that can start a non-empty match. */
function first(node: RegexNode): Range[] {
  if (node.kind === "chars") return node.ranges;
  if (node.kind !== "concat") return consumed(node).flatMap(first);
  const end = node.items.findIndex((item) => !nullable(item));
  return node.items.slice(0, end === -1 ? node.items.length : end + 1).flatMap(first);
}

/** Every code point it consumes, outside lookaheads. */
function chars(node: RegexNode): Range[] {
  return node.kind === "chars" ? node.ranges : consumed(node).flatMap(chars);
}

/** Its own children, lookaheads included. */
function children(node: RegexNode): RegexNode[] {
  switch (node.kind) {
    case "group":
    case "lookahead":
    case "repeat":
      return [node.child];
    case "concat":
      return node.items;
    case "alt":
      return node.branches;
    default:
      return [];
  }
}

const unbounded = (node: RegexNode): boolean => isStar(node) || children(node).some(unbounded);

/** `(a+)+`: an unbounded repeat inside a repeat of more than one. */
const nestedQuantifier = (node: RegexNode): boolean =>
  (node.kind === "repeat" && (node.max ?? Infinity) > 1 && unbounded(node.child)) ||
  children(node).some(nestedQuantifier);

/** `(a|ab)*`: an unbounded repeat of branches that can start alike. */
function overlappingAlternation(node: RegexNode): boolean {
  if (isStar(node)) {
    const inner = unwrap(node.child);
    if (inner.kind === "alt") {
      const starts = inner.branches.map((branch) => first(unwrap(branch)));
      if (starts.some((a, i) => starts.slice(i + 1).some((b) => overlap(a, b)))) return true;
    }
  }
  return children(node).some(overlappingAlternation);
}

/** `a*a*`: two unbounded repeats, nothing required between them, that can consume the same code point. */
/** Whether a star among `later` can match what `taken` does, before something that must match comes between. */
function starOverlaps(taken: Range[], later: RegexNode[]): boolean {
  for (const item of later) {
    const y = unwrap(item);
    if (isStar(y) && overlap(taken, chars(y.child))) return true;
    if (!nullable(item)) return false;
  }
  return false;
}

function adjacentOverlap(node: RegexNode): boolean {
  if (node.kind === "concat") {
    for (const [i, item] of node.items.entries()) {
      const x = unwrap(item);
      if (isStar(x) && starOverlaps(chars(x.child), node.items.slice(i + 1))) return true;
    }
  }
  return children(node).some(adjacentOverlap);
}

/** The code points in a string, as the renderer counts a pattern's length and a value's. */
export const codePoints = (text: string): number => Array.from(text).length;

/** Why the renderer refuses a pattern, or undefined if it reads it. */
export function refusal(pattern: string): string | undefined {
  if (codePoints(pattern) > MAX_PATTERN) return `a pattern longer than ${MAX_PATTERN} characters`;
  let tree: RegexNode;
  try {
    const s = new Scanner(pattern);
    tree = disjunction(s);
    if (!s.end()) throw new Refused("Unmatched closing parenthesis");
  } catch (error) {
    return `a pattern the renderer doesn't read (${(error as Error).message}): "${pattern}"`;
  }
  if (nestedQuantifier(tree))
    return `a pattern that could take exponential time (a repeat inside a repeat): "${pattern}"`;
  if (overlappingAlternation(tree)) {
    return `a pattern that could take exponential time (repeated branches that start alike): "${pattern}"`;
  }
  // The renderer also compiles a pattern it reads, with the u flag, but every pattern its dialect reads compiles.
  if (adjacentOverlap(tree)) {
    return `a pattern that could take exponential time (repeats that match the same characters): "${pattern}"`;
  }
  return undefined;
}
