import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { allocate, compareStrings } from "./allocate.js";
import { canonicalJson } from "./canonical.js";
import { buildTree, leafHash, type MerkleTree } from "./merkle.js";
import type { Snapshot } from "./resolve.js";
import type { Leaf } from "./types.js";

export interface ReportInput {
  /** network passphrase */
  network: string;
  /** distributor contract */
  contract: string;
  distributionId: bigint;
  asset: string;
  payout: string;
  total: bigint;
  recordLedger: number;
  exclude: string[];
  snapshot: Snapshot;
}

export interface Report {
  report: string;
  reportHash: Uint8Array;
  leaves: Leaf[];
  tree: MerkleTree;
  allocated: bigint;
}

export function buildReport(input: ReportInput): Report {
  const { snapshot, exclude, network, contract, distributionId, asset, payout, total, recordLedger } = input;
  const excluded = new Set(exclude);
  const eligible = snapshot.owners.filter((o) => !excluded.has(o.holder));
  if (eligible.length === 0) throw new RangeError("No eligible holders");
  const amounts = allocate(total, eligible.map((o): [string, bigint] => [o.holder, o.units]));
  const held = new Set(eligible.filter((o) => o.held).map((o) => o.holder));
  // allocate returns holders in string order, which is the leaf order
  const leaves: Leaf[] = [...amounts]
    .filter(([, amount]) => amount > 0n)
    .map(([holder, amount], index) => ({ index, holder, amount, held: held.has(holder) }));
  const tree = buildTree(leaves.map((leaf) => leafHash(contract, distributionId, leaf)));
  const allocated = leaves.reduce((sum, leaf) => sum + leaf.amount, 0n);
  const report = canonicalJson({
    version: 1,
    network,
    contract,
    distributionId,
    asset,
    payout,
    total,
    recordLedger,
    exclude: [...excluded].sort(compareStrings),
    totalUnits: snapshot.totalUnits,
    owners: snapshot.owners,
    intermediaries: snapshot.intermediaries,
    leaves,
    root: bytesToHex(tree.root),
    leafCount: leaves.length,
    allocated,
  });
  return { report, reportHash: sha256(utf8ToBytes(report)), leaves, tree, allocated };
}
