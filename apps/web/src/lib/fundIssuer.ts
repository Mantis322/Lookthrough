import { testnet } from "@lookthrough/core";
import { Asset } from "@stellar/stellar-sdk";

/**
 * The issuer behind a token, read from its `name` ("CODE:G..." for a Stellar asset contract).
 * Any contract can claim any name, so it counts only if that asset's contract is the token itself.
 */
export function issuerOf(asset: string, name: unknown): string | undefined {
  const [code, issuer, ...rest] = String(name).split(":");
  if (!code || !issuer || rest.length) return undefined;
  try {
    return new Asset(code, issuer).contractId(testnet.passphrase) === asset ? issuer : undefined;
  } catch {
    return undefined;
  }
}
