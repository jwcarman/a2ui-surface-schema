// The `${...}` expressions inside a formatString's value, read as A2UI's renderer reads them (web_core's
// ExpressionParser and its v1.0 adaptation): each part is literal text, a binding (`{ "@path": ... }`) or a call
// (`{ "@call": ..., args }`), in the form the rest of a surface writes them.

/** The longest template the renderer reads, in UTF-16 units; the most parts it splits one into; how deep it nests. */
const MAX_LENGTH = 10_000;
const MAX_PARTS = 1_000;
const MAX_DEPTH = 100;

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const ID_CONTINUE = /\p{XID_Continue}/u;
const SPACE = /\s/;

/** One part of a template: literal text, or a value that is read when it's shown. */
export type Part = string | number | boolean | { "@path": string } | { "@call": string; args: Record<string, Part> };

/** A template the renderer can't read, with the renderer's reason. */
export class ExpressionError extends Error {}

/** Whether a code point (as `peek` gives one) may continue an identifier. */
const isIdContinue = (char: string): boolean => ID_CONTINUE.test(char);

/** Reads code points, as the renderer's scanner does: past the end is `""`. */
class Scanner {
  pos = 0;
  constructor(readonly input: string) {}

  atEnd(): boolean {
    return this.pos >= this.input.length;
  }

  peek(offset = 0): string {
    const code = this.input.codePointAt(this.pos + offset);
    return code === undefined ? "" : String.fromCodePoint(code);
  }

  advance(count?: number): string {
    const step = count ?? this.peek().length;
    const text = this.input.substring(this.pos, this.pos + step);
    this.pos += step;
    return text;
  }

  matches(text: string): boolean {
    return this.input.startsWith(text, this.pos);
  }

  /** A keyword, when no identifier character follows it. */
  keyword(word: string): boolean {
    if (!this.matches(word) || isIdContinue(this.peek(word.length))) return false;
    this.advance(word.length);
    return true;
  }

  skipSpace(): void {
    while (!this.atEnd() && SPACE.test(this.peek())) this.advance();
  }
}

/** Whether the text at the scanner starts `\${`, an escaped `${`. */
const escaped = (s: Scanner): boolean => s.peek() === "\\" && s.peek(1) === "$" && s.peek(2) === "{";

/** A template's parts: one of literal text when it has no `${`, none when it's empty. Throws an ExpressionError when the renderer would. */
export function parseTemplate(input: string, depth = 0): Part[] {
  if (input.length > MAX_LENGTH) {
    throw new ExpressionError(
      `Expression template length (${input.length}) exceeds maximum limit (${MAX_LENGTH})`,
    );
  }
  const parts: Part[] = [];
  const s = new Scanner(input);
  while (!s.atEnd()) {
    if (parts.length >= MAX_PARTS) {
      throw new ExpressionError(`Expression parts count exceeds maximum limit (${MAX_PARTS})`);
    }
    if (s.matches("${")) {
      s.advance(2);
      parts.push(parseExpression(interpolation(s), depth + 1));
    } else if (escaped(s)) {
      s.advance(3);
      parts.push("${");
    } else {
      const start = s.pos;
      while (!s.atEnd() && !s.matches("${") && !escaped(s)) s.advance();
      parts.push(input.substring(start, s.pos));
    }
  }
  return parts.filter((part) => part !== "");
}

/** The text inside `${...}`, up to its matching `}`, skipping braces inside quoted strings. */
function interpolation(s: Scanner): string {
  const start = s.pos;
  let open = 1;
  while (!s.atEnd() && open > 0) {
    const char = s.advance();
    if (char === "{") open += 1;
    else if (char === "}") open -= 1;
    else if (char === "'" || char === '"') {
      while (!s.atEnd()) {
        const inner = s.advance();
        if (inner === "\\") s.advance();
        else if (inner === char) break;
      }
    }
  }
  if (open > 0) throw new ExpressionError("Unclosed interpolation: missing '}'");
  return s.input.substring(start, s.pos - 1);
}

/** One whole expression, as found inside `${...}`. */
function parseExpression(text: string, depth: number): Part {
  const expr = text.trim();
  const s = new Scanner(expr);
  const part = parseValue(s, depth);
  if (!s.atEnd()) {
    throw new ExpressionError(`Unexpected characters at end of expression: '${expr.substring(s.pos)}'`);
  }
  return part;
}

function parseValue(s: Scanner, depth: number): Part {
  if (depth > MAX_DEPTH) throw new ExpressionError("Max recursion depth reached in parse");
  // An empty expression, `${}`, reads as empty text.
  if (s.atEnd()) return "";
  if (s.matches("${")) {
    s.advance(2);
    return parseExpression(interpolation(s), depth + 1);
  }
  if (s.peek() === "'" || s.peek() === '"') return parseString(s);
  if (numberStarts(s)) return parseNumber(s);
  if (s.keyword("true")) return true;
  if (s.keyword("false")) return false;
  // The renderer reads null as nothing, shown as empty text.
  if (s.keyword("null")) return "";
  const token = pathOrName(s);
  s.skipSpace();
  if (s.peek() === "(") return parseCall(token, s, depth);
  if (token.startsWith("@")) throw new ExpressionError(`Expected '(' after function name '${token}'`);
  // An empty token is followed by a character no value starts with, which the caller refuses.
  return { "@path": token };
}

function pathOrName(s: Scanner): string {
  const start = s.pos;
  if (s.peek() === "@") {
    if (!/[A-Za-z_]/.test(s.peek(1))) {
      throw new ExpressionError("Invalid identifier starting with '@' in expression");
    }
    s.advance();
    while (!s.atEnd() && /[A-Za-z0-9_]/.test(s.peek())) s.advance();
    return s.input.substring(start, s.pos);
  }
  while (!s.atEnd() && (isIdContinue(s.peek()) || "/.-".includes(s.peek()))) s.advance();
  return s.input.substring(start, s.pos);
}

function parseCall(name: string, s: Scanner, depth: number): Part {
  s.advance();
  s.skipSpace();
  // Entries, not assignments: an argument named __proto__ is an argument.
  const args: [string, Part][] = [];
  while (!s.atEnd() && s.peek() !== ")") {
    const start = s.pos;
    while (!s.atEnd() && isIdContinue(s.peek())) s.advance();
    const arg = s.input.substring(start, s.pos);
    s.skipSpace();
    if (s.peek() !== ":") {
      throw new ExpressionError(`Expected ':' after argument name '${arg}' in function '${name}'`);
    }
    s.advance();
    s.skipSpace();
    args.push([arg, parseValue(s, depth + 1)]);
    s.skipSpace();
    if (s.peek() === ",") {
      s.advance();
      s.skipSpace();
    }
  }
  if (s.peek() !== ")") throw new ExpressionError(`Expected ')' after function arguments for '${name}'`);
  s.advance();
  return { "@call": name, args: Object.fromEntries(args) };
}

function parseString(s: Scanner): string {
  const quote = s.advance();
  let text = "";
  // Its interpolation skipped the string to find its end, so the closing quote is there.
  while (!s.atEnd()) {
    const char = s.advance();
    if (char === quote) break;
    if (char !== "\\") {
      text += char;
    } else {
      const next = s.advance();
      text += ({ n: "\n", t: "\t", r: "\r" } as Record<string, string>)[next] ?? next;
    }
  }
  return text;
}

const isDigit = (char: string): boolean => char >= "0" && char <= "9";

/** A digit, or a `.` before one, after an optional sign: the grammar has no arithmetic, so a sign is a literal's. */
function numberStarts(s: Scanner): boolean {
  const offset = s.peek() === "-" || s.peek() === "+" ? 1 : 0;
  return isDigit(s.peek(offset)) || (s.peek(offset) === "." && isDigit(s.peek(offset + 1)));
}

function parseNumber(s: Scanner): number {
  const start = s.pos;
  // A sign, a digit or a `.`, as numberStarts found.
  s.advance();
  while (!s.atEnd() && (isDigit(s.peek()) || s.peek() === ".")) s.advance();
  // An exponent, even a malformed one (`1e+`), so that it's reported rather than left behind.
  if (s.peek() === "e" || s.peek() === "E") {
    s.advance();
    if (s.peek() === "+" || s.peek() === "-") s.advance();
    while (!s.atEnd() && isDigit(s.peek())) s.advance();
  }
  const text = s.input.substring(start, s.pos);
  if (!NUMBER.test(text)) throw new ExpressionError(`Invalid number literal: '${text}'`);
  const value = Number(text);
  if (!Number.isFinite(value)) throw new ExpressionError(`Number literal is out of range: '${text}'`);
  // -0 reads as 0.
  return value === 0 ? 0 : value;
}
