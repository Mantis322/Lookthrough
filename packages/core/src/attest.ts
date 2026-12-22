import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { xdr } from "@stellar/stellar-sdk";
import { addressVal, i128Val, u64Val } from "./xdr.js";

const context = utf8ToBytes("lookthrough/v1");

export interface AttestationFields {
  networkPassphrase: string;
  contract: string;
  id: bigint;
  root: Uint8Array;
  leafCount: number;
  allocated: bigint;
  reportHash: Uint8Array;
}

export function attestationMessage(f: AttestationFields): Uint8Array {
  const value = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("LT_ATTEST"),
    xdr.ScVal.scvBytes(sha256(utf8ToBytes(f.networkPassphrase))),
    addressVal(f.contract),
    u64Val(f.id),
    xdr.ScVal.scvBytes(f.root),
    xdr.ScVal.scvU32(f.leafCount),
    i128Val(f.allocated),
    xdr.ScVal.scvBytes(f.reportHash),
  ]);
  return sha256(value.toXDR());
}

export interface AttestorKey {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

/** `seed` is 32 bytes; random when omitted. */
export function generateAttestorKey(seed?: Uint8Array): AttestorKey {
  return ml_dsa65.keygen(seed);
}

export function signAttestation(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  return ml_dsa65.sign(message, secretKey, { context });
}

export function verifyAttestation(message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean {
  return ml_dsa65.verify(signature, message, publicKey, { context });
}
