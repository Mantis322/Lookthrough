import { compareStrings } from "./allocate.js";
import { InconsistentHistoryError, type RawEvent } from "./types.js";
import { asBigint, asString, decodeScVal } from "./xdr.js";

type Move = (from: string | null, to: string | null, amount: bigint) => void;

function replay(events: RawEvent[], upToLedger: number, apply: (event: RawEvent, move: Move) => void): Map<string, bigint> {
  const balances = new Map<string, bigint>();
  const unique = [...new Map(events.map((e) => [e.id, e])).values()]
    .filter((e) => e.ledger <= upToLedger)
    .sort((a, b) => a.ledger - b.ledger || compareStrings(a.id, b.id));
  for (const event of unique) {
    apply(event, (from, to, amount) => {
      if (from !== null) {
        const next = (balances.get(from) ?? 0n) - amount;
        if (next < 0n) throw new InconsistentHistoryError(`Balance of ${from} goes negative at event ${event.id}`);
        balances.set(from, next);
      }
      if (to !== null) balances.set(to, (balances.get(to) ?? 0n) + amount);
    });
  }
  return balances;
}

const topic = (event: RawEvent, index: number): unknown => {
  const raw = event.topics[index];
  if (raw === undefined) throw new InconsistentHistoryError(`Event ${event.id} is missing topic ${index}`);
  return decodeScVal(raw);
};

/** i128, or a map with `amount` (muxed transfers, and OpenZeppelin's contract events). */
function amountOf(event: RawEvent): bigint {
  const data = decodeScVal(event.value);
  return asBigint(typeof data === "object" && data !== null && "amount" in data ? data.amount : data);
}

/** The older mint and clawback forms carry the admin before the holder; the current ones carry at most an asset string after it. */
function mintOrClawbackHolder(event: RawEvent): string {
  const second = event.topics.length > 2 ? topic(event, 2) : undefined;
  const isAddress = typeof second === "string" && /^[GCBL][A-Z2-7]{55,}$/.test(second);
  return asString(topic(event, isAddress ? 2 : 1));
}

const sharesOf = (event: RawEvent): bigint => asBigint((decodeScVal(event.value) as { shares?: unknown }).shares);

/**
 * SEP-41 / CAP-67 balances of one token contract's events, up to and including `upToLedger`.
 * `vault` also reads SEP-56 deposit/withdraw: OpenZeppelin vaults move shares without mint or burn events.
 */
export function replayBalances(events: RawEvent[], upToLedger = Infinity, vault = false): Map<string, bigint> {
  // vaults that emit both styles must not count the shares twice
  const emitted = new Set(vault ? events.map((e) => `${String(topic(e, 0))} ${e.txHash}`) : []);
  return replay(events, upToLedger, (event, move) => {
    switch (topic(event, 0)) {
      case "deposit":
        // topics: operator, from, receiver
        if (vault && !emitted.has(`mint ${event.txHash}`)) move(null, asString(topic(event, 3)), sharesOf(event));
        break;
      case "withdraw":
        // topics: operator, receiver, owner
        if (vault && !emitted.has(`burn ${event.txHash}`)) move(asString(topic(event, 3)), null, sharesOf(event));
        break;
      case "transfer":
        move(asString(topic(event, 1)), asString(topic(event, 2)), amountOf(event));
        break;
      case "mint":
        move(null, mintOrClawbackHolder(event), amountOf(event));
        break;
      case "burn":
        move(asString(topic(event, 1)), null, amountOf(event));
        break;
      case "clawback":
        move(mintOrClawbackHolder(event), null, amountOf(event));
        break;
    }
  });
}

/** bToken shares of one Blend v2 reserve: non-collateral supply plus collateral. */
export function replayBlendShares(events: RawEvent[], asset: string, upToLedger = Infinity): Map<string, bigint> {
  return replay(events, upToLedger, (event, move) => {
    const name = topic(event, 0);
    if (name === "supply" || name === "supply_collateral" || name === "withdraw" || name === "withdraw_collateral") {
      if (topic(event, 1) !== asset) return;
      const user = asString(topic(event, 2));
      const bTokens = asBigint((decodeScVal(event.value) as unknown[])[1]);
      if (name === "supply" || name === "supply_collateral") move(null, user, bTokens);
      else move(user, null, bTokens);
    } else if (name === "fill_auction" && topic(event, 1) === 0) {
      // only user liquidations move bTokens; bad debt and interest auctions do not
      const [filler, , auction] = decodeScVal(event.value) as [unknown, unknown, { lot: Record<string, unknown> }];
      const amount = auction.lot[asset];
      if (amount !== undefined) move(asString(topic(event, 2)), asString(filler), asBigint(amount));
    }
  });
}
