export interface Leaf {
  index: number;
  holder: string;
  amount: bigint;
  held: boolean;
}

export interface RawEvent {
  id: string;
  ledger: number;
  contractId: string;
  txHash: string;
  /** base64 ScVal XDR */
  topics: string[];
  /** base64 ScVal XDR */
  value: string;
}

export interface LoadedEvents {
  events: RawEvent[];
  fromLedger: number;
  toLedger: number;
}

export interface EventSource {
  /**
   * Every event of `contractId` from its first ledger up to `toLedger` (default: latest), successful calls only.
   * Must throw HistoryGapError when it cannot guarantee that the history is complete.
   */
  load(contractId: string, toLedger?: number): Promise<LoadedEvents>;
}

export type Classification =
  | { kind: "blend-pool"; reserveIndex: number }
  | { kind: "vault" }
  | { kind: "unknown" };

export interface ChainReader {
  latestLedger(): Promise<number>;
  /** 0 for an account without a trustline. */
  balance(token: string, address: string): Promise<bigint>;
  /** `asset` is the token the contract holds: a vault only counts if `query_asset` equals it. */
  classify(contractId: string, asset: string): Promise<Classification>;
  /** Everything in existence, wherever it sits. Proves the replay missed no holder. */
  totalSupply(token: string): Promise<bigint>;
  /** bToken supply of one reserve, the same proof for a pool's positions. */
  blendSupply(pool: string, asset: string): Promise<bigint>;
  /** bToken shares: non-collateral supply plus collateral. */
  blendShares(pool: string, asset: string, user: string): Promise<bigint>;
}

export class HistoryGapError extends Error {
  override name = "HistoryGapError";
}

export class InconsistentHistoryError extends Error {
  override name = "InconsistentHistoryError";
}

export interface Mismatch {
  contract: string;
  asset: string;
  address: string;
  replayed: bigint;
  live: bigint;
}

export class ReconciliationError extends Error {
  override name = "ReconciliationError";
  constructor(readonly mismatches: Mismatch[]) {
    super(
      "Replayed history does not match live state: " +
        mismatches
          .map((m) => `${m.contract} (asset ${m.asset}) ${m.address}: replayed ${m.replayed}, live ${m.live}`)
          .join("; "),
    );
  }
}
