import { expect, test } from "vitest";
import { describeError } from "../lib/errors";
import { PASSPHRASE, walletSigner, type KitLike } from "./signers";

const kit = (network: string, sign: KitLike["signTransaction"]): KitLike => ({
  getNetwork: async () => ({ networkPassphrase: network }),
  signTransaction: sign,
});
const failure = (k: KitLike) => walletSigner(k, "G").signTransaction("xdr").then(() => "signed", describeError);

test("a rejected signature says nothing was sent", async () => {
  expect(await failure(kit(PASSPHRASE, () => Promise.reject({ code: -4, message: "User rejected the request." })))).toBe(
    "The request was rejected in the wallet. Nothing was sent.",
  );
});

test("another network is refused before signing", async () => {
  let asked = false;
  const message = await failure(
    kit("Public Global Stellar Network ; September 2015", async () => {
      asked = true;
      return { signedTxXdr: "" };
    }),
  );
  expect(message).toMatch(/Switch it to Testnet/);
  expect(asked).toBe(false);
});

test("an unfunded account is told about Friendbot", () => {
  expect(describeError(new Error("Account not found: GABC"))).toMatch(/Friendbot/);
});
