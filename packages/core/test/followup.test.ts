import { bytesToHex } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { recompute, type Distribution } from "../src/client.js";
import { testnet } from "../src/config.js";
import { FollowUpError, buildFollowUpReport, openReport, parsePayoutList } from "../src/followup.js";
import { verifyProof, leafHash } from "../src/merkle.js";
import { ASSET, alice, bob, contract } from "./helpers.js";

const config = testnet;
const child: Distribution = {
  id: 7n,
  issuer: alice,
  asset: ASSET,
  payout: contract("dollar"),
  total: 100n,
  recordLedger: 10,
  reviewSecs: 0n,
  claimDeadline: 2n,
  attestor: null,
  parent: { id: 3n, index: 1 },
  snapshot: null,
  attested: false,
  paid: 0n,
  cancelled: false,
  reclaimed: false,
};
const entries = [
  { holder: bob, amount: 60n },
  { holder: contract("fund"), amount: 40n },
];
const build = (list = entries, distribution = child) => buildFollowUpReport({ config, distribution, entries: list });

/** The distribution as it looks once `report` is published. */
function published(report = build()): Distribution {
  return {
    ...child,
    snapshot: {
      root: report.tree.root,
      leafCount: report.leaves.length,
      allocated: report.allocated,
      reportHash: report.reportHash,
      opensAt: 0n,
    },
  };
}

describe("follow-up payouts", () => {
  it("is never recomputed from the ledger", async () => {
    await expect(recompute({ config, distribution: child })).rejects.toThrow(FollowUpError);
  });

  it("builds the same report whatever the list order, with provable leaves", () => {
    const report = build();
    expect(build([...entries].reverse()).report).toBe(report.report);
    expect(JSON.parse(report.report)).toMatchObject({ kind: "issuer list", parent: { id: "3", index: 1 }, allocated: "100" });
    for (const leaf of report.leaves) {
      expect(verifyProof(report.tree.root, leafHash(config.distributor, child.id, leaf), report.tree.proofs[leaf.index]!)).toBe(true);
    }
  });

  it("rejects bad lists", () => {
    const list = (...rows: [string, bigint][]) => () => build(rows.map(([holder, amount]) => ({ holder, amount })));
    expect(list([bob, 99n])).toThrow("1 less than the total 100");
    expect(list([bob, 103n])).toThrow("3 more than the total 100");
    expect(list([bob, 50n], [bob, 50n])).toThrow("more than once");
    expect(list([bob, 100n], [alice, 0n])).toThrow("above zero");
    expect(list(["MAQAA", 100n])).toThrow("Not a valid holder");
    expect(list([config.distributor, 100n])).toThrow("Not a valid holder");
    expect(() => build(entries, { ...child, parent: null })).toThrow("not a follow-up");
  });

  it("opens the published file and nothing else", () => {
    const report = build();
    const opened = openReport({ config, distribution: published(), json: report.report });
    expect(opened.leaves).toEqual(report.leaves);
    expect(bytesToHex(opened.tree.root)).toBe(bytesToHex(report.tree.root));
    expect(() => openReport({ config, distribution: published(), json: `${report.report}\n` })).toThrow("hash differs");
    // right hash, but a root that belongs to another id
    expect(() => openReport({ config, distribution: { ...published(), id: 8n }, json: report.report })).toThrow("do not match");
  });

  it("parses amounts exactly", () => {
    expect(parsePayoutList(`address,amount\n${bob}, 0.0000001\n\n${alice},922337203685.4775807\n`, 7)).toEqual([
      { holder: bob, amount: 1n },
      { holder: alice, amount: 9223372036854775807n },
    ]);
    for (const bad of [`${bob},1.00000001`, `${bob},1e3`, `${bob},-1`, `${bob};1`, bob]) {
      expect(() => parsePayoutList(bad, 7)).toThrow("Line 1");
    }
  });
});
