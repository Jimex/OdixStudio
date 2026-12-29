// Several selected rows of a list.
import type {Keys} from './VirtualList';

export interface Marks {
  /** The first and last rows of what is selected. */
  ranges: [number, number][];
  /** Where a range started that Shift extends. */
  from: number;
  /** The row picked last. */
  at: number;
}

export const covers = (m: Marks, i: number) => m.ranges.some(([a, b]) => a <= i && i <= b);
export const size = (m: Marks) => m.ranges.reduce((n, [a, b]) => n + b - a + 1, 0);

/** Takes a row out of the ranges, or adds it. */
function toggled(ranges: [number, number][], i: number): [number, number][] {
  if (!ranges.some(([a, b]) => a <= i && i <= b)) return [...ranges, [i, i]];
  return ranges.flatMap(([a, b]): [number, number][] => (i < a || i > b ? [[a, b]] : ([[a, i - 1], [i + 1, b]] as [number, number][]).filter(([x, y]) => x <= y)));
}

/** What is selected once row `i` was picked with these keys. Something always is. */
export function marked(m: Marks | null, i: number, keys: Keys): Marks {
  if (m && keys.shift) return {ranges: [[Math.min(m.from, i), Math.max(m.from, i)]], from: m.from, at: i};
  const ranges = m && keys.ctrl ? toggled(m.ranges, i) : [];
  return {ranges: ranges.length ? ranges : [[i, i]], from: i, at: i};
}
