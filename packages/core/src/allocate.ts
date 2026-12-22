/** Plain code-unit order: localeCompare would differ between machines. */
export const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Floor shares, then leftover units to the largest remainders, ties by key ascending. Sums to `total` exactly. */
export function allocate(total: bigint, weights: Map<string, bigint> | [string, bigint][]): Map<string, bigint> {
  const entries = [...weights];
  if (total < 0n) throw new RangeError("Total must not be negative");
  if (new Set(entries.map(([key]) => key)).size !== entries.length) throw new RangeError("Duplicate weight key");
  if (entries.some(([, weight]) => weight < 0n)) throw new RangeError("Weights must not be negative");
  const sum = entries.reduce((acc, [, weight]) => acc + weight, 0n);
  if (sum === 0n) throw new RangeError("Weights sum to zero");

  const rows = entries
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([key, weight]) => ({ key, share: (total * weight) / sum, remainder: (total * weight) % sum }));
  const leftover = Number(total - rows.reduce((acc, row) => acc + row.share, 0n));
  // the sort is stable, so equal remainders stay in key order
  for (const row of [...rows].sort((a, b) => (a.remainder > b.remainder ? -1 : a.remainder < b.remainder ? 1 : 0)).slice(0, leftover)) {
    row.share += 1n;
  }
  return new Map(rows.map((row) => [row.key, row.share]));
}
