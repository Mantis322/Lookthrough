import { allocate, type Snapshot } from "@lookthrough/core";
import type { ReactNode } from "react";
import { Pane } from "./Pane";

const owner = (holder: string, units: bigint, path: string[] = []) => ({ holder, units, held: false, routes: [{ path, units }] });

/** The scenario the sandbox runs, as an illustration where no real payout is on screen. */
const snapshot: Snapshot = {
  totalUnits: 1000n,
  owners: [owner("alice", 500n), owner("bob", 300n, ["pool"]), owner("carol", 200n, ["pool", "vault"])],
  intermediaries: [
    { address: "pool", token: "fund", kind: "blend-pool", units: 500n },
    { address: "vault", token: "fund", kind: "vault", units: 200n },
  ],
};
const amounts = allocate(10_000_000_000n, snapshot.owners.map((o): [string, bigint] => [o.holder, o.units]));
const names = { alice: "Alice", bob: "Bob", carol: "Carol", pool: "Blend pool", vault: "Vault" };

export const exampleNote = "Example: 1,000 DUSD on 1,000 fund shares. The Blend pool holds 500 shares for two owners.";

export function Example({ intro }: { intro?: ReactNode }) {
  return <Pane snapshot={snapshot} amounts={amounts} currency={{ decimals: 7, symbol: "DUSD" }} names={names} intro={intro} />;
}
