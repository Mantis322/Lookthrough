import { describe, expect, it } from "vitest";
import { StrKey, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { mapContractError } from "../src/client.js";
import { RpcChainReader, RpcEventSource, withRetry, type EventServer } from "../src/rpc.js";
import { HistoryGapError } from "../src/types.js";
import { ASSET, POOL, VAULT, contract } from "./helpers.js";

const cursorAt = (ledger: number): string => `${(BigInt(ledger) << 32n) | 0xffffffffn}-4294967295`;
const rpcEvent = (ledger: number, index = 0) => ({
  id: `${ledger}-${index}`,
  ledger,
  txHash: "t",
  inSuccessfulContractCall: true,
  topic: [xdr.ScVal.scvSymbol("mint")],
  value: xdr.ScVal.scvU32(1),
});

/** A node that scans 10000 ledgers per call. */
function fakeRpc(events: ReturnType<typeof rpcEvent>[], latest: number, oldest: number | (() => number) = 1) {
  const requests: { startLedger?: number; cursor?: string }[] = [];
  const oldestNow = () => (typeof oldest === "number" ? oldest : oldest());
  const server = {
    async getHealth() {
      return { oldestLedger: oldestNow(), latestLedger: latest };
    },
    async getEvents(request: { startLedger?: number; cursor?: string }) {
      requests.push(request);
      const from = request.cursor ? Number(BigInt(request.cursor.split("-")[0]!) >> 32n) + 1 : request.startLedger!;
      const to = Math.min(from + 9999, latest);
      return {
        events: events.filter((e) => e.ledger >= from && e.ledger <= to),
        cursor: cursorAt(Math.max(to, from - 1)),
        latestLedger: latest,
        oldestLedger: oldestNow(),
      };
    },
  };
  return { server: server as unknown as EventServer, requests };
}

describe("RpcEventSource", () => {
  it("keeps paging through empty pages until the latest ledger", async () => {
    const { server, requests } = fakeRpc([rpcEvent(100), rpcEvent(45_000)], 50_000);
    const loaded = await new RpcEventSource(server, { fromLedger: 10 }).load(ASSET);
    expect(loaded.events.map((e) => e.ledger)).toEqual([100, 45_000]);
    expect(loaded).toMatchObject({ fromLedger: 10, toLedger: 50_000 });
    expect(requests).toHaveLength(5);
  });

  it("stops at toLedger", async () => {
    const { server, requests } = fakeRpc([rpcEvent(100), rpcEvent(150)], 50_000);
    const loaded = await new RpcEventSource(server, { fromLedger: 10 }).load(ASSET, 120);
    expect(loaded.events.map((e) => e.ledger)).toEqual([100]);
    expect(requests).toHaveLength(1);
  });

  it("starts just above the oldest retained ledger without a hint", async () => {
    const { server, requests } = fakeRpc([], 5000, 1000);
    await new RpcEventSource(server).load(ASSET);
    expect(requests[0]?.startLedger).toBe(1060);
  });

  it("fails when the start is older than retention", async () => {
    const { server } = fakeRpc([], 50_000, 2000);
    await expect(new RpcEventSource(server, { fromLedger: 10 }).load(ASSET)).rejects.toThrow(HistoryGapError);
  });

  it("fails when pruning overtakes the scan", async () => {
    let calls = 0;
    const { server } = fakeRpc([], 50_000, () => (++calls > 1 ? 30_000 : 1));
    await expect(new RpcEventSource(server, { fromLedger: 10 }).load(ASSET)).rejects.toThrow(HistoryGapError);
  });
});

describe("withRetry", () => {
  const failing = (error: unknown, times: number) => {
    let calls = 0;
    return async () => {
      if (++calls <= times) throw error;
      return calls;
    };
  };

  it("retries 429 and network failures", async () => {
    const limited = Object.assign(new Error("Too Many Requests"), { response: { status: 429 } });
    expect(await withRetry(failing(limited, 2), { delayMs: 0 })).toBe(3);
    expect(await withRetry(failing(new TypeError("fetch failed"), 1), { delayMs: 0 })).toBe(2);
  });

  it("gives up after the attempts and never retries other errors", async () => {
    const limited = Object.assign(new Error("x"), { status: 429 });
    await expect(withRetry(failing(limited, 9), { attempts: 3, delayMs: 0 })).rejects.toBe(limited);
    const bad = new Error("invalid params");
    await expect(withRetry(failing(bad, 1), { delayMs: 0 })).rejects.toBe(bad);
  });
});

describe("RpcChainReader.classify", () => {
  const factory = contract("factory");
  const vaultHash = "ab".repeat(32);
  interface World {
    pools?: string[];
    reserves?: string[];
    hash?: string;
    underlying?: string;
    fail?: boolean;
  }
  function reader(world: World): RpcChainReader {
    const ok = (retval: xdr.ScVal) => ({ result: { retval }, transactionData: {}, _parsed: true });
    const server = {
      async simulateTransaction(tx: { operations: { func: xdr.HostFunction }[] }) {
        if (world.fail) throw new Error("fetch failed");
        const func = tx.operations[0]!.func;
        if (func.type !== "hostFunctionTypeInvokeContract") throw new Error("unexpected");
        const { contractAddress, functionName, args } = func.invokeContract;
        const target = StrKey.encodeContract((contractAddress as Extract<xdr.ScAddress, { type: "scAddressTypeContract" }>).contractId.value);
        const name = functionName.toString();
        if (name === "is_pool") {
          const asked = StrKey.encodeContract(
            ((args[0] as Extract<xdr.ScVal, { type: "scvAddress" }>).address as Extract<xdr.ScAddress, { type: "scAddressTypeContract" }>).contractId.value,
          );
          return ok(xdr.ScVal.scvBool(target === factory && (world.pools ?? []).includes(asked)));
        }
        if (name === "get_reserve") {
          if (!world.reserves?.includes(target)) return { error: "HostError: Error(Contract, #1)" };
          return ok(nativeToScVal({ config: { index: xdr.ScVal.scvU32(3) } }));
        }
        return ok(nativeToScVal(world.underlying, { type: "address" }));
      },
      async getLedgerEntries() {
        if (!world.hash) return { entries: [] };
        const executable = { type: "contractExecutableWasm", wasmHash: { value: Buffer.from(world.hash, "hex") } };
        return {
          entries: [{ val: { type: "contractData", contractData: { val: { type: "scvContractInstance", instance: { executable } } } } }],
        };
      },
    };
    return new RpcChainReader(
      { rpcUrl: "", horizonUrl: "", passphrase: "Test SDF Network ; September 2015", blendPoolFactory: factory, reviewedVaultWasmHashes: [vaultHash] },
      server as unknown as rpc.Server,
    );
  }

  it("recognises factory pools that list the asset", async () => {
    expect(await reader({ pools: [POOL], reserves: [POOL] }).classify(POOL, ASSET)).toEqual({ kind: "blend-pool", reserveIndex: 3 });
    expect(await reader({ pools: [POOL] }).classify(POOL, ASSET)).toEqual({ kind: "unknown" });
  });

  it("recognises only reviewed vault code over the same asset", async () => {
    expect(await reader({ hash: vaultHash, underlying: ASSET }).classify(VAULT, ASSET)).toEqual({ kind: "vault" });
    expect(await reader({ hash: vaultHash, underlying: POOL }).classify(VAULT, ASSET)).toEqual({ kind: "unknown" });
    expect(await reader({ hash: "cd".repeat(32), underlying: ASSET }).classify(VAULT, ASSET)).toEqual({ kind: "unknown" });
    expect(await reader({}).classify(VAULT, ASSET)).toEqual({ kind: "unknown" });
  });

  it("throws on network failures instead of answering unknown", async () => {
    await expect(reader({ fail: true }).classify(VAULT, ASSET)).rejects.toThrow("fetch failed");
  }, 20_000);
});

describe("mapContractError", () => {
  const distributor = contract("distributor");
  const token = contract("token");
  const raised = (by: string, code: number) =>
    `HostError: Error(Contract, #${code})\n\nEvent log (newest first):\n` +
    `   0: [Diagnostic Event] contract:${distributor}, topics:[error, Error(Contract, #${code})], data:"escalating"\n` +
    `   1: [Failed Diagnostic Event (not emitted)] contract:${by}, topics:[error, Error(Contract, #${code})], data:"x"\n`;

  it("names the distributor's own errors", () => {
    expect(mapContractError(raised(distributor, 15), distributor)).toMatchObject({ code: 15, errorName: "AlreadySpent" });
  });

  it("does not confuse a token's code with the distributor's", () => {
    const error = mapContractError(raised(token, 13), distributor);
    expect(error).toMatchObject({ code: 13, errorName: "TokenError" });
    expect(error?.message).toMatch(/trustline/);
  });

  it("ignores other failures", () => {
    expect(mapContractError("HostError: Error(Auth, InvalidAction)", distributor)).toBeUndefined();
  });
});
