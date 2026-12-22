import { Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { replayBalances, replayBlendShares } from "../src/replay.js";
import {
  HistoryGapError,
  type ChainReader,
  type Classification,
  type EventSource,
  type LoadedEvents,
  type RawEvent,
} from "../src/types.js";
import { addressVal, i128Val } from "../src/xdr.js";

const bytes = (name: string): Uint8Array => sha256(utf8ToBytes(name));
export const account = (name: string): string => Keypair.fromRawEd25519Seed(bytes(name)).publicKey();
export const contract = (name: string): string => StrKey.encodeContract(bytes(name));

export const alice = account("alice");
export const bob = account("bob");
export const carol = account("carol");
export const ASSET = contract("asset");
export const POOL = contract("pool");
export const VAULT = contract("vault");

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const map = (entries: [xdr.ScVal, xdr.ScVal][]) =>
  xdr.ScVal.scvMap(entries.map(([key, val]) => new xdr.ScMapEntry({ key, val })));

let sequence = 0;
function event(contractId: string, ledger: number, topics: xdr.ScVal[], value: xdr.ScVal): RawEvent {
  return {
    id: String(++sequence).padStart(12, "0"),
    ledger,
    contractId,
    txHash: `tx${sequence}`,
    topics: topics.map((t) => t.toXDR("base64")),
    value: value.toXDR("base64"),
  };
}

const assetString = xdr.ScVal.scvString("FUND:ISSUER");

export const mint = (to: string, amount: bigint, ledger = 1, token = ASSET) =>
  event(token, ledger, [sym("mint"), addressVal(to), assetString], i128Val(amount));
export const transfer = (from: string, to: string, amount: bigint, ledger = 1, token = ASSET) =>
  event(token, ledger, [sym("transfer"), addressVal(from), addressVal(to), assetString], i128Val(amount));
export const burn = (from: string, amount: bigint, ledger = 1, token = ASSET) =>
  event(token, ledger, [sym("burn"), addressVal(from)], i128Val(amount));
export const clawback = (from: string, amount: bigint, ledger = 1, token = ASSET) =>
  event(token, ledger, [sym("clawback"), addressVal(from), assetString], i128Val(amount));
/** older form: ["mint" | "clawback", admin, holder] */
export const adminForm = (name: "mint" | "clawback", admin: string, holder: string, amount: bigint) =>
  event(ASSET, 1, [sym(name), addressVal(admin), addressVal(holder)], i128Val(amount));
/** map data, as muxed transfers and OpenZeppelin events emit */
export const mapMint = (to: string, amount: bigint, token: string) =>
  event(token, 1, [sym("mint"), addressVal(to)], map([[sym("amount"), i128Val(amount)]]));
export const muxedTransfer = (from: string, to: string, amount: bigint) =>
  event(
    ASSET,
    1,
    [sym("transfer"), addressVal(from), addressVal(to), assetString],
    map([
      [sym("amount"), i128Val(amount)],
      [sym("to_muxed_id"), xdr.ScVal.scvU32(7)],
    ]),
  );
/** SEP-56 ["deposit", operator, from, receiver] / ["withdraw", operator, receiver, owner], as OpenZeppelin vaults emit */
const vaultEvent = (name: "deposit" | "withdraw", parties: [string, string, string], shares: bigint, ledger: number, txHash?: string) => {
  const raw = event(
    VAULT,
    ledger,
    [sym(name), ...parties.map(addressVal)],
    map([
      [sym("assets"), i128Val(999n)],
      [sym("shares"), i128Val(shares)],
    ]),
  );
  return txHash ? { ...raw, txHash } : raw;
};
export const deposit = (receiver: string, shares: bigint, ledger = 1, txHash?: string) =>
  vaultEvent("deposit", [alice, alice, receiver], shares, ledger, txHash);
export const withdraw = (owner: string, shares: bigint, ledger = 1, txHash?: string) =>
  vaultEvent("withdraw", [alice, alice, owner], shares, ledger, txHash);

export const approve = () => event(ASSET, 1, [sym("approve"), addressVal(alice), addressVal(bob)], i128Val(1n));

export const blend = (
  name: "supply" | "supply_collateral" | "withdraw" | "withdraw_collateral",
  user: string,
  bTokens: bigint,
  ledger = 1,
  pool = POOL,
  asset = ASSET,
) =>
  event(pool, ledger, [sym(name), addressVal(asset), addressVal(user)], xdr.ScVal.scvVec([i128Val(999n), i128Val(bTokens)]));

export const fillAuction = (type: number, user: string, filler: string, lot: bigint, ledger = 1) =>
  event(
    POOL,
    ledger,
    [sym("fill_auction"), xdr.ScVal.scvU32(type), addressVal(user)],
    xdr.ScVal.scvVec([
      addressVal(filler),
      i128Val(100n),
      map([
        [sym("bid"), map([])],
        [sym("block"), xdr.ScVal.scvU32(1)],
        [sym("lot"), map([[addressVal(ASSET), i128Val(lot)]])],
      ]),
    ]),
  );

export class MemorySource implements EventSource {
  constructor(public events: RawEvent[]) {}
  async load(contractId: string, toLedger = 1000): Promise<LoadedEvents> {
    return {
      events: this.events.filter((e) => e.contractId === contractId && e.ledger <= toLedger),
      fromLedger: 1,
      toLedger,
    };
  }
}

export class GapSource implements EventSource {
  async load(): Promise<LoadedEvents> {
    throw new HistoryGapError("starts before RPC retention");
  }
}

/** Live state is whatever `truth` (by default the source's events) replays to. */
export class MemoryReader implements ChainReader {
  classifications = new Map<string, Classification>();
  truth: () => RawEvent[];
  constructor(source: MemorySource) {
    this.truth = () => source.events;
    this.pool(POOL).vault(VAULT, ASSET);
  }
  pool(id: string, asset = ASSET): this {
    this.classifications.set(`${id} ${asset}`, { kind: "blend-pool", reserveIndex: 0 });
    return this;
  }
  vault(id: string, asset: string): this {
    this.classifications.set(`${id} ${asset}`, { kind: "vault" });
    return this;
  }
  async latestLedger() {
    return 1000;
  }
  async classify(id: string, asset: string): Promise<Classification> {
    return this.classifications.get(`${id} ${asset}`) ?? { kind: "unknown" };
  }
  async balance(token: string, address: string) {
    const events = this.truth().filter((e) => e.contractId === token);
    return replayBalances(events, Infinity, token !== ASSET).get(address) ?? 0n;
  }
  async totalSupply(token: string) {
    const events = this.truth().filter((e) => e.contractId === token);
    return [...replayBalances(events, Infinity, token !== ASSET).values()].reduce((a, b) => a + b, 0n);
  }
  async blendSupply(pool: string, asset: string) {
    const events = this.truth().filter((e) => e.contractId === pool);
    return [...replayBlendShares(events, asset).values()].reduce((a, b) => a + b, 0n);
  }
  async blendShares(pool: string, asset: string, user: string) {
    return replayBlendShares(this.truth().filter((e) => e.contractId === pool), asset).get(user) ?? 0n;
  }
}

export function seeded(seed: number): (below: number) => number {
  let s = seed;
  return (below) => {
    // mulberry32
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}
