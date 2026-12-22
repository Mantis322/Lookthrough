import { buildReport, testnet } from "@lookthrough/core";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { expect, test } from "vitest";
import { parseReport } from "./publishedReport";

test("reads back what core writes", () => {
  const holder = Keypair.random().publicKey();
  const contract = StrKey.encodeContract(new Uint8Array(32));
  const snapshot = { totalUnits: 5n, owners: [{ holder, units: 5n, held: false, routes: [{ path: [], units: 5n }] }], intermediaries: [] };
  const { report } = buildReport({
    network: testnet.passphrase,
    contract,
    distributionId: 3n,
    asset: contract,
    payout: contract,
    total: 1000n,
    recordLedger: 9,
    exclude: [],
    snapshot,
  });
  expect(parseReport(report)).toEqual({ id: 3n, snapshot, amounts: new Map([[holder, 1000n]]) });
});
