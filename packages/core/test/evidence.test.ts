import { readFileSync } from "node:fs";
import { bytesToHex } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { testnet } from "../src/config.js";
import { EvidenceReader, EvidenceSource, deserializeEvidence } from "../src/evidence.js";
import { buildReport } from "../src/report.js";
import { resolveSnapshot } from "../src/resolve.js";

const read = (name: string): string =>
  readFileSync(new URL(`../../../deployments/evidence/${name}`, import.meta.url), "utf8");

describe("committed evidence of the featured distribution", () => {
  it("recomputes offline to exactly the published report", async () => {
    const id = testnet.featuredDistribution!;
    const committed = read(`${id}.report.json`);
    const terms = JSON.parse(committed) as Record<"asset" | "payout" | "total", string> & { exclude: string[] };
    const evidence = deserializeEvidence(read(`${id}.json`));
    const { snapshot } = await resolveSnapshot({
      asset: terms.asset,
      recordLedger: evidence.recordLedger,
      reader: new EvidenceReader(evidence),
      source: new EvidenceSource(evidence),
      skipReconciliation: true,
    });
    const report = buildReport({
      network: testnet.passphrase,
      contract: testnet.distributor,
      distributionId: BigInt(id),
      asset: terms.asset,
      payout: terms.payout,
      total: BigInt(terms.total),
      recordLedger: evidence.recordLedger,
      exclude: terms.exclude,
      snapshot,
    });
    expect(report.report).toBe(committed);
    // the hash the issuer published on chain
    expect(bytesToHex(report.reportHash)).toBe(testnet.featuredReportHash);
  });
});
