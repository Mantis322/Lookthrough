import { Address, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";

export const addressVal = (address: string): xdr.ScVal => new Address(address).toScVal();
export const i128Val = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: "i128" });
export const u64Val = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: "u64" });

/** Addresses decode to strkeys, i128 to bigint, maps to objects, vecs to arrays. */
export const decodeScVal = (base64: string): unknown => scValToNative(xdr.ScVal.fromXDR(base64, "base64"));

export function asString(value: unknown): string {
  if (typeof value !== "string") throw new TypeError(`Expected an address or symbol in event, got ${typeof value}`);
  return value;
}

export function asBigint(value: unknown): bigint {
  if (typeof value !== "bigint") throw new TypeError(`Expected an integer amount in event, got ${typeof value}`);
  return value;
}
