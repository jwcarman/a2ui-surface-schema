// JSON Pointers: a data-model path's keys, and pointers into a component with `*` for each array item.

/**
 * A path's keys, unescaped; a relative path (in a template) is read against the template's items, and `""` or `"."` is
 * the item itself, as the renderer reads them.
 */
export function pathKeys(path: string, scope: string): string[] {
  const absolute = path.startsWith("/") ? path : `${scope}/${path === "." ? "" : path}`;
  return absolute
    .split("/")
    .filter((key) => key.length > 0)
    .map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** A pointer's segments; a pointer may be written with or without its leading `/`. */
const segments = (pointer: string): string[] => pointer.split("/").filter(Boolean);

export interface Match {
  value: unknown;
  /** The array indexes each `*` took, in order. */
  stars: number[];
}

const isContainer = (value: unknown): value is object => typeof value === "object" && value !== null;

/** A value's items: an array's, or an object's values in order; none for a scalar. */
const itemsOf = (value: unknown): unknown[] => (isContainer(value) ? Object.values(value) : []);

/** Where one segment takes a match: each item for `*`, the named member otherwise. */
function step({ value, stars }: Match, segment: string): Match[] {
  if (segment === "*") return itemsOf(value).map((item, index) => ({ value: item, stars: [...stars, index] }));
  if (isContainer(value) && Object.hasOwn(value, segment)) {
    return [{ value: (value as Record<string, unknown>)[segment], stars }];
  }
  return [];
}

/** Every value a pointer with `*`s reaches in a component. */
export function matchAll(root: unknown, pointer: string): Match[] {
  let matches: Match[] = [{ value: root, stars: [] }];
  for (const segment of segments(pointer)) matches = matches.flatMap((match) => step(match, segment));
  return matches;
}

/** The value a pointer reaches when its `*`s take the given indexes (a column's `format` beside its `field`). */
export function valueAt(root: unknown, pointer: string, stars: number[]): unknown {
  let value = root;
  let star = 0;
  for (const segment of segments(pointer)) {
    if (!isContainer(value)) return undefined;
    if (segment === "*") {
      value = itemsOf(value)[Number(stars[star])];
      star += 1;
    } else {
      value = Object.hasOwn(value, segment) ? (value as Record<string, unknown>)[segment] : undefined;
    }
  }
  return value;
}
