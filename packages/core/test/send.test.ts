import { describe, expect, it, vi } from "vitest";
import { Contract, Keypair, SorobanDataBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { keypairSigner, sendTransaction } from "../src/client.js";
import { StaleReadError, noteLedger, readFresh, withRetry } from "../src/rpc.js";
import { contract } from "./helpers.js";

const passphrase = "Test SDF Network ; September 2015";
type Outcome = "success" | "outdated footprint" | "contract error" | "never confirmed";

const errorEvent = (error: xdr.ScError) => ({ event: { body: { v0: { topics: [xdr.ScVal.scvError(error)] } } } });
const failure = (error: xdr.ScError) => ({
  status: "FAILED",
  ledger: 20,
  resultXdr: {
    result: {
      type: "txFailed",
      results: [{ type: "opInner", tr: { type: "invokeHostFunction", invokeHostFunctionResult: { type: "invokeHostFunctionTrapped" } } }],
    },
  },
  diagnosticEventsXdr: [errorEvent(error)],
});
const outcomes: Record<Outcome, unknown> = {
  success: { status: "SUCCESS", ledger: 21, returnValue: xdr.ScVal.scvVoid(), resultXdr: { feeCharged: 7 } },
  "outdated footprint": failure(xdr.ScError.sceStorage(xdr.ScErrorCode.scecExceededLimit)),
  "contract error": failure(xdr.ScError.sceContract(15)),
  "never confirmed": { status: "NOT_FOUND" },
};

/** Answers the n-th submitted transaction with the n-th outcome. */
function fake(script: Outcome[]) {
  const sent: string[] = [];
  const server = {
    async getLedgerEntries() {
      return { latestLedger: 100, entries: [{ val: { type: "account", value: { seqNum: 1n } } }] };
    },
    async simulateTransaction() {
      return { _parsed: true, latestLedger: 100, minResourceFee: "100", transactionData: new SorobanDataBuilder(), result: { auth: [], retval: xdr.ScVal.scvVoid() } };
    },
    async sendTransaction() {
      sent.push(String(sent.length));
      return { status: "PENDING", hash: sent.at(-1)! };
    },
    async getTransaction(hash: string) {
      return outcomes[script[Number(hash)]!];
    },
  };
  const operation = new Contract(contract("distributor")).call("claim");
  const run = () => sendTransaction(server as unknown as rpc.Server, passphrase, [keypairSigner(Keypair.random())], [operation]);
  return { run, sent };
}

describe("read your writes", () => {
  const answers = (...ledgers: number[]) => {
    let i = 0;
    return async () => ({ latestLedger: ledgers[Math.min(i++, ledgers.length - 1)]! });
  };

  it("repeats a read until the node has the confirmed ledger", async () => {
    const server = {};
    noteLedger(server, 50);
    noteLedger(server, 40);
    expect(await readFresh(server, answers(49, 49, 50), { delayMs: 0 })).toEqual({ latestLedger: 50 });
  });

  it("gives up with a clear error instead of returning old state", async () => {
    const server = {};
    noteLedger(server, 50);
    await expect(readFresh(server, answers(49), { timeoutMs: 20, delayMs: 5 })).rejects.toThrow(StaleReadError);
  });

  it("shares the floor between server objects of one RPC URL", async () => {
    noteLedger({ serverURL: "https://rpc.example" }, 50);
    await expect(readFresh({ serverURL: "https://rpc.example" }, answers(1), { timeoutMs: 0 })).rejects.toThrow(StaleReadError);
  });

  it("retries a full preflight queue", async () => {
    let calls = 0;
    const busy = { code: -32004, message: "preflight queue full; retry later" };
    const run = async () => {
      if (++calls === 1) throw busy;
      return calls;
    };
    expect(await withRetry(run, { delayMs: 0 })).toBe(2);
  });
});

describe("sendTransaction", () => {
  it("sends again after an outdated footprint", async () => {
    const { run, sent } = fake(["outdated footprint", "success"]);
    expect(await run()).toMatchObject({ txHash: "1", fee: 7n });
    expect(sent).toHaveLength(2);
  }, 10_000);

  it("never resends after a contract error", async () => {
    const { run, sent } = fake(["contract error", "success"]);
    await expect(run()).rejects.toThrow("failed (txFailed)");
    expect(sent).toHaveLength(1);
  });

  it("never resends a transaction whose outcome is unknown", async () => {
    vi.useFakeTimers();
    const { run, sent } = fake(["never confirmed", "success"]);
    const outcome = expect(run()).rejects.toThrow("not confirmed in time");
    await vi.advanceTimersByTimeAsync(100_000);
    await outcome;
    expect(sent).toHaveLength(1);
    vi.useRealTimers();
  });
});
