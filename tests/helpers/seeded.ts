// Small deterministic generator (mulberry32). Put the seed in the test name so a failure replays.
export interface Seeded {
  next(): number;
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  string(length: number, alphabet?: string): string;
  bool(): boolean;
}

export function seeded(seed: number): Seeded {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(0, items.length - 1)];
    if (item === undefined) throw new Error('pick from empty list');
    return item;
  };
  const DEFAULT =
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ,;"\'\n\t-_.é漢🦆';
  const string = (length: number, alphabet = DEFAULT) => {
    const chars = [...alphabet];
    let out = '';
    for (let i = 0; i < length; i++) out += pick(chars);
    return out;
  };
  return { next, int, pick, string, bool: () => next() < 0.5 };
}
