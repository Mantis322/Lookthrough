import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { StrKey } from "@stellar/stellar-sdk";
import { compareStrings } from "./allocate.js";
import { canonicalJson } from "./canonical.js";
import type { ClientConfig, Distribution } from "./client.js";
import { buildTree, leafHash, type MerkleTree } from "./merkle.js";
import type { Report } from "./report.js";
import type { Leaf } from "./types.js";

export class FollowUpError extends Error {
  override name = "FollowUpError";
  constructor() {
    super(
      "This payout splits an amount held for a contract Lookthrough cannot see through. " +
        "Its list comes from the issuer, not from the ledger.",
    );
  }
}

export interface FollowUpEntry {
  holder: string;
  /** in the payout token's smallest unit */
  amount: bigint;
}

export type FollowUpConfig = Pick<ClientConfig, "distributor" | "passphrase">;

const isHolder = (address: string): boolean =>
  StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address);

function commit(config: FollowUpConfig, id: bigint, leaves: Leaf[]): { tree: MerkleTree; allocated: bigint } {
  return {
    tree: buildTree(leaves.map((leaf) => leafHash(config.distributor, id, leaf))),
    allocated: leaves.reduce((sum, leaf) => sum + leaf.amount, 0n),
  };
}

/** The report of a follow-up distribution, made from the list its issuer supplies. */
export function buildFollowUpReport({
  config,
  distribution,
  entries,
}: {
  config: FollowUpConfig;
  distribution: Distribution;
  entries: FollowUpEntry[];
}): Report {
  const { id, asset, payout, total, recordLedger, parent } = distribution;
  if (!parent) throw new Error(`Distribution ${id} is not a follow-up: its list is computed from the ledger`);
  if (entries.length === 0) throw new Error("The list is empty");
  const seen = new Set<string>();
  for (const { holder, amount } of entries) {
    if (!isHolder(holder) || holder === config.distributor) {
      throw new Error(`Not a valid holder (an account G... or a contract C...): ${holder}`);
    }
    if (seen.has(holder)) throw new Error(`${holder} is listed more than once`);
    if (amount <= 0n) throw new Error(`The amount for ${holder} must be above zero`);
    seen.add(holder);
  }
  const sum = entries.reduce((acc, entry) => acc + entry.amount, 0n);
  if (sum !== total) {
    const [difference, direction] = sum < total ? [total - sum, "less"] : [sum - total, "more"];
    throw new Error(`The list adds up to ${sum}, which is ${difference} ${direction} than the total ${total} (smallest units)`);
  }

  const leaves: Leaf[] = [...entries]
    .sort((a, b) => compareStrings(a.holder, b.holder))
    .map(({ holder, amount }, index) => ({ index, holder, amount, held: false }));
  const { tree, allocated } = commit(config, id, leaves);
  const report = canonicalJson({
    version: 1,
    kind: "issuer list",
    network: config.passphrase,
    contract: config.distributor,
    distributionId: id,
    parent,
    asset,
    payout,
    total,
    recordLedger,
    leaves,
    root: bytesToHex(tree.root),
    leafCount: leaves.length,
    allocated,
  });
  return { report, reportHash: sha256(utf8ToBytes(report)), leaves, tree, allocated };
}

function parseLeaf(value: unknown, index: number): Leaf {
  const leaf = value as Partial<Record<keyof Leaf, unknown>> | null;
  if (
    leaf?.index !== index ||
    typeof leaf.holder !== "string" ||
    typeof leaf.amount !== "string" ||
    !/^\d+$/.test(leaf.amount) ||
    typeof leaf.held !== "boolean"
  ) {
    throw new Error("The report file has a malformed entry");
  }
  return { index, holder: leaf.holder, amount: BigInt(leaf.amount), held: leaf.held };
}

/**
 * Turns a published report file, computed or issuer-made, back into claimable leaves and proofs without replaying
 * anything. It proves the file is the one committed on chain, not that the list in it is right.
 */
export function openReport({
  config,
  distribution,
  json,
}: {
  config: FollowUpConfig;
  distribution: Distribution;
  json: string;
}): Pick<Report, "leaves" | "tree" | "reportHash" | "allocated"> {
  const { id, snapshot } = distribution;
  if (!snapshot) throw new Error(`Distribution ${id} has no published snapshot yet`);
  const reportHash = sha256(utf8ToBytes(json));
  if (bytesToHex(reportHash) !== bytesToHex(snapshot.reportHash)) {
    throw new Error(`This is not the report published for distribution ${id}: its hash differs from the one on chain`);
  }
  const parsed = JSON.parse(json) as { leaves?: unknown };
  if (!Array.isArray(parsed.leaves) || parsed.leaves.length === 0) throw new Error("The report file lists no entries");
  const leaves = parsed.leaves.map(parseLeaf);
  const { tree, allocated } = commit(config, id, leaves);
  if (
    bytesToHex(tree.root) !== bytesToHex(snapshot.root) ||
    leaves.length !== snapshot.leafCount ||
    allocated !== snapshot.allocated
  ) {
    throw new Error("The report's entries do not match the published root, leaf count and allocated amount");
  }
  return { leaves, tree, reportHash, allocated };
}

/** `address,amount` lines, amounts in whole tokens with at most `decimals` places. Parsed without floating point. */
export function parsePayoutList(text: string, decimals: number): FollowUpEntry[] {
  return text
    .split(/\r?\n/)
    .map((line, i) => ({ line: line.trim(), number: i + 1 }))
    .filter(({ line, number }) => line !== "" && !(number === 1 && /^address\s*,\s*amount$/i.test(line)))
    .map(({ line, number }) => {
      const match = /^([A-Z0-9]+)\s*,\s*(\d+)(?:\.(\d+))?$/.exec(line);
      const fraction = match?.[3] ?? "";
      if (!match || fraction.length > decimals) {
        throw new Error(`Line ${number} must be "address,amount" with at most ${decimals} decimal places`);
      }
      return { holder: match[1]!, amount: BigInt(match[2]! + fraction.padEnd(decimals, "0")) };
    });
}
