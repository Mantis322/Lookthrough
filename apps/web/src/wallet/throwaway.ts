// loaded on demand: a dynamic import of core's barrel would pull all of it onto the landing page
import { keypairSigner, testnet } from "@lookthrough/core";
import { Keypair } from "@stellar/stellar-sdk";
import { PASSPHRASE, type Signer } from "./signers";

export function throwawaySigner(secret: string): Signer {
  const signer = keypairSigner(Keypair.fromSecret(secret));
  return {
    address: signer.address,
    signTransaction: async (xdr) => (await signer.signTransaction(xdr, { networkPassphrase: PASSPHRASE })) as string,
  };
}

/** A new account funded by Friendbot; returns its secret. */
export async function createThrowaway(): Promise<string> {
  const key = Keypair.random();
  const response = await fetch(`${testnet.friendbotUrl}/?addr=${key.publicKey()}`);
  if (!response.ok) throw new Error("Friendbot did not fund the account. It is sometimes busy; try again in a moment.");
  return key.secret();
}
