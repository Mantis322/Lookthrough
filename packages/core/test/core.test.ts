import { StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { allocate } from "../src/allocate.js";
import { deserializeEvidence, EvidenceReader, EvidenceSource, serializeEvidence } from "../src/evidence.js";
import { buildTree, verifyProof } from "../src/merkle.js";
import { replayBalances, replayBlendShares } from "../src/replay.js";
import { buildReport } from "../src/report.js";
import { resolveSnapshot, type Snapshot } from "../src/resolve.js";
import { HistoryGapError, InconsistentHistoryError, ReconciliationError, type RawEvent } from "../src/types.js";
import {
  account, adminForm, alice, approve, ASSET, blend, bob, burn, carol, clawback, contract, deposit, fillAuction,
  GapSource, mapMint, MemoryReader, MemorySource, mint, muxedTransfer, POOL, seeded, transfer, VAULT, withdraw,
} from "./helpers.js";

async function run(events: RawEvent[], setup: (reader: MemoryReader) => void = () => {}, recordLedger = 10) {
  const source = new MemorySource(events);
  const reader = new MemoryReader(source);
  setup(reader);
  return resolveSnapshot({ asset: ASSET, recordLedger, reader, source, retryWaitMs: 0 });
}

const units = (s: Snapshot) => Object.fromEntries(s.owners.map((o) => [o.holder, o.units]));
const owner = (s: Snapshot, holder: string) => s.owners.find((o) => o.holder === holder)!;

/** The scenario in architecture.md: Alice 500 in her wallet, Bob 300 to Blend, Carol 200 to a vault that supplies Blend. */
const nested = (): RawEvent[] => [
  mint(alice, 500n),
  mint(bob, 300n),
  mint(carol, 200n),
  transfer(bob, POOL, 300n, 2),
  blend("supply_collateral", bob, 270n, 2),
  transfer(carol, VAULT, 200n, 3),
  deposit(carol, 200n, 3),
  transfer(VAULT, POOL, 200n, 3),
  blend("supply", VAULT, 180n, 3),
];

const reportFor = (snapshot: Snapshot, exclude: string[] = [], total = 1000n) =>
  buildReport({
    network: "Test SDF Network ; September 2015",
    contract: contract("distributor"),
    distributionId: 1n,
    asset: ASSET,
    payout: contract("usd"),
    total,
    recordLedger: 10,
    exclude,
    snapshot,
  });

describe("allocate", () => {
  it("gives leftovers to the largest remainders, ties by key", () => {
    expect(Object.fromEntries(allocate(10n, [["c", 1n], ["b", 1n], ["a", 1n]]))).toEqual({ a: 4n, b: 3n, c: 3n });
    expect(Object.fromEntries(allocate(10n, [["a", 1n], ["b", 2n]]))).toEqual({ a: 3n, b: 7n });
    // code-unit order: "Z" sorts before "a"
    expect(allocate(1n, [["a", 1n], ["Z", 1n]]).get("Z")).toBe(1n);
  });

  it("rejects bad weights", () => {
    expect(() => allocate(1n, [["a", -1n], ["b", 2n]])).toThrow(RangeError);
    expect(() => allocate(1n, [["a", 0n]])).toThrow(RangeError);
    expect(() => allocate(1n, [])).toThrow(RangeError);
    expect(() => allocate(1n, [["a", 1n], ["a", 1n]])).toThrow(RangeError);
  });

  it("conserves exactly, stays within one unit of the exact share and ignores input order", () => {
    const random = seeded(1);
    for (let n = 0; n < 5000; n++) {
      const total = BigInt(random(1_000_000)) * BigInt(random(1_000_000) + 1) * (n % 7 === 0 ? 10n ** 20n : 1n);
      const weights: [string, bigint][] = Array.from({ length: random(12) + 1 }, (_, i) => [`k${i}`, BigInt(random(1000))]);
      weights[0]![1] += 1n;
      const sum = weights.reduce((a, [, w]) => a + w, 0n);
      const result = allocate(total, weights);
      expect([...result.values()].reduce((a, v) => a + v, 0n)).toBe(total);
      for (const [key, weight] of weights) {
        const extra = result.get(key)! - (total * weight) / sum;
        expect(extra === 0n || extra === 1n).toBe(true);
        if (weight === 0n) expect(result.get(key)).toBe(0n);
      }
      expect(allocate(total, [...weights].reverse())).toEqual(result);
    }
  });
});

describe("merkle", () => {
  it("proves every leaf for any tree size", () => {
    const random = seeded(2);
    for (let size = 1; size <= 33; size++) {
      const leaves = Array.from({ length: size }, () => Uint8Array.from({ length: 32 }, () => random(256)));
      const { root, proofs } = buildTree(leaves);
      leaves.forEach((leaf, i) => expect(verifyProof(root, leaf, proofs[i]!)).toBe(true));
      expect(verifyProof(root, new Uint8Array(32), proofs[0]!)).toBe(false);
    }
    expect(() => buildTree([])).toThrow();
  });
});

describe("replay", () => {
  it("handles every token event shape and ignores the rest", () => {
    const claimable = StrKey.encodeClaimableBalance(new Uint8Array(33));
    const balances = replayBalances([
      mint(alice, 100n),
      adminForm("mint", carol, bob, 50n),
      mapMint(alice, 5n, ASSET),
      muxedTransfer(alice, bob, 10n),
      transfer(alice, alice, 95n),
      transfer(alice, claimable, 4n),
      burn(bob, 5n),
      clawback(alice, 6n),
      adminForm("clawback", carol, bob, 5n),
      approve(),
    ]);
    expect(Object.fromEntries(balances)).toEqual({ [alice]: 85n, [bob]: 50n, [claimable]: 4n });
  });

  it("reads deposit and withdraw as share moves for vaults only", () => {
    const events = [deposit(bob, 10n), deposit(carol, 5n), withdraw(bob, 4n), transfer(carol, alice, 2n, 1, VAULT)];
    expect(Object.fromEntries(replayBalances(events.slice(0, 3), Infinity, true))).toEqual({ [bob]: 6n, [carol]: 5n });
    expect(Object.fromEntries(replayBalances(events, Infinity, true))).toEqual({ [bob]: 6n, [carol]: 3n, [alice]: 2n });
    expect(replayBalances(events.slice(0, 3)).size).toBe(0);
  });

  it("counts shares once for vaults that emit mint and burn as well", () => {
    const events = [
      { ...mapMint(bob, 10n, VAULT), txHash: "a" },
      deposit(bob, 10n, 1, "a"),
      { ...burn(bob, 4n, 2, VAULT), txHash: "b" },
      withdraw(bob, 4n, 2, "b"),
    ];
    expect(Object.fromEntries(replayBalances(events, Infinity, true))).toEqual({ [bob]: 6n });
  });

  it("throws on a history that goes negative", () => {
    expect(() => replayBalances([transfer(alice, bob, 1n)])).toThrow(InconsistentHistoryError);
    expect(() => replayBlendShares([blend("withdraw", alice, 1n)], ASSET)).toThrow(InconsistentHistoryError);
  });

  it("moves lot bTokens on user liquidations only", () => {
    const events = [
      blend("supply_collateral", bob, 100n),
      blend("supply", bob, 10n),
      blend("supply", bob, 7n, 1, POOL, contract("other")),
      fillAuction(0, bob, carol, 60n),
      fillAuction(1, bob, carol, 40n),
      fillAuction(2, bob, carol, 40n),
      blend("withdraw_collateral", carol, 20n),
    ];
    expect(Object.fromEntries(replayBlendShares(events, ASSET))).toEqual({ [bob]: 50n, [carol]: 40n });
  });
});

describe("resolveSnapshot", () => {
  it("sees through a vault and a pool: 500 / 300 / 200", async () => {
    const { snapshot, reconciled } = await run(nested());
    expect(reconciled).toBe(true);
    expect(units(snapshot)).toEqual({ [alice]: 500n, [bob]: 300n, [carol]: 200n });
    expect(snapshot.totalUnits).toBe(1000n);
    expect(owner(snapshot, carol).routes).toEqual([{ path: [POOL, VAULT], units: 200n }]);
    expect(snapshot.intermediaries.map((i) => [i.address, i.units])).toEqual(
      expect.arrayContaining([[POOL, 500n], [VAULT, 200n]]),
    );
    const { leaves, allocated } = reportFor(snapshot);
    expect(allocated).toBe(1000n);
    expect(Object.fromEntries(leaves.map((l) => [l.holder, l.amount]))).toEqual(units(snapshot));
    expect(leaves.every((l) => !l.held)).toBe(true);
  });

  it("sees through a vault that emits both mint and deposit, counting once", async () => {
    const events = [mint(VAULT, 9n), { ...mapMint(bob, 2n, VAULT), txHash: "a" }, deposit(bob, 2n, 1, "a"), deposit(carol, 1n)];
    const { snapshot } = await run(events);
    expect(units(snapshot)).toEqual({ [bob]: 6n, [carol]: 3n });
  });

  it("merges one owner reached by three routes into one leaf, rounding the vault once", async () => {
    const { snapshot } = await run([
      mint(alice, 100n),
      mint(VAULT, 3n),
      mint(POOL, 8n),
      blend("supply", alice, 1n),
      blend("supply", VAULT, 1n),
      mapMint(alice, 1n, VAULT),
      mapMint(bob, 2n, VAULT),
    ]);
    // the vault has 3 direct + 4 from the pool = 7 units, split 1:2 as 2 and 5
    expect(units(snapshot)).toEqual({ [alice]: 106n, [bob]: 5n });
    const { routes } = owner(snapshot, alice);
    expect(routes.map((r) => r.path)).toEqual([[], [POOL], [POOL, VAULT], [VAULT]]);
    expect(routes.reduce((a, r) => a + r.units, 0n)).toBe(106n);
    expect(reportFor(snapshot).leaves.filter((l) => l.holder === alice)).toHaveLength(1);
  });

  it("merges wallet and pool holdings into exactly one leaf", async () => {
    const { snapshot } = await run([mint(alice, 10n), mint(POOL, 5n), blend("supply", alice, 5n)]);
    expect(reportFor(snapshot).leaves).toEqual([{ index: 0, holder: alice, amount: 1000n, held: false }]);
  });

  it("refuses incomplete history", async () => {
    const source = new GapSource();
    const reader = new MemoryReader(new MemorySource([]));
    await expect(resolveSnapshot({ asset: ASSET, recordLedger: 10, reader, source })).rejects.toThrow(HistoryGapError);
  });

  it("refuses history that ends before the record ledger", async () => {
    await expect(run([mint(alice, 1n)], () => {}, 1001)).rejects.toThrow(/before the record ledger/);
  });

  it("ignores moves after the record ledger", async () => {
    const { snapshot } = await run([...nested(), transfer(alice, bob, 500n, 11), blend("withdraw_collateral", bob, 270n, 12)]);
    expect(units(snapshot)).toEqual({ [alice]: 500n, [bob]: 300n, [carol]: 200n });
  });

  it("holds a donation to a vault or pool without depositors", async () => {
    const { snapshot } = await run([mint(alice, 1n), mint(VAULT, 2n), mint(POOL, 3n)]);
    for (const address of [VAULT, POOL]) {
      expect(owner(snapshot, address)).toMatchObject({ held: true, reason: "no recorded depositors" });
    }
    expect(reportFor(snapshot).allocated).toBe(1000n);
  });

  it("follows a liquidation", async () => {
    const { snapshot } = await run([mint(POOL, 100n), blend("supply_collateral", bob, 100n), fillAuction(0, bob, carol, 25n, 2)]);
    expect(units(snapshot)).toEqual({ [bob]: 75n, [carol]: 25n });
  });

  it("classifies a pool for the token being split, e.g. vault shares supplied to it", async () => {
    const events = [mint(VAULT, 10n), mapMint(POOL, 5n, VAULT), blend("supply", bob, 1n, 1, POOL, VAULT)];
    const seen = await run(events, (r) => r.pool(POOL, VAULT));
    expect(owner(seen.snapshot, bob).routes).toEqual([{ path: [VAULT, POOL], units: 10n }]);
    const unseen = await run(events);
    expect(owner(unseen.snapshot, POOL)).toMatchObject({ units: 10n, held: true, reason: "unknown contract" });
  });

  it("holds claimable balances", async () => {
    const claimable = StrKey.encodeClaimableBalance(new Uint8Array(33));
    const { snapshot } = await run([mint(alice, 10n), transfer(alice, claimable, 4n)]);
    expect(owner(snapshot, claimable)).toMatchObject({ units: 4n, held: true });
    expect(reportFor(snapshot).leaves.find((l) => l.holder === claimable)?.held).toBe(true);
  });

  it("holds what goes round a cycle", async () => {
    const other = contract("pool2");
    const { snapshot } = await run(
      [mint(POOL, 9n), blend("supply", other, 1n), blend("supply", POOL, 1n, 1, other), blend("supply", bob, 1n, 1, other)],
      (r) => r.pool(other),
    );
    expect(units(snapshot)).toEqual({ [POOL]: 9n });
    expect(owner(snapshot, POOL)).toMatchObject({ held: true, reason: "cycle" });
  });

  it("holds what is nested deeper than 8", async () => {
    const chain = Array.from({ length: 9 }, (_, i) => contract(`p${i}`));
    const events = [mint(chain[0]!, 7n), ...chain.map((p, i) => blend("supply", chain[i + 1] ?? bob, 1n, 1, p))];
    const { snapshot } = await run(events, (r) => chain.forEach((p) => r.pool(p)));
    expect(owner(snapshot, chain[8]!)).toMatchObject({ units: 7n, reason: "too deep" });
    const eight = await run([mint(chain[1]!, 7n), ...events.slice(2)], (r) => chain.forEach((p) => r.pool(p)));
    expect(units(eight.snapshot)).toEqual({ [bob]: 7n });
  });

  it("conserves units and route sums over random vault and pool graphs", async () => {
    const random = seeded(3);
    for (let n = 0; n < 200; n++) {
      const people = [alice, bob, carol, account("dan")];
      const person = () => people[random(people.length)]!;
      const events = [mint(VAULT, BigInt(random(500))), mint(POOL, BigInt(random(500) + 1)), mint(person(), BigInt(random(99)))];
      if (random(3) > 0) events.push(blend("supply", VAULT, BigInt(random(50) + 1)));
      for (let i = random(4); i > 0; i--) events.push(blend("supply", person(), BigInt(random(50) + 1)));
      for (let i = random(4); i > 0; i--) events.push(mapMint(person(), BigInt(random(50) + 1), VAULT));
      const { snapshot } = await run(events);
      expect(snapshot.owners.reduce((a, o) => a + o.units, 0n)).toBe(snapshot.totalUnits);
      for (const o of snapshot.owners) expect(o.routes.reduce((a, r) => a + r.units, 0n)).toBe(o.units);
    }
  });
});

describe("reconciliation", () => {
  it("reports mismatches with live state", async () => {
    const error = await run([mint(POOL, 10n), blend("supply", bob, 5n)], (r) => {
      r.truth = () => [mint(POOL, 10n), blend("supply", bob, 6n)];
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReconciliationError);
    expect((error as ReconciliationError).mismatches).toEqual([
      { contract: POOL, asset: ASSET, address: bob, replayed: 5n, live: 6n },
      { contract: POOL, asset: ASSET, address: "total supply", replayed: 5n, live: 6n },
    ]);
  });

  it("refuses a history that misses a holder who never moved again", async () => {
    const error = await run([mint(alice, 10n)], (r) => {
      r.truth = () => [mint(bob, 7n), mint(alice, 10n)];
    }).catch((e: unknown) => e);
    expect((error as ReconciliationError).mismatches).toEqual([
      { contract: ASSET, asset: ASSET, address: "total supply", replayed: 10n, live: 17n },
    ]);
  });

  it("waits out a supply figure that trails the events", async () => {
    let reads = 0;
    const { snapshot } = await run([mint(alice, 10n)], (r) => {
      const supply = r.totalSupply.bind(r);
      r.totalSupply = async (token) => (++reads < 3 ? 0n : supply(token));
    });
    expect(snapshot.totalUnits).toBe(10n);
  });

  it("retries when the head moved and new events appeared", async () => {
    const source = new MemorySource([mint(alice, 10n)]);
    const reader = new MemoryReader(source);
    const later = transfer(alice, bob, 3n, 20);
    let reads = 0;
    reader.truth = () => {
      if (++reads === 1) source.events = [...source.events, later];
      return [mint(alice, 10n), later];
    };
    const { snapshot, evidence } = await resolveSnapshot({ asset: ASSET, recordLedger: 10, reader, source });
    expect(units(snapshot)).toEqual({ [alice]: 10n });
    expect(evidence.events[ASSET]).toHaveLength(1);
  });

  it("gives up when the head keeps moving", async () => {
    const source = new MemorySource([mint(alice, 10n)]);
    const reader = new MemoryReader(source);
    let loads = 0;
    reader.truth = () => {
      source.events = [...source.events, mint(bob, 1n, 20)];
      loads++;
      return [];
    };
    await expect(resolveSnapshot({ asset: ASSET, recordLedger: 10, reader, source, retryWaitMs: 0 })).rejects.toThrow(ReconciliationError);
    expect(loads).toBeLessThan(20);
  });
});

describe("report", () => {
  it("removes excluded holders before the payout and drops zero amounts", async () => {
    const { snapshot } = await run([mint(alice, 1_000_000n), mint(bob, 1n), mint(carol, 5n)]);
    expect(reportFor(snapshot, [alice], 6n).leaves.map((l) => [l.holder, l.amount])).toEqual(
      expect.arrayContaining([[bob, 1n], [carol, 5n]]),
    );
    expect(reportFor(snapshot, [], 1n).leaves).toEqual([{ index: 0, holder: alice, amount: 1n, held: false }]);
    expect(() => reportFor(snapshot, [alice, bob, carol])).toThrow(/No eligible/);
  });

  it("is canonical, and independent of event order and of the head ledger", async () => {
    const events = nested();
    const a = reportFor((await run(events)).snapshot, [bob, alice]);
    const b = reportFor((await run([...events].reverse().concat(transfer(alice, bob, 1n, 50)))).snapshot, [alice, bob, bob]);
    expect(b.report).toBe(a.report);
    expect(b.reportHash).toEqual(a.reportHash);
    expect(a.report).not.toContain("reconciled");
    expect(a.report.startsWith('{"allocated":"1000","asset":')).toBe(true);
    a.leaves.forEach((_, i) => expect(a.tree.proofs[i]).toBeDefined());
  });
});

describe("evidence", () => {
  it("round-trips to a byte-identical report without live state", async () => {
    const live = await run([...nested(), transfer(alice, bob, 1n, 50)]);
    const evidence = deserializeEvidence(serializeEvidence(live.evidence));
    expect(evidence.events[ASSET]!.every((e) => e.ledger <= 10)).toBe(true);
    const input = { asset: ASSET, recordLedger: 10, reader: new EvidenceReader(evidence), source: new EvidenceSource(evidence) };
    const archived = await resolveSnapshot({ ...input, skipReconciliation: true });
    expect(archived.reconciled).toBe(false);
    expect(reportFor(archived.snapshot).report).toBe(reportFor(live.snapshot).report);
    await expect(resolveSnapshot(input)).rejects.toThrow(/cannot read live/);
    await expect(resolveSnapshot({ ...input, recordLedger: 11, skipReconciliation: true })).rejects.toThrow(/before the record/);
  });

  it("rejects malformed files and unknown contracts", async () => {
    expect(() => deserializeEvidence('{"version":1}')).toThrow(TypeError);
    const { evidence } = await run([mint(alice, 1n)]);
    await expect(new EvidenceSource(evidence).load(POOL)).rejects.toThrow(HistoryGapError);
    await expect(new EvidenceReader(evidence).classify(POOL, ASSET)).rejects.toThrow(HistoryGapError);
  });
});
