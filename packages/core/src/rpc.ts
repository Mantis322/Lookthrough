import { Account, Address, Contract, Keypair, TransactionBuilder, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  HistoryGapError,
  type ChainReader,
  type Classification,
  type EventSource,
  type LoadedEvents,
  type RawEvent,
} from "./types.js";
import { addressVal } from "./xdr.js";

const PAGE_LIMIT = 1000;
/** Ledgers above `oldestLedger` to start from, so pruning does not overtake the first request. */
const PRUNE_MARGIN = 60;

export interface RetryOptions {
  attempts?: number;
  delayMs?: number;
}

/** Retries rate limits, 5xx and network failures with exponential backoff. Everything else is thrown at once. */
export async function withRetry<T>(run: () => Promise<T>, { attempts = 5, delayMs = 500 }: RetryOptions = {}): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= attempts || !isTransient(error)) throw asError(error);
      await new Promise((resolve) => setTimeout(resolve, delayMs * 2 ** (attempt - 1)));
    }
  }
}

/** The SDK throws JSON-RPC errors as plain `{code, message}` objects. */
function asError(error: unknown): unknown {
  if (error instanceof Error || typeof error !== "object" || error === null) return error;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return Object.assign(new Error(`RPC error ${String(code)}: ${String(message)}`), { code });
}

function isTransient(error: unknown): boolean {
  const e = error as { message?: unknown; code?: unknown; status?: unknown; response?: { status?: unknown } } | null;
  const status = e?.response?.status ?? e?.status;
  // -32004: the node's preflight queue is full
  if (e?.code === -32004 || /retry later|queue full/i.test(String(e?.message))) return true;
  if (typeof status === "number") return status === 429 || status >= 500;
  return /fetch failed|failed to fetch|network|ECONN|ETIMEDOUT|EAI_AGAIN|socket|timeout|status code (429|5\d\d)/i.test(
    `${String(e?.code)} ${String(e?.message)}`,
  );
}

/** The last ledger each node is known to have reached, per RPC URL so every client of it shares the floor. */
const floors = new Map<unknown, number>();
const floorKey = (server: object): unknown => (server as { serverURL?: URL }).serverURL?.toString() ?? server;

/** Call after seeing a transaction confirmed: later reads through this RPC must include that ledger. */
export function noteLedger(server: object, ledger: number): void {
  const key = floorKey(server);
  if (ledger > (floors.get(key) ?? 0)) floors.set(key, ledger);
}

export class StaleReadError extends Error {
  override name = "StaleReadError";
}

export interface FreshOptions {
  timeoutMs?: number;
  delayMs?: number;
}

/**
 * Read your writes: a load-balanced RPC can answer from a node that has not applied the latest confirmed
 * transaction yet, so such answers are thrown away and the read repeated.
 */
export async function readFresh<T extends { latestLedger: number }>(
  server: object,
  read: () => Promise<T>,
  { timeoutMs = 10_000, delayMs = 500 }: FreshOptions = {},
): Promise<T> {
  const floor = floors.get(floorKey(server));
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const response = await withRetry(read);
    if (floor === undefined || response.latestLedger >= floor) return response;
    if (Date.now() >= deadline) {
      throw new StaleReadError(
        `The RPC node is still behind ledger ${floor}, where your last transaction landed. Try again in a moment.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}

export type EventServer = Pick<rpc.Server, "getEvents" | "getHealth">;

export interface RpcEventSourceOptions {
  /** A ledger known to be before every contract involved. Saves scanning the whole retention window. */
  fromLedger?: number;
  retry?: RetryOptions;
}

export class RpcEventSource implements EventSource {
  private readonly server: EventServer;

  constructor(
    server: string | EventServer,
    private readonly options: RpcEventSourceOptions = {},
  ) {
    this.server = typeof server === "string" ? new rpc.Server(server) : server;
  }

  /**
   * Events from `fromLedger` (default: the oldest the node retains) to `toLedger` (default: latest).
   * RPC cannot say when a contract was created, so completeness is proven by the resolver's reconciliation with
   * live supply and balances; this only guarantees that the scanned range has no holes.
   */
  async load(contractId: string, toLedger?: number): Promise<LoadedEvents> {
    const { retry } = this.options;
    const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [contractId] }];
    let start = this.options.fromLedger;
    if (start === undefined) {
      const health = await withRetry(() => this.server.getHealth(), retry);
      start = Math.min(health.oldestLedger + PRUNE_MARGIN, health.latestLedger);
    }

    const events: RawEvent[] = [];
    let cursor: string | undefined;
    let target = toLedger;
    let scanned = start - 1;
    for (;;) {
      const request = cursor
        ? { cursor, filters, limit: PAGE_LIMIT }
        : { startLedger: start, filters, limit: PAGE_LIMIT };
      let page: rpc.Api.GetEventsResponse;
      try {
        page = await readFresh(this.server, () => withRetry(() => this.server.getEvents(request), retry));
      } catch (error) {
        const message = String((error as { message?: unknown }).message);
        if (/ledger range/i.test(message)) throw gap(contractId, start, message);
        throw error;
      }
      // the node must still have everything that has not been read yet
      if (page.oldestLedger > scanned + 1) throw gap(contractId, scanned + 1, `the oldest retained ledger is now ${page.oldestLedger}`);
      target ??= page.latestLedger;
      if (target > page.latestLedger) throw new RangeError(`Ledger ${target} has not closed yet`);

      for (const event of page.events) {
        if (event.ledger > target || event.inSuccessfulContractCall === false) continue;
        events.push({
          id: event.id,
          ledger: event.ledger,
          contractId,
          txHash: event.txHash,
          topics: event.topic.map((t) => t.toXDR("base64")),
          value: event.value.toXDR("base64"),
        });
      }

      // a cursor is "<toid>-<index>", and the upper 32 bits of a toid are its ledger
      const reached = Number(BigInt(page.cursor.split("-")[0]!) >> 32n);
      const full = page.events.length >= PAGE_LIMIT;
      // an empty page is not the end: the node scans a limited ledger range per call
      if (reached > target || (reached === target && !full)) break;
      if (page.cursor === cursor) throw gap(contractId, reached, "the node stopped advancing");
      cursor = page.cursor;
      scanned = reached - 1;
    }
    return { events, fromLedger: start, toLedger: target };
  }
}

const gap = (contractId: string, ledger: number, why: string): HistoryGapError =>
  new HistoryGapError(
    `Cannot read the complete history of ${contractId} from ledger ${ledger}: ${why}. ` +
      `RPC keeps events for about 7 days; use an archived evidence file for older distributions.`,
  );

export interface ReaderConfig {
  rpcUrl: string;
  /** used for the total supply of Stellar assets, which no contract call exposes */
  horizonUrl: string;
  passphrase: string;
  blendPoolFactory: string;
  reviewedVaultWasmHashes: readonly string[];
}

const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A simulated call that the contract itself rejected, as opposed to a network failure. */
export class SimulationError extends Error {
  override name = "SimulationError";
}

/** A read-only contract call: the decoded result and the ledger it was read at. */
export async function simulateCall(
  server: rpc.Server,
  passphrase: string,
  contractId: string,
  method: string,
  ...args: xdr.ScVal[]
): Promise<{ value: unknown; ledger: number }> {
  const source = new Account(Keypair.random().publicKey(), "0");
  const tx = new TransactionBuilder(source, { fee: "100", networkPassphrase: passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const result = await readFresh(server, () => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(result)) throw new SimulationError(result.error);
  if (!result.result) throw new SimulationError(`${method} on ${contractId} returned nothing`);
  return { value: scValToNative(result.result.retval), ledger: result.latestLedger };
}

/** Runs a read-only contract call and returns the decoded result. */
export async function simulateRead(...args: Parameters<typeof simulateCall>): Promise<unknown> {
  return (await simulateCall(...args)).value;
}

export class RpcChainReader implements ChainReader {
  private readonly server: rpc.Server;
  private readonly reserveIndexes = new Map<string, number | null>();

  constructor(
    private readonly config: ReaderConfig,
    server: rpc.Server = new rpc.Server(config.rpcUrl),
  ) {
    this.server = server;
  }

  private read(contractId: string, method: string, ...args: xdr.ScVal[]): Promise<unknown> {
    return simulateRead(this.server, this.config.passphrase, contractId, method, ...args);
  }

  async latestLedger(): Promise<number> {
    return (await withRetry(() => this.server.getLatestLedger())).sequence;
  }

  async balance(token: string, address: string): Promise<bigint> {
    try {
      return (await this.read(token, "balance", addressVal(address))) as bigint;
    } catch (error) {
      // a Stellar asset contract traps instead of returning 0 without an account (#6) or a trustline (#13)
      if (error instanceof SimulationError && /Error\(Contract, #(6|13)\)/.test(error.message)) return 0n;
      throw error;
    }
  }

  /** "wasm:<hash>", "asset" for a Stellar asset contract, or undefined when there is no such contract. */
  private async executable(contractId: string): Promise<string | undefined> {
    const response = await readFresh(this.server, () => this.server.getLedgerEntries(new Contract(contractId).getFootprint()));
    const entry = response.entries[0]?.val;
    if (!entry) return undefined;
    if (entry.type !== "contractData" || entry.contractData.val.type !== "scvContractInstance") {
      throw new Error(`Unexpected ledger entry for ${contractId}`);
    }
    const executable = entry.contractData.val.instance.executable;
    return executable.type === "contractExecutableWasm" ? `wasm:${hex(executable.wasmHash.value)}` : "asset";
  }

  /** null when the pool has no reserve for the asset. */
  private async reserveIndex(pool: string, asset: string): Promise<number | null> {
    const key = `${pool} ${asset}`;
    let index = this.reserveIndexes.get(key);
    if (index === undefined) {
      try {
        index = ((await this.read(pool, "get_reserve", addressVal(asset))) as { config: { index: number } }).config.index;
      } catch (error) {
        if (!(error instanceof SimulationError)) throw error;
        index = null;
      }
      this.reserveIndexes.set(key, index);
    }
    return index;
  }

  async classify(contractId: string, asset: string): Promise<Classification> {
    if ((await this.read(this.config.blendPoolFactory, "is_pool", addressVal(contractId))) === true) {
      const reserveIndex = await this.reserveIndex(contractId, asset);
      return reserveIndex === null ? { kind: "unknown" } : { kind: "blend-pool", reserveIndex };
    }
    const executable = await this.executable(contractId);
    if (!this.config.reviewedVaultWasmHashes.some((hash) => executable === `wasm:${hash}`)) return { kind: "unknown" };
    return (await this.read(contractId, "query_asset")) === asset ? { kind: "vault" } : { kind: "unknown" };
  }

  async blendShares(pool: string, asset: string, user: string): Promise<bigint> {
    const index = await this.reserveIndex(pool, asset);
    if (index === null) return 0n;
    const positions = (await this.read(pool, "get_positions", addressVal(user))) as Record<
      "supply" | "collateral",
      Record<string, bigint>
    >;
    return (positions.supply[index] ?? 0n) + (positions.collateral[index] ?? 0n);
  }

  async blendSupply(pool: string, asset: string): Promise<bigint> {
    return ((await this.read(pool, "get_reserve", addressVal(asset))) as { data: { b_supply: bigint } }).data.b_supply;
  }

  async totalSupply(token: string): Promise<bigint> {
    if ((await this.executable(token)) !== "asset") return (await this.read(token, "total_supply")) as bigint;
    const name = (await this.read(token, "name")) as string;
    const [code, issuer] = name.split(":");
    if (!code || !issuer || !Address.fromString(issuer)) {
      throw new HistoryGapError(`Cannot prove the history of ${token} is complete: its total supply is not readable`);
    }
    return horizonSupply(this.config.horizonUrl, code, issuer);
  }
}

/** "12.5000000" -> 125000000n */
const stroops = (amount: string): bigint => {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole + fraction.padEnd(7, "0"));
};

interface AssetStats {
  balances: Record<string, string>;
  claimable_balances_amount: string;
  liquidity_pools_amount: string;
  contracts_amount?: string;
}

async function horizonSupply(horizonUrl: string, code: string, issuer: string): Promise<bigint> {
  const url = `${horizonUrl}/assets?asset_code=${encodeURIComponent(code)}&asset_issuer=${encodeURIComponent(issuer)}`;
  const body = await withRetry(async () => {
    const response = await fetch(url);
    if (!response.ok) throw Object.assign(new Error(`Horizon answered ${response.status}`), { status: response.status });
    return (await response.json()) as { _embedded: { records: AssetStats[] } };
  });
  const stats = body._embedded.records[0];
  if (!stats) return 0n;
  return [
    ...Object.values(stats.balances),
    stats.claimable_balances_amount,
    stats.liquidity_pools_amount,
    stats.contracts_amount ?? "0",
  ].reduce((sum, amount) => sum + stroops(amount), 0n);
}
