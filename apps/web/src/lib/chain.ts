import {
  addressVal,
  decodeScVal,
  DistributorClient,
  RpcChainReader,
  RpcEventSource,
  simulateRead,
  SimulationError,
  testnet,
  withRetry,
  type Signer,
} from "@lookthrough/core";
import { Asset, rpc } from "@stellar/stellar-sdk";
import type { Currency } from "./amount";
import { issuerOf } from "./fundIssuer";

export { testnet };

export const server = new rpc.Server(testnet.rpcUrl);
export const reader = new RpcChainReader(testnet, server);

export const client = (signer?: Signer) => new DistributorClient(testnet, signer, server);

export const latestLedger = () => reader.latestLedger();

const read = (contract: string, method: string, ...args: Parameters<typeof simulateRead>[4][]) =>
  simulateRead(server, testnet.passphrase, contract, method, ...args);

const XLM = Asset.native().contractId(testnet.passphrase);

const currencies = new Map<string, Promise<Currency>>();
export function currency(token: string): Promise<Currency> {
  let found = currencies.get(token);
  if (!found) {
    found = Promise.all([read(token, "decimals"), read(token, "symbol")]).then(([decimals, symbol]) => ({
      decimals: Number(decimals),
      // the native asset contract calls itself "native"
      symbol: token === XLM ? "XLM" : String(symbol),
    }));
    found.catch(() => currencies.delete(token));
    currencies.set(token, found);
  }
  return found;
}

const funders = new Map<string, Promise<string | undefined>>();
/** The account that issued the fund token; undefined when the token does not provably say. Rejects if it could not be asked. */
export function fundIssuer(asset: string): Promise<string | undefined> {
  let found = funders.get(asset);
  if (!found) {
    found = read(asset, "name").then(
      (name) => issuerOf(asset, name),
      (error: unknown) => {
        // the contract answered, it just has no name to give
        if (error instanceof SimulationError) return undefined;
        throw error;
      },
    );
    found.catch(() => funders.delete(asset));
    funders.set(asset, found);
  }
  return found;
}

export type Receiving = "ready" | "no account" | "no trustline";

/** Whether `address` can be paid this token. Stellar asset contracts trap when it cannot hold a balance. */
export async function receiving(token: string, address: string): Promise<Receiving> {
  try {
    await read(token, "balance", addressVal(address));
    return "ready";
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("Error(Contract, #6)")) return "no account";
    if (message.includes("Error(Contract, #13)")) return "no trustline";
    throw error;
  }
}

export interface Activity {
  name: string;
  txHash: string;
  ledger: number;
  data: Record<string, unknown>;
}

/** The contract's events for one payout, as far back as RPC remembers. */
export async function activity(id: bigint): Promise<Activity[]> {
  const health = await withRetry(() => server.getHealth());
  const deployed = health.oldestLedger + 60;
  const { events } = await new RpcEventSource(server, { fromLedger: Math.min(deployed, health.latestLedger) }).load(testnet.distributor);
  return events
    .filter((e) => e.topics.length > 1 && decodeScVal(e.topics[1]!) === id)
    .map((e) => ({
      name: String(decodeScVal(e.topics[0]!)),
      txHash: e.txHash,
      ledger: e.ledger,
      data: decodeScVal(e.value) as Record<string, unknown>,
    }));
}
