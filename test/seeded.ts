// A fixed-seed generator for the fuzz tests: the same values every run, so a failure can be replayed.

export interface Seeded {
  /** A whole number from 0 up to, not including, `n`. */
  random: (n: number) => number;
  /** One of `items`. */
  pick: <T>(items: readonly T[]) => T;
}

export function seeded(seed: number): Seeded {
  let state = seed;
  const random = (n: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % n;
  };
  const pick = <T>(items: readonly T[]): T => {
    const item = items[random(items.length)];
    if (item === undefined) throw new Error("There's nothing to pick from.");
    return item;
  };
  return { random, pick };
}
