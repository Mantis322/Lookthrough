import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { xdr } from "@stellar/stellar-sdk";
import type { Leaf } from "./types.js";
import { addressVal, i128Val, u64Val } from "./xdr.js";

export function leafHash(contract: string, id: bigint, leaf: Leaf): Uint8Array {
  const value = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("LT_LEAF"),
    addressVal(contract),
    u64Val(id),
    xdr.ScVal.scvU32(leaf.index),
    addressVal(leaf.holder),
    i128Val(leaf.amount),
    xdr.ScVal.scvBool(leaf.held),
  ]);
  return sha256(concatBytes(Uint8Array.of(0), value.toXDR()));
}

export function nodeHash(a: Uint8Array, b: Uint8Array): Uint8Array {
  const [low, high] = compareBytes(a, b) <= 0 ? [a, b] : [b, a];
  return sha256(concatBytes(Uint8Array.of(1), low, high));
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

export interface MerkleTree {
  root: Uint8Array;
  /** proofs[i] belongs to leafHashes[i]. */
  proofs: Uint8Array[][];
}

export function buildTree(leafHashes: Uint8Array[]): MerkleTree {
  if (leafHashes.length === 0) throw new RangeError("A Merkle tree needs at least one leaf");
  const proofs: Uint8Array[][] = leafHashes.map(() => []);
  let level = leafHashes;
  for (let width = 1; level.length > 1; width *= 2) {
    proofs.forEach((proof, i) => {
      const sibling = level[Math.floor(i / width) ^ 1];
      if (sibling) proof.push(sibling);
    });
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const right = level[i + 1];
      next.push(right ? nodeHash(level[i]!, right) : level[i]!);
    }
    level = next;
  }
  return { root: level[0]!, proofs };
}

export function verifyProof(root: Uint8Array, leaf: Uint8Array, proof: Uint8Array[]): boolean {
  return compareBytes(proof.reduce(nodeHash, leaf), root) === 0;
}
