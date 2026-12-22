import { deserializeEvidence, HistoryGapError, recompute, testnet, type Distribution } from "@lookthrough/core";
import { afterEach, expect, test, vi } from "vitest";
import evidenceText from "../../../../deployments/evidence/1.json?raw";
import reportText from "../../../../deployments/evidence/1.report.json?raw";
import { report } from "./distribution";

// the live ledger has forgotten everything; replaying a file is the real thing
vi.mock("@lookthrough/core", async (original) => {
  const core = await original<typeof import("@lookthrough/core")>();
  return {
    ...core,
    recompute: (input: Parameters<typeof core.recompute>[0]) =>
      input.evidence ? core.recompute(input) : Promise.reject(new core.HistoryGapError("forgotten")),
  };
});
afterEach(() => vi.unstubAllGlobals());

/** A payout with no bundled file, published as the committed evidence computes it. */
async function payout(id: bigint): Promise<Distribution> {
  const saved = JSON.parse(reportText) as { asset: string; payout: string; total: string; recordLedger: number };
  const d = { ...saved, id, total: BigInt(saved.total), parent: null } as unknown as Distribution;
  const computed = await recompute({ config: testnet, distribution: d, evidence: deserializeEvidence(evidenceText) });
  d.snapshot = { root: computed.tree.root, leafCount: computed.leaves.length, allocated: computed.allocated, reportHash: computed.reportHash } as Distribution["snapshot"];
  return d;
}

const serve = (body: string, status = 200) => {
  const fetched = vi.fn(async (_url: string) => new Response(body, { status }));
  vi.stubGlobal("fetch", fetched);
  return fetched;
};

test("evidence from the evidence branch is used when it reproduces the published snapshot", async () => {
  const d = await payout(91n);
  const fetched = serve(evidenceText);
  await expect(report(d)).resolves.toMatchObject({ source: "archived evidence" });
  expect(fetched.mock.calls[0]![0]).toBe("https://raw.githubusercontent.com/Mantis322/Lookthrough/evidence/91.json");
});

test("anything else from there counts as no archive", async () => {
  const d = await payout(92n);
  const tampered = JSON.parse(evidenceText) as { events: Record<string, unknown[]> };
  // forget one event: still a well-formed file, but not the true history
  Object.values(tampered.events).find((list) => list.length > 1)!.pop();
  for (const [body, status] of [[JSON.stringify(tampered), 200], ["not json", 200], ["", 404], [" ".repeat(5_000_001), 200]] as const) {
    serve(body, status);
    await expect(report(d)).rejects.toThrow(HistoryGapError);
    await expect(report(d)).rejects.toThrow("forgotten");
  }
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
  await expect(report(d)).rejects.toThrow("forgotten");
  serve(evidenceText);
  await expect(report({ ...d, snapshot: null })).rejects.toThrow("forgotten");
});
