import {
  Address,
  Asset,
  AuthClawbackEnabledFlag,
  AuthRequiredFlag,
  AuthRevocableFlag,
  Contract,
  Keypair,
  MuxedAccount,
  Account,
  Operation,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { generateAttestorKey, signAttestation } from "./attest.js";
import {
  DistributorClient,
  compareSnapshot,
  keypairSigner,
  recompute,
  reportAttestationMessage,
  sendTransaction,
  type TxResult,
} from "./client.js";
import type { NetworkConfig } from "./config.js";
import type { Evidence } from "./evidence.js";
import type { Snapshot } from "./resolve.js";
import { RpcChainReader, noteLedger, withRetry } from "./rpc.js";
import { addressVal, i128Val } from "./xdr.js";

export type ScenarioStep =
  | "accounts"
  | "assets"
  | "protocols"
  | "positions"
  | "announce"
  | "resolve"
  | "publish"
  | "attest"
  | "collect"
  | "verify";

export interface ScenarioEvent {
  step: ScenarioStep;
  title: string;
  detail: string;
  status: "running" | "done" | "error";
  txHash?: string;
  data?: Record<string, string>;
}

export interface Collected {
  name: "Alice" | "Bob" | "Carol";
  address: string;
  /** where the payment was sent: Carol's is a muxed M... address */
  to: string;
  /** read from chain, in the demo dollar's smallest unit (7 decimals) */
  amount: bigint;
  method: "claim" | "push" | "muxed claim";
  txHash: string;
}

export interface ScenarioResult {
  distributionId: bigint;
  asset: string;
  payout: string;
  pool: string;
  vault: string;
  issuer: string;
  recordLedger: number;
  snapshot: Snapshot;
  /** canonical report JSON */
  report: string;
  reportHash: Uint8Array;
  evidence: Evidence;
  attestorPublicKey: Uint8Array;
  collected: Collected[];
  /** the throwaway testnet keys, so a sandbox user can act as any party; never print or store them */
  accounts: Record<"issuer" | "bank" | "alice" | "bob" | "carol", { address: string; secret: string }>;
  /** transaction hashes of the distribution's main steps; payments are in `collected` */
  transactions: { announce: string; publish: string; attest: string };
  durationMs: number;
}

export interface ScenarioOptions {
  network: NetworkConfig;
  onEvent?: (event: ScenarioEvent) => void;
  signal?: AbortSignal;
}

const DOLLAR = 10_000_000n;
const TOTAL = 1000n * DOLLAR;
const EXPECTED = { Alice: 500n * DOLLAR, Bob: 300n * DOLLAR, Carol: 200n * DOLLAR };
const REVIEW_SECS = 5n;
/** ledgers between announcing and the record date: positions are opened in the same ledgers as the announcement */
const RECORD_MARGIN = 4;

const str = (value: string): xdr.ScVal => xdr.ScVal.scvString(value);
const u32 = (value: number): xdr.ScVal => xdr.ScVal.scvU32(value);
const struct = (fields: Record<string, xdr.ScVal>): xdr.ScVal =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((key) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: fields[key]! })),
  );
const randomSalt = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));

/** Reserve settings for the demo fund: usable as collateral, never borrowable. */
const reserveConfig = struct({
  c_factor: u32(9_000_000),
  decimals: u32(7),
  enabled: xdr.ScVal.scvBool(true),
  index: u32(0),
  l_factor: u32(0),
  max_util: u32(9_500_000),
  r_base: u32(100_000),
  r_one: u32(500_000),
  r_three: u32(15_000_000),
  r_two: u32(5_000_000),
  reactivity: u32(0),
  supply_cap: i128Val(1_000_000_000_000_000n),
  util: u32(5_000_000),
});

const TITLES: Record<ScenarioStep, string> = {
  accounts: "Create throwaway accounts",
  assets: "Issue a regulated demo fund and a demo dollar",
  protocols: "Deploy a Blend lending pool and a vault",
  positions: "Investors take their positions",
  announce: "Announce a 1,000 dollar dividend",
  resolve: "Look through the pool and the vault",
  publish: "Publish the snapshot",
  attest: "Independent attestor signs with ML-DSA-65",
  collect: "Owners collect",
  verify: "Read the balances from chain",
};

/**
 * The whole product on testnet with throwaway Friendbot accounts. Runs in Node and in the browser.
 * Transactions that do not depend on each other use different source accounts so they can share a ledger.
 */
export async function runScenario({ network, onEvent, signal }: ScenarioOptions): Promise<ScenarioResult> {
  const started = Date.now();
  const server = new rpc.Server(network.rpcUrl);
  const reader = new RpcChainReader(network, server);
  let current: ScenarioStep = "accounts";

  const emit = (event: Omit<ScenarioEvent, "title">): void => onEvent?.({ title: TITLES[event.step], ...event });
  const step = (name: ScenarioStep, detail: string): void => {
    signal?.throwIfAborted();
    current = name;
    emit({ step: name, detail, status: "running" });
  };
  const done = (detail: string, extra: { txHash?: string; data?: Record<string, string> } = {}): void =>
    emit({ step: current, detail, status: "done", ...extra });

  const keys = {
    issuer: Keypair.random(),
    bank: Keypair.random(),
    admin: Keypair.random(),
    operator: Keypair.random(),
    alice: Keypair.random(),
    bob: Keypair.random(),
    carol: Keypair.random(),
  };
  const { issuer, bank, admin, operator, alice, bob, carol } = keys;
  const send = (source: Keypair, operations: xdr.Operation[], cosigners: Keypair[] = []) => {
    signal?.throwIfAborted();
    return sendTransaction(server, network.passphrase, [source, ...cosigners].map(keypairSigner), operations);
  };
  const invoke = (source: Keypair, contract: string, method: string, ...args: xdr.ScVal[]) =>
    send(source, [new Contract(contract).call(method, ...args)]);
  const clientFor = (key: Keypair) => new DistributorClient(network, keypairSigner(key), server);
  const created = (tx: TxResult<xdr.ScVal | undefined>): string => scValToNative(tx.result!) as string;
  const latest = async (): Promise<number> => {
    const { sequence } = await withRetry(() => server.getLatestLedger());
    // waiting for a ledger means later reads have to include it
    noteLedger(server, sequence);
    return sequence;
  };
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  try {
    step("accounts", "Funding seven testnet accounts with Friendbot");
    const startLedger = await latest();
    await Promise.all(
      Object.values(keys).map((key) =>
        withRetry(async () => {
          const response = await fetch(`${network.friendbotUrl}?addr=${key.publicKey()}`, signal ? { signal } : {});
          if (!response.ok) {
            throw Object.assign(new Error(`Friendbot answered ${response.status}`), { status: response.status });
          }
          const funded = (await response.json()) as { ledger?: unknown };
          if (typeof funded.ledger === "number") noteLedger(server, funded.ledger);
        }),
      ),
    );
    done("Issuer, bank, pool admin, sponsor, Alice, Bob and Carol are funded", {
      data: { alice: alice.publicKey(), bob: bob.publicKey(), carol: carol.publicKey(), issuer: issuer.publicKey() },
    });

    step("assets", "The fund requires authorization and allows clawback; Alice gets 500 shares, Bob 300, Carol 200");
    const fund = new Asset("DFUND", issuer.publicKey());
    const dollar = new Asset("DUSD", bank.publicKey());
    const asset = fund.contractId(network.passphrase);
    const payout = dollar.contractId(network.passphrase);
    const holdings: [Keypair, string][] = [
      [alice, "500"],
      [bob, "300"],
      [carol, "200"],
    ];
    const [classic] = await Promise.all([
      send(
        issuer,
        [
          Operation.setOptions({
            setFlags: (AuthRequiredFlag | AuthRevocableFlag | AuthClawbackEnabledFlag) as 1,
          }),
          ...holdings.flatMap(([holder, amount]) => [
            Operation.changeTrust({ asset: fund, source: holder.publicKey() }),
            Operation.setTrustLineFlags({ trustor: holder.publicKey(), asset: fund, flags: { authorized: true } }),
            Operation.payment({ destination: holder.publicKey(), asset: fund, amount }),
          ]),
          // Alice deliberately has no dollar trustline: she opens it while collecting
          ...[issuer, bob, carol].map((key) => Operation.changeTrust({ asset: dollar, source: key.publicKey() })),
          Operation.payment({ source: bank.publicKey(), destination: issuer.publicKey(), asset: dollar, amount: "1000" }),
        ],
        [bank, alice, bob, carol],
      ),
      send(operator, [Operation.createStellarAssetContract({ asset: fund })]),
      send(bank, [Operation.createStellarAssetContract({ asset: dollar })]),
    ]);
    done("Demo fund (DFUND) and demo dollar (DUSD) are live", { txHash: classic.txHash, data: { asset, payout } });

    step("protocols", "Creating a pool through Blend's own factory and a SEP-56 vault that supplies it");
    const pool = created(
      await invoke(
        admin,
        network.blendPoolFactory,
        "deploy",
        addressVal(admin.publicKey()),
        str("Lookthrough demo"),
        xdr.ScVal.scvBytes(randomSalt()),
        addressVal(network.oracle),
        u32(1_000_000),
        u32(4),
        i128Val(0n),
      ),
    );
    const authorize = (contract: string) =>
      invoke(issuer, asset, "set_authorized", addressVal(contract), xdr.ScVal.scvBool(true));
    const [, vaultTx] = await Promise.all([
      invoke(admin, pool, "queue_set_reserve", addressVal(asset), reserveConfig),
      send(operator, [
        Operation.createCustomContract({
          address: new Address(operator.publicKey()),
          wasmHash: hexBytes(network.vaultWasmHash),
          salt: randomSalt(),
          constructorArgs: [addressVal(asset), addressVal(pool), str("Demo fund vault"), str("vDFUND")],
        }),
      ]),
      authorize(pool),
    ]);
    const vault = created(vaultTx);
    await Promise.all([invoke(admin, pool, "set_reserve", addressVal(asset)), authorize(vault)]);
    const status = await invoke(admin, pool, "set_status", u32(2));
    done("The issuer authorized the pool and the vault to hold the fund", {
      txHash: status.txHash,
      data: { pool, vault },
    });

    step("positions", "Bob supplies 300 to Blend as collateral; Carol deposits 200 in the vault, which supplies Blend");
    const issuerClient = clientFor(issuer);
    const attestorKey = generateAttestorKey();
    const recordLedger = (await latest()) + RECORD_MARGIN;
    const request = struct({ address: addressVal(asset), amount: i128Val(300n * DOLLAR), request_type: u32(2) });
    const bobAddress = addressVal(bob.publicKey());
    const carolAddress = addressVal(carol.publicKey());
    const announcing = issuerClient.announce({
      asset,
      payout,
      total: TOTAL,
      recordLedger,
      reviewSecs: REVIEW_SECS,
      claimDeadline: BigInt(Math.floor(Date.now() / 1000) + 30 * 24 * 3600),
      attestor: attestorKey.publicKey,
    });
    const [supplied, , announced] = await Promise.all([
      invoke(bob, pool, "submit", bobAddress, bobAddress, bobAddress, xdr.ScVal.scvVec([request])),
      invoke(carol, vault, "deposit", i128Val(200n * DOLLAR), carolAddress, carolAddress, carolAddress),
      announcing,
    ]);
    done("The pool now appears as the holder of 500 shares that belong to Bob and Carol", { txHash: supplied.txHash });

    step("announce", `Funding the payout; holders are counted at ledger ${recordLedger}`);
    const id = announced.result;
    while ((await latest()) <= recordLedger) {
      signal?.throwIfAborted();
      await pause(1000);
    }
    done("1,000 DUSD are locked in the distributor. A naive payout would send 500 of them to the pool.", {
      txHash: announced.txHash,
      data: { distributionId: String(id), recordLedger: String(recordLedger), fee: String(announced.fee) },
    });

    step("resolve", "Replaying ledger events and checking the result against live balances");
    const distribution = await issuerClient.get(id);
    const result = await recompute({ config: network, distribution, fromLedger: startLedger });
    done(`${result.leaves.length} real owners found behind the pool and the vault`, {
      data: { leafCount: String(result.leaves.length) },
    });

    step("publish", "Writing the Merkle root and report hash on chain");
    const published = await issuerClient.publish(id, {
      root: result.tree.root,
      leafCount: result.leaves.length,
      allocated: result.allocated,
      reportHash: result.reportHash,
    });
    done("Snapshot published; claims stay closed until it is attested and reviewed", { txHash: published.txHash });

    step("attest", "Recomputing independently, then signing with a post-quantum key");
    const attestor = clientFor(operator);
    const onChain = (await attestor.get(id)).snapshot;
    const check = await recompute({ config: network, distribution, fromLedger: startLedger });
    if (!onChain) throw new Error("The published snapshot is not readable yet. Wait a moment and run the scenario again.");
    const wrong = compareSnapshot(onChain, check).filter((row) => !row.matches);
    if (wrong.length > 0) {
      const fields = wrong.map((row) => `${row.field} (computed ${row.computed}, on chain ${row.onChain})`).join(", ");
      throw new Error(`The attestor's recomputation does not match the published snapshot in: ${fields}`);
    }
    const attested = await attestor.attest(
      id,
      signAttestation(reportAttestationMessage(network, id, check), attestorKey.secretKey),
    );
    while ((await attestor.status(id)) !== "Open") {
      signal?.throwIfAborted();
      await pause(1000);
    }
    done("The contract verified the ML-DSA-65 signature and claims are open", {
      txHash: attested.txHash,
      data: { fee: String(attested.fee) },
    });

    step("collect", "Alice claims and opens her trustline, a sponsor pushes to Bob, Carol claims to a muxed address");
    const carolMuxed = new MuxedAccount(new Account(carol.publicKey(), "0"), "2026").accountId();
    const payment = (name: Collected["name"], key: Keypair) => {
      const index = result.leaves.findIndex((leaf) => leaf.holder === key.publicKey());
      if (index < 0) throw new Error(`${name} is missing from the snapshot`);
      return { leaf: result.leaves[index]!, proof: result.tree.proofs[index]! };
    };
    const a = payment("Alice", alice);
    const b = payment("Bob", bob);
    const c = payment("Carol", carol);
    const [aliceTx, bobTx, carolTx] = await Promise.all([
      clientFor(alice).claim(id, a.leaf, a.proof, { openTrustline: true }),
      attestor.push(id, b.leaf, b.proof),
      clientFor(carol).claim(id, c.leaf, c.proof, { to: carolMuxed }),
    ]);
    done("All three payments are confirmed", { txHash: aliceTx.txHash, data: { fee: String(aliceTx.fee), carolMuxed } });

    step("verify", "Reading each owner's demo dollar balance");
    const collect = async (
      name: Collected["name"],
      key: Keypair,
      to: string,
      method: Collected["method"],
      tx: TxResult,
    ): Promise<Collected> => {
      const amount = await reader.balance(payout, key.publicKey());
      if (amount !== EXPECTED[name]) throw new Error(`${name} received ${amount}, expected ${EXPECTED[name]}`);
      return { name, address: key.publicKey(), to, amount, method, txHash: tx.txHash };
    };
    const collected = await Promise.all([
      collect("Alice", alice, alice.publicKey(), "claim", aliceTx),
      collect("Bob", bob, bob.publicKey(), "push", bobTx),
      collect("Carol", carol, carolMuxed, "muxed claim", carolTx),
    ]);
    done("Alice received 500, Bob 300 and Carol 200 demo dollars");

    return {
      distributionId: id,
      asset,
      payout,
      pool,
      vault,
      issuer: issuer.publicKey(),
      recordLedger,
      snapshot: result.snapshot,
      report: result.report,
      reportHash: result.reportHash,
      evidence: result.evidence,
      attestorPublicKey: attestorKey.publicKey,
      collected,
      accounts: {
        issuer: account(issuer),
        bank: account(bank),
        alice: account(alice),
        bob: account(bob),
        carol: account(carol),
      },
      transactions: { announce: announced.txHash, publish: published.txHash, attest: attested.txHash },
      durationMs: Date.now() - started,
    };
  } catch (error) {
    emit({ step: current, status: "error", detail: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

const account = (key: Keypair) => ({ address: key.publicKey(), secret: key.secret() });

const hexBytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g)!, (byte) => parseInt(byte, 16));
