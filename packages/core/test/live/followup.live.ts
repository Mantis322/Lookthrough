import { Asset, Contract, Keypair, Operation, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { generateAttestorKey, signAttestation } from "../../src/attest.js";
import {
  DistributorClient,
  keypairSigner,
  recompute,
  reportAttestationMessage,
  sendTransaction,
} from "../../src/client.js";
import { testnet } from "../../src/config.js";
import { FollowUpError, buildFollowUpReport, openReport } from "../../src/followup.js";
import type { Report } from "../../src/report.js";
import { RpcChainReader, withRetry } from "../../src/rpc.js";
import { addressVal, i128Val } from "../../src/xdr.js";

const XLM = 10_000_000n;
// this adds public entries: set LOOKTHROUGH_DISTRIBUTOR to keep them off the deployed list
const network = { ...testnet, distributor: process.env.LOOKTHROUGH_DISTRIBUTOR ?? testnet.distributor };

describe("live testnet: held money and its follow-up", () => {
  it("resolves a held contract share and pays the issuer's list", async () => {
    const [issuer, alice, bob, carol] = [0, 1, 2, 3].map(() => Keypair.random()) as [Keypair, Keypair, Keypair, Keypair];
    await Promise.all(
      [issuer, alice, bob, carol].map(async (k) => {
        const response = await fetch(`${testnet.friendbotUrl}?addr=${k.publicKey()}`);
        expect(response.ok).toBe(true);
      }),
    );
    const client = new DistributorClient(network, keypairSigner(issuer));
    const send = (operations: xdr.Operation[], cosigners: Keypair[] = []) =>
      sendTransaction(client.server, testnet.passphrase, [issuer, ...cosigners].map(keypairSigner), operations);
    const latest = async () => (await withRetry(() => client.server.getLatestLedger())).sequence;

    const fund = new Asset("HELD", issuer.publicKey());
    const asset = fund.contractId(testnet.passphrase);
    const payout = Asset.native().contractId(testnet.passphrase);
    // any contract Lookthrough cannot see through will do; the native asset contract is one
    const opaque = payout;
    const start = await latest();
    await send([Operation.createStellarAssetContract({ asset: fund })]);
    await send(
      [
        Operation.changeTrust({ asset: fund, source: alice.publicKey() }),
        Operation.payment({ destination: alice.publicKey(), asset: fund, amount: "100" }),
      ],
      [alice],
    );
    await send([
      new Contract(asset).call("transfer", addressVal(issuer.publicKey()), addressVal(opaque), i128Val(100n * XLM)),
    ]);

    const attestor = generateAttestorKey();
    const recordLedger = (await latest()) + 3;
    const { result: id } = await client.announce({
      asset,
      payout,
      total: 20n * XLM,
      recordLedger,
      reviewSecs: 0n,
      claimDeadline: BigInt(Math.floor(Date.now() / 1000) + 30 * 24 * 3600),
      attestor: attestor.publicKey,
    });
    while ((await latest()) <= recordLedger) await new Promise((resolve) => setTimeout(resolve, 1000));

    const publishAndAttest = async (target: bigint, report: Omit<Report, "report">) => {
      await client.publish(target, {
        root: report.tree.root,
        leafCount: report.leaves.length,
        allocated: report.allocated,
        reportHash: report.reportHash,
      });
      const message = reportAttestationMessage(network, target, { ...report, report: "" });
      await client.attest(target, signAttestation(message, attestor.secretKey));
    };

    const parent = await recompute({ config: network, distribution: await client.get(id), fromLedger: start });
    await publishAndAttest(id, parent);
    const held = parent.leaves.find((leaf) => leaf.held)!;
    expect(held).toMatchObject({ holder: opaque, amount: 10n * XLM });
    const { result: childId } = await client.resolveHeld(id, held, parent.tree.proofs[held.index]!);

    const child = await client.get(childId);
    expect(child).toMatchObject({ parent: { id, index: held.index }, total: 10n * XLM });
    await expect(recompute({ config: network, distribution: child })).rejects.toThrow(FollowUpError);

    const list = buildFollowUpReport({
      config: network,
      distribution: child,
      entries: [
        { holder: bob.publicKey(), amount: 7n * XLM },
        { holder: carol.publicKey(), amount: 3n * XLM },
      ],
    });
    await publishAndAttest(childId, list);

    // from here on only the published file is used
    const opened = openReport({ config: network, distribution: await client.get(childId), json: list.report });
    const reader = new RpcChainReader(testnet);
    const before = await Promise.all(opened.leaves.map((leaf) => reader.balance(payout, leaf.holder)));
    for (const leaf of opened.leaves) await client.push(childId, leaf, opened.tree.proofs[leaf.index]!);
    const after = await Promise.all(opened.leaves.map((leaf) => reader.balance(payout, leaf.holder)));
    expect(after.map((amount, i) => amount - before[i]!)).toEqual(opened.leaves.map((leaf) => leaf.amount));
    expect((await client.get(childId)).paid).toBe(10n * XLM);
  }, 240_000);
});
