import type { Snapshot } from "@lookthrough/core";
import { expect, test } from "vitest";
import { autoOpens, buildBlocks, placeBlocks, reached, spreadLabels, sumAmounts } from "./paneModel";

const owner = (holder: string, units: bigint, path: string[] = [], held = false) => ({
  holder,
  units,
  held,
  routes: [{ path, units }],
});

const nested: Snapshot = {
  totalUnits: 1000n,
  owners: [owner("alice", 500n), owner("bob", 300n, ["pool"]), owner("carol", 200n, ["pool", "vault"])],
  intermediaries: [
    { address: "pool", token: "fund", kind: "blend-pool", units: 500n },
    { address: "vault", token: "fund", kind: "vault", units: 200n },
  ],
};
const amounts = new Map([["alice", 500n], ["bob", 300n], ["carol", 200n]]);

test("nests owners behind the contracts that hold for them", () => {
  const blocks = buildBlocks(nested, amounts);
  expect(blocks.map((b) => [b.address, b.amount])).toEqual([["alice", 500n], ["pool", 500n]]);
  expect(blocks[1]!.children.map((b) => b.address)).toEqual(["bob", "vault"]);
  expect([blocks[0]!.role, blocks[1]!.children[0]!.role]).toEqual(["Direct holder", "Pool lender"]);
  expect([0, 1, 2].map((d) => reached(blocks, d))).toEqual([500n, 800n, 1000n]);
});

test("heights in one column are proportional and children fill their parent", () => {
  const placed = placeBlocks(buildBlocks(nested, amounts));
  const at = (address: string) => placed.find((p) => p.block.address === address)!;
  expect(at("alice").height + at("pool").height).toBe(1);
  expect(at("bob").top).toBe(at("pool").top);
  expect(at("bob").height + at("vault").height).toBe(at("pool").height);
  expect(at("carol").depth).toBe(2);
});

test("groups the long tail without losing money and never counts held as reached", () => {
  const owners = Array.from({ length: 150 }, (_, i) => owner(`h${i}`, BigInt(i + 1)));
  owners.push(owner("stuck", 10n, [], true));
  const blocks = buildBlocks({ totalUnits: 0n, owners, intermediaries: [] }, new Map(owners.map((o) => [o.holder, o.units])));
  expect(blocks.length).toBe(8);
  expect(blocks.find((b) => b.kind === "group")!.count).toBe(144);
  expect(sumAmounts(blocks)).toBe(11335n);
  expect(reached(blocks, 0)).toBe(11325n);
});

test("labels never overlap and stay inside", () => {
  expect(spreadLabels([0, 2, 4], 40, 200)).toEqual([0, 40, 80]);
  expect(spreadLabels([180, 190], 40, 200)).toEqual([120, 160]);
});

test("only a finished run opens the pane, and only if nobody has", () => {
  expect(autoOpens(true, false)).toBe(true);
  expect(autoOpens(false, false)).toBe(false);
  expect(autoOpens(true, true)).toBe(false);
});
