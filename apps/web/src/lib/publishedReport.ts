import type { Snapshot } from "@lookthrough/core";

export interface PublishedReport {
  id: bigint;
  snapshot: Snapshot;
  amounts: Map<string, bigint>;
}

interface Json {
  distributionId: string;
  totalUnits: string;
  owners: (Omit<Snapshot["owners"][number], "units" | "routes"> & { units: string; routes: { path: string[]; units: string }[] })[];
  intermediaries: (Omit<Snapshot["intermediaries"][number], "units"> & { units: string })[];
  leaves: { holder: string; amount: string }[];
}

/** Reads a canonical report we committed ourselves; its big integers are decimal strings. */
export function parseReport(text: string): PublishedReport {
  const r = JSON.parse(text) as Json;
  return {
    id: BigInt(r.distributionId),
    snapshot: {
      totalUnits: BigInt(r.totalUnits),
      owners: r.owners.map((o) => ({ ...o, units: BigInt(o.units), routes: o.routes.map((x) => ({ path: x.path, units: BigInt(x.units) })) })),
      intermediaries: r.intermediaries.map((i) => ({ ...i, units: BigInt(i.units) })),
    },
    amounts: new Map(r.leaves.map((l) => [l.holder, BigInt(l.amount)])),
  };
}
