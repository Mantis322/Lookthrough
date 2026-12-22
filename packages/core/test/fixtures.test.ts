import { readFileSync } from "node:fs";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { attestationMessage, verifyAttestation, generateAttestorKey, signAttestation } from "../src/attest.js";
import { buildTree, leafHash, verifyProof } from "../src/merkle.js";

// written by the Rust contract's tests
const v = JSON.parse(readFileSync(new URL("../../../fixtures/hash-vectors.json", import.meta.url), "utf8"));
const leaf = (l: { index: number; holder: string; amount: string; held: boolean }) => ({ ...l, amount: BigInt(l.amount) });
const id = BigInt(v.distributionId);

describe("vectors shared with the Rust contract", () => {
  const hashes: Uint8Array[] = v.leaves.map((l: Parameters<typeof leaf>[0]) => leafHash(v.contract, id, leaf(l)));

  it("matches leaf hashes, root and proofs", () => {
    expect(hashes.map(bytesToHex)).toEqual(v.leaves.map((l: { hash: string }) => l.hash));
    const { root, proofs } = buildTree(hashes);
    expect(bytesToHex(root)).toBe(v.root);
    expect(proofs.map((p) => p.map(bytesToHex))).toEqual(v.proofs);
    hashes.forEach((hash, i) => expect(verifyProof(root, hash, proofs[i]!)).toBe(true));
  });

  it("matches the single-leaf tree", () => {
    const hash = leafHash(v.contract, id, leaf(v.single.leaf));
    expect(bytesToHex(buildTree([hash]).root)).toBe(v.single.root);
  });

  const a = v.attestation;
  const message = attestationMessage({
    networkPassphrase: v.networkPassphrase,
    contract: v.contract,
    id,
    root: hexToBytes(v.root),
    leafCount: a.leafCount,
    allocated: BigInt(a.allocated),
    reportHash: hexToBytes(a.reportHash),
  });

  it("matches the attestation message and verifies its signature", () => {
    expect(bytesToHex(message)).toBe(a.message);
    const signature = hexToBytes(a.signature);
    const publicKey = hexToBytes(a.publicKey);
    expect(verifyAttestation(message, signature, publicKey)).toBe(true);
    signature[100]! ^= 1;
    expect(verifyAttestation(message, signature, publicKey)).toBe(false);
  });

  it("signs and verifies with a seeded key, bound to the message", () => {
    const key = generateAttestorKey(new Uint8Array(32).fill(7));
    expect(generateAttestorKey(new Uint8Array(32).fill(7)).publicKey).toEqual(key.publicKey);
    const signature = signAttestation(message, key.secretKey);
    expect(verifyAttestation(message, signature, key.publicKey)).toBe(true);
    expect(verifyAttestation(new Uint8Array(32), signature, key.publicKey)).toBe(false);
  });
});
