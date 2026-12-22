import { testnet } from "@lookthrough/core";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { expect, test } from "vitest";
import { issuerOf } from "./fundIssuer";

test("only the token's own contract may name its issuer", () => {
  const issuer = Keypair.random().publicKey();
  const sac = new Asset("FUND", issuer).contractId(testnet.passphrase);
  const other = new Asset("LIAR", issuer).contractId(testnet.passphrase);
  expect(issuerOf(sac, `FUND:${issuer}`)).toBe(issuer);
  expect(issuerOf(other, `FUND:${issuer}`)).toBeUndefined();
  for (const garbage of ["Fund", "FUND:nobody", "a:b:c", "TOO LONG A CODE HERE:" + issuer, "", undefined]) expect(issuerOf(sac, garbage)).toBeUndefined();
  expect(issuerOf(Asset.native().contractId(testnet.passphrase), "native")).toBeUndefined();
});
