import { Account, Contract, Keypair, TransactionBuilder, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { bytesToHex } from "@noble/hashes/utils.js";
import { attestationMessage, verifyAttestation } from "./attest.js";
import { FollowUpError } from "./followup.js";
import { buildReport, type Report } from "./report.js";
import { resolveSnapshot, type Resolution } from "./resolve.js";
import {
  RpcChainReader,
  RpcEventSource,
  SimulationError,
  noteLedger,
  readFresh,
  simulateCall,
  withRetry,
  type ReaderConfig,
} from "./rpc.js";
import { EvidenceReader, EvidenceSource, type Evidence } from "./evidence.js";
import { HistoryGapError, type Leaf } from "./types.js";
import { addressVal, i128Val, u64Val } from "./xdr.js";

/** Compatible with Stellar Wallets Kit's `signTransaction`. */
export interface Signer {
  address: string;
  signTransaction(xdr: string, options: { networkPassphrase: string }): Promise<string | { signedTxXdr: string }>;
}

export function keypairSigner(keypair: Keypair): Signer {
  return {
    address: keypair.publicKey(),
    async signTransaction(envelope, { networkPassphrase }) {
      const tx = TransactionBuilder.fromXDR(envelope, networkPassphrase);
      tx.sign(keypair);
      return tx.toXDR();
    },
  };
}

export type DistributionStatus =
  | "AwaitingRecord"
  | "AwaitingSnapshot"
  | "AwaitingAttestation"
  | "InReview"
  | "Open"
  | "Expired"
  | "Cancelled"
  | "Reclaimed";

export interface DistributionSnapshot {
  root: Uint8Array;
  leafCount: number;
  allocated: bigint;
  reportHash: Uint8Array;
  /** unix seconds */
  opensAt: bigint;
}

export interface Distribution {
  id: bigint;
  issuer: string;
  asset: string;
  payout: string;
  total: bigint;
  recordLedger: number;
  reviewSecs: bigint;
  /** unix seconds */
  claimDeadline: bigint;
  /** ML-DSA-65 public key */
  attestor: Uint8Array | null;
  parent: { id: bigint; index: number } | null;
  snapshot: DistributionSnapshot | null;
  attested: boolean;
  paid: bigint;
  cancelled: boolean;
  reclaimed: boolean;
}

export interface AnnounceParams {
  asset: string;
  payout: string;
  total: bigint;
  /** must still be >= the current ledger when the transaction executes, so leave a margin of a few ledgers */
  recordLedger: number;
  reviewSecs: bigint;
  claimDeadline: bigint;
  attestor?: Uint8Array | null;
}

export interface PublishParams {
  root: Uint8Array;
  leafCount: number;
  allocated: bigint;
  reportHash: Uint8Array;
}

export interface TxResult<T = void> {
  txHash: string;
  result: T;
  /** fee actually charged, in stroops of XLM */
  fee: bigint;
}

const ERRORS: Record<number, [name: string, message: string]> = {
  1: ["NotFound", "There is no distribution with this id. Check the id and the contract."],
  2: ["InvalidTotal", "The total to distribute must be greater than zero."],
  3: ["InvalidRecordLedger", "The record ledger has already passed. Choose a ledger a little further in the future."],
  4: ["InvalidDeadline", "The review period does not end before the claim deadline. Use a later deadline or a shorter review."],
  5: ["TransferMismatch", "The payout token did not transfer the exact amount, so it cannot be distributed."],
  6: ["WrongStatus", "The distribution is not in the right state for this action. Refresh and check its status."],
  7: ["HasParent", "A follow-up distribution for held funds cannot be cancelled."],
  8: ["InvalidAllocation", "The allocated amount must be above zero and no more than the total."],
  9: ["InvalidLeafCount", "The snapshot must contain at least one holder."],
  10: ["NoAttestor", "This distribution has no attestor, so it cannot be attested."],
  11: ["NoSnapshot", "No snapshot has been published yet. The issuer has to publish one first."],
  12: ["InvalidLeaf", "This entry is not a valid part of the snapshot. Recompute the report."],
  13: ["ProofTooLong", "The Merkle proof is too long to be valid. Recompute the report."],
  14: ["InvalidProof", "The proof does not match the published root. Recompute the report from the same distribution."],
  15: ["AlreadySpent", "This entry has already been collected."],
  16: ["OverAllocated", "Paying this would exceed the allocated amount. The published snapshot is inconsistent."],
  17: ["LeafHeld", "This amount is held and cannot be pushed. Its holder must claim it, or the issuer must resolve it."],
  18: ["LeafNotHeld", "Only held amounts can be resolved by the issuer."],
  19: ["InvalidRecipient", "This recipient is not allowed. When opening a trustline, collect into your own address."],
};

/** Errors raised by Stellar asset contracts, seen when a payment fails inside a call. */
const TOKEN_ERRORS: Record<number, string> = {
  6: "The receiving account does not exist. Fund it first.",
  10: "The balance is too low for this transfer. Add funds and retry.",
  11: "The account is not authorized to hold this asset. Ask its issuer to authorize it.",
  13: "The account has no trustline for this asset. Add the trustline, or collect with the trustline option.",
};

export class ContractError extends Error {
  override name = "ContractError";
  constructor(
    message: string,
    readonly code: number,
    /** the distributor's error name, or "TokenError" when a token refused */
    readonly errorName: string,
  ) {
    super(message);
  }
}

/** Turns a host error string into a ContractError, telling the distributor's codes apart from a token's. */
export function mapContractError(text: string, distributor: string): ContractError | undefined {
  const code = /Error\(Contract, #(\d+)\)/.exec(text)?.[1];
  if (code === undefined) return undefined;
  // the event log is newest first, so the last error event names the contract that raised it
  const origin = [...text.matchAll(/contract:(C[A-Z2-7]{55}), topics:\[error, Error\(Contract, #\d+\)\]/g)].at(-1)?.[1];
  const n = Number(code);
  if (origin !== undefined && origin !== distributor) {
    return new ContractError(TOKEN_ERRORS[n] ?? `The token refused the transfer (error ${n}).`, n, "TokenError");
  }
  const known = ERRORS[n];
  return new ContractError(known?.[1] ?? `The contract rejected the call (error ${n}).`, n, known?.[0] ?? "Unknown");
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The source account with its current sequence number, never from a node behind our own writes. */
async function loadAccount(server: rpc.Server, address: string): Promise<Account> {
  const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrPublicKey() }));
  // a just-funded account may be missing on a lagging node too
  for (let attempt = 0; ; attempt++) {
    const response = await readFresh(server, () => server.getLedgerEntries(key));
    const entry = response.entries[0]?.val;
    if (entry?.type === "account") return new Account(address, entry.value.seqNum.toString());
    if (attempt === 10) throw new Error(`Account not found: ${address}. Fund it first.`);
    await pause(500);
  }
}

/**
 * True when a failed transaction only failed because the ledger moved between simulating and applying it, for
 * example another caller took the id its footprint was built for. A contract's own error is never one of these.
 */
export function failedOnStaleSimulation(failed: rpc.Api.GetFailedTransactionResponse): boolean {
  const result = failed.resultXdr.result;
  if (result.type !== "txFailed") return false;
  const operation = result.results[0];
  if (operation?.type !== "opInner" || operation.tr.type !== "invokeHostFunction") return false;
  const code = operation.tr.invokeHostFunctionResult.type;
  if (code === "invokeHostFunctionResourceLimitExceeded") return true;
  // a trap is also how contract errors end, so the diagnostics have to say which it was
  if (code !== "invokeHostFunctionTrapped") return false;
  const errors = (failed.diagnosticEventsXdr ?? [])
    .flatMap((diagnostic) => diagnostic.event.body.v0.topics)
    .flatMap((topic) => (topic.type === "scvError" ? [topic.error] : []));
  return (
    errors.some((e) => e.type === "sceStorage" && e.code.name === "scecExceededLimit") &&
    !errors.some((e) => e.type === "sceContract")
  );
}

export interface SendOptions {
  /** footprint of operations that are not contract calls, such as TTL extensions */
  sorobanData?: xdr.SorobanTransactionData;
  /** more entries the call may write, derived from its simulated result */
  alsoWrites?: (simulated: xdr.ScVal) => xdr.LedgerKey[];
}

const ATTEMPTS = 5;
// The simulation counted nothing for the extra entries: loading them costs instructions, and any that exists by
// the time the call applies counts as written bytes (an attestor key is 2 KB). Generous upper bounds, in fee too.
const INSTRUCTIONS_PER_EXTRA_ENTRY = 100_000;
const WRITE_BYTES_PER_EXTRA_ENTRY = 1_500;
const FEE_PER_EXTRA_ENTRY = 50_000n;

/**
 * Simulates, signs, sends and waits for one transaction. `operations` share the source `signers[0]`;
 * further signers only sign. Used for contract calls and classic operations alike.
 *
 * It is only ever sent again when the previous one certainly did not and cannot apply: refused for its sequence
 * number and unknown to the network, or final and failed because its simulation was outdated.
 */
export async function sendTransaction(
  server: rpc.Server,
  passphrase: string,
  signers: Signer[],
  operations: xdr.Operation[],
  { sorobanData, alsoWrites }: SendOptions = {},
): Promise<TxResult<xdr.ScVal | undefined>> {
  const source = signers[0];
  if (!source) throw new Error("A signer is required to submit a transaction");

  const submit = async () => {
    const account = await loadAccount(server, source.address);
    const builder = new TransactionBuilder(account, { fee: "100000", networkPassphrase: passphrase });
    for (const operation of operations) builder.addOperation(operation);
    if (sorobanData) builder.setSorobanData(sorobanData);
    let tx = builder.setTimeout(120).build();

    if (sorobanData || operations[0]?.body.type === "invokeHostFunction") {
      const simulation = await readFresh(server, () => server.simulateTransaction(tx));
      if (rpc.Api.isSimulationError(simulation)) throw new SimulationError(simulation.error);
      const extra = alsoWrites && simulation.result ? alsoWrites(simulation.result.retval) : [];
      if (extra.length > 0) {
        const data = simulation.transactionData;
        data.appendFootprint([], extra);
        const { resources, resourceFee } = data.build();
        const instructions = resources.instructions + INSTRUCTIONS_PER_EXTRA_ENTRY * extra.length;
        const writeBytes = resources.writeBytes + WRITE_BYTES_PER_EXTRA_ENTRY * extra.length;
        data.setResources(instructions, resources.diskReadBytes, writeBytes);
        data.setResourceFee(resourceFee + FEE_PER_EXTRA_ENTRY * BigInt(extra.length));
      }
      tx = rpc.assembleTransaction(tx, simulation).build();
    }

    let envelope = tx.toXDR();
    for (const signer of signers) {
      const signed = await signer.signTransaction(envelope, { networkPassphrase: passphrase });
      envelope = typeof signed === "string" ? signed : signed.signedTxXdr;
    }
    const signedTx = TransactionBuilder.fromXDR(envelope, passphrase);

    let sent = await withRetry(() => server.sendTransaction(signedTx));
    for (let i = 0; sent.status === "TRY_AGAIN_LATER" && i < 5; i++) {
      await pause(2000);
      sent = await withRetry(() => server.sendTransaction(signedTx));
    }
    return sent;
  };

  /** Sends until the network has the transaction, and returns its hash. */
  const send = async (): Promise<string> => {
    for (let attempt = 1; ; attempt++) {
      const sent = await submit();
      if (sent.status === "PENDING" || sent.status === "DUPLICATE") return sent.hash;
      const reason = sent.errorResult?.result.type ?? sent.status;
      if (reason === "txBadSeq") {
        await pause(3000);
        // a resent envelope is also refused this way when its first copy was already applied
        if ((await withRetry(() => server.getTransaction(sent.hash))).status !== "NOT_FOUND") return sent.hash;
        if (attempt < ATTEMPTS) continue;
      }
      throw new Error(`The network refused the transaction (${reason}). Check the account's balance and retry.`);
    }
  };

  const confirm = async (hash: string) => {
    for (let i = 0; i < 90; i++) {
      const done = await withRetry(() => server.getTransaction(hash));
      if (done.status !== "NOT_FOUND") return done;
      await pause(1000);
    }
    throw new Error(`Transaction ${hash} was not confirmed in time. Look it up before retrying.`);
  };

  for (let attempt = 1; ; attempt++) {
    const hash = await send();
    const done = await confirm(hash);
    // failed transactions use up the sequence number too
    noteLedger(server, done.ledger);
    if (done.status === "SUCCESS") {
      return { txHash: hash, result: done.returnValue, fee: BigInt(done.resultXdr.feeCharged.toString()) };
    }
    if (attempt === ATTEMPTS || !failedOnStaleSimulation(done)) {
      throw new Error(`Transaction ${hash} failed (${done.resultXdr.result.type}).`);
    }
    // jitter, so that callers who collided do not collide again
    await pause(500 + Math.random() * 2000 * attempt);
  }
}

const bytesVal = (bytes: Uint8Array): xdr.ScVal => xdr.ScVal.scvBytes(bytes);
const u32Val = (n: number): xdr.ScVal => xdr.ScVal.scvU32(n);

/** A contract struct is a map with symbol keys in sorted order. */
const leafVal = (leaf: Leaf): xdr.ScVal =>
  xdr.ScVal.scvMap(
    (
      [
        ["amount", i128Val(leaf.amount)],
        ["held", xdr.ScVal.scvBool(leaf.held)],
        ["holder", addressVal(leaf.holder)],
        ["index", u32Val(leaf.index)],
      ] as const
    ).map(([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })),
  );
const proofVal = (proof: Uint8Array[]): xdr.ScVal => xdr.ScVal.scvVec(proof.map(bytesVal));

interface RawSnapshot {
  root: Uint8Array;
  leaf_count: number;
  allocated: bigint;
  report_hash: Uint8Array;
  opens_at: bigint;
}

const bytes = (value: Uint8Array): Uint8Array => new Uint8Array(value);

function decodeDistribution(id: bigint, value: unknown): Distribution {
  const d = value as Record<string, unknown>;
  const snapshot = d.snapshot as RawSnapshot | null | undefined;
  const parent = d.parent as [bigint, number] | null | undefined;
  const attestor = d.attestor as Uint8Array | null | undefined;
  return {
    id,
    issuer: d.issuer as string,
    asset: d.asset as string,
    payout: d.payout as string,
    total: d.total as bigint,
    recordLedger: d.record_ledger as number,
    reviewSecs: d.review_secs as bigint,
    claimDeadline: d.claim_deadline as bigint,
    attestor: attestor ? bytes(attestor) : null,
    parent: parent ? { id: parent[0], index: parent[1] } : null,
    snapshot: snapshot
      ? {
          root: bytes(snapshot.root),
          leafCount: snapshot.leaf_count,
          allocated: snapshot.allocated,
          reportHash: bytes(snapshot.report_hash),
          opensAt: snapshot.opens_at,
        }
      : null,
    attested: d.attested as boolean,
    paid: d.paid as bigint,
    cancelled: d.cancelled as boolean,
    reclaimed: d.reclaimed as boolean,
  };
}

export interface ClientConfig {
  rpcUrl: string;
  passphrase: string;
  distributor: string;
}

export class DistributorClient {
  readonly server: rpc.Server;

  constructor(
    readonly config: ClientConfig,
    private readonly signer?: Signer,
    server: rpc.Server = new rpc.Server(config.rpcUrl),
  ) {
    this.server = server;
  }

  private async call(method: string, ...args: xdr.ScVal[]): Promise<{ value: unknown; ledger: number }> {
    try {
      return await simulateCall(this.server, this.config.passphrase, this.config.distributor, method, ...args);
    } catch (error) {
      throw this.explain(error);
    }
  }

  private async read(method: string, ...args: xdr.ScVal[]): Promise<unknown> {
    return (await this.call(method, ...args)).value;
  }

  private explain(error: unknown): unknown {
    return error instanceof SimulationError ? (mapContractError(error.message, this.config.distributor) ?? error) : error;
  }

  /**
   * Calls that create a distribution write under the next free id, which another caller can take first. Declaring
   * the entries of a few later ids too lets such calls succeed side by side instead of failing.
   */
  private nextIds(simulated: xdr.ScVal): xdr.LedgerKey[] {
    const contract = new Contract(this.config.distributor).address().toScAddress();
    const id = scValToNative(simulated) as bigint;
    return [1n, 2n, 3n, 4n, 5n, 6n].flatMap((ahead) =>
      ["Dist", "Attestor"].map((name) =>
        xdr.LedgerKey.contractData(
          new xdr.LedgerKeyContractData({
            contract,
            key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name), u64Val(id + ahead)]),
            durability: xdr.ContractDataDurability.persistent,
          }),
        ),
      ),
    );
  }

  private async write<T>(
    method: string,
    args: xdr.ScVal[],
    decode: (value: unknown) => T,
    createsId = false,
  ): Promise<TxResult<T>> {
    if (!this.signer) throw new Error("Connect a wallet to sign this action");
    const operation = new Contract(this.config.distributor).call(method, ...args);
    try {
      const sent = await sendTransaction(
        this.server,
        this.config.passphrase,
        [this.signer],
        [operation],
        createsId ? { alsoWrites: (simulated) => this.nextIds(simulated) } : {},
      );
      return { ...sent, result: decode(sent.result && scValToNative(sent.result)) };
    } catch (error) {
      throw this.explain(error);
    }
  }

  private send(method: string, ...args: xdr.ScVal[]): Promise<TxResult> {
    return this.write(method, args, () => undefined);
  }

  async get(id: bigint): Promise<Distribution> {
    return decodeDistribution(id, await this.read("get", u64Val(id)));
  }

  async status(id: bigint): Promise<DistributionStatus> {
    // a unit enum variant is a vec holding its name
    const { value, ledger } = await this.call("status", u64Val(id));
    // status depends on the ledger's time: whoever acts on this answer must not simulate against an older ledger
    noteLedger(this.server, ledger);
    return String(value) as DistributionStatus;
  }

  async count(): Promise<bigint> {
    return (await this.read("count")) as bigint;
  }

  /** Newest first. */
  async list({ offset = 0, limit = 10 }: { offset?: number; limit?: number } = {}): Promise<{
    items: (Distribution & { status: DistributionStatus })[];
    total: bigint;
  }> {
    const total = await this.count();
    const ids: bigint[] = [];
    for (let id = total - BigInt(offset); id > 0n && ids.length < limit; id--) ids.push(id);
    const items = await Promise.all(
      ids.map(async (id) => {
        const [distribution, status] = await Promise.all([this.get(id), this.status(id)]);
        return { ...distribution, status };
      }),
    );
    return { items, total };
  }

  async isSpent(id: bigint, index: number): Promise<boolean> {
    return (await this.read("is_spent", u64Val(id), u32Val(index))) as boolean;
  }

  /** The indexes already collected, read from the packed storage words in as few requests as possible. */
  async spent(id: bigint, indexes: number[]): Promise<Set<number>> {
    const contract = new Contract(this.config.distributor).address().toScAddress();
    const slots = [...new Set(indexes.map((i) => Math.floor(i / 128)))];
    const keys = slots.map((slot) =>
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract,
          key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Spent"), u64Val(id), u32Val(slot)]),
          durability: xdr.ContractDataDurability.persistent,
        }),
      ),
    );
    const words = new Map<number, bigint>();
    for (let from = 0; from < keys.length; from += 200) {
      const response = await readFresh(this.server, () => this.server.getLedgerEntries(...keys.slice(from, from + 200)));
      for (const entry of response.entries) {
        if (entry.val.type !== "contractData" || entry.key.type !== "contractData") continue;
        const slot = (scValToNative(entry.key.contractData.key) as [string, bigint, number])[2];
        words.set(slot, scValToNative(entry.val.contractData.val) as bigint);
      }
    }
    return new Set(indexes.filter((i) => ((words.get(Math.floor(i / 128)) ?? 0n) >> BigInt(i % 128)) & 1n));
  }

  async attestationMessage(id: bigint): Promise<Uint8Array> {
    return bytes((await this.read("attestation_message", u64Val(id))) as Uint8Array);
  }

  /** The signer is the issuer. Returns the new distribution id. */
  announce(params: AnnounceParams): Promise<TxResult<bigint>> {
    const args = [
      addressVal(this.signer?.address ?? this.config.distributor),
      addressVal(params.asset),
      addressVal(params.payout),
      i128Val(params.total),
      u32Val(params.recordLedger),
      u64Val(params.reviewSecs),
      u64Val(params.claimDeadline),
      params.attestor ? bytesVal(params.attestor) : xdr.ScVal.scvVoid(),
    ];
    return this.write("announce", args, (value) => value as bigint, true);
  }

  cancel(id: bigint): Promise<TxResult> {
    return this.send("cancel", u64Val(id));
  }

  publish(id: bigint, snapshot: PublishParams): Promise<TxResult> {
    return this.send(
      "publish",
      u64Val(id),
      bytesVal(snapshot.root),
      u32Val(snapshot.leafCount),
      i128Val(snapshot.allocated),
      bytesVal(snapshot.reportHash),
    );
  }

  /** Anyone may submit. The signature is checked locally first, because a bad one only traps on chain. */
  async attest(id: bigint, signature: Uint8Array): Promise<TxResult> {
    const d = await this.get(id);
    if (!d.attestor) throw new ContractError(ERRORS[10]![1], 10, "NoAttestor");
    if (!verifyAttestation(await this.attestationMessage(id), signature, d.attestor)) {
      throw new Error(
        "This signature does not match the published snapshot and the registered attestor key. " +
          "Use the attestor's key and sign the current snapshot.",
      );
    }
    return this.send("attest", u64Val(id), bytesVal(signature));
  }

  /** The signer is the leaf's holder. `to` may be a muxed (M...) form of any account, or a contract. */
  claim(
    id: bigint,
    leaf: Leaf,
    proof: Uint8Array[],
    { to = leaf.holder, openTrustline = false }: { to?: string; openTrustline?: boolean } = {},
  ): Promise<TxResult> {
    return this.send("claim", u64Val(id), leafVal(leaf), proofVal(proof), addressVal(to), xdr.ScVal.scvBool(openTrustline));
  }

  push(id: bigint, leaf: Leaf, proof: Uint8Array[]): Promise<TxResult> {
    return this.send("push", u64Val(id), leafVal(leaf), proofVal(proof));
  }

  /** Returns the id of the follow-up distribution. */
  resolveHeld(id: bigint, leaf: Leaf, proof: Uint8Array[]): Promise<TxResult<bigint>> {
    const args = [u64Val(id), leafVal(leaf), proofVal(proof)];
    return this.write("resolve_held", args, (value) => value as bigint, true);
  }

  reclaim(id: bigint): Promise<TxResult> {
    return this.send("reclaim", u64Val(id));
  }
}

export interface RecomputeInput {
  config: ReaderConfig & ClientConfig;
  distribution: Distribution;
  /** recompute from this file instead of the live ledger */
  evidence?: Evidence;
  fromLedger?: number;
  /** holders left out of the payout; must match what the issuer used */
  exclude?: string[];
}

export interface Recomputed extends Report, Resolution {
  source: "live ledger" | "archived evidence";
}

/** Resolves a distribution's holders and builds its report, the way every issuer, attestor and verifier does. */
export async function recompute({ config, distribution, evidence, fromLedger, exclude = [] }: RecomputeInput): Promise<Recomputed> {
  if (distribution.parent) throw new FollowUpError();
  const { asset, recordLedger } = distribution;
  if (evidence && (evidence.asset !== asset || evidence.recordLedger !== recordLedger)) {
    throw new Error("This evidence file is for a different asset or record ledger than the distribution");
  }
  if (!evidence) {
    // a record ledger the node has already forgotten cannot be replayed, so say so before scanning
    const { oldestLedger } = await withRetry(() => new rpc.Server(config.rpcUrl).getHealth());
    if (recordLedger < oldestLedger) {
      throw new HistoryGapError(
        `Cannot read the history up to record ledger ${recordLedger}: the oldest retained ledger is ${oldestLedger}. ` +
          `RPC keeps events for about 7 days; use an archived evidence file for older distributions.`,
      );
    }
  }
  const resolution = await resolveSnapshot({
    asset,
    recordLedger,
    reader: evidence ? new EvidenceReader(evidence) : new RpcChainReader(config),
    source: evidence
      ? new EvidenceSource(evidence)
      : new RpcEventSource(config.rpcUrl, fromLedger === undefined ? {} : { fromLedger }),
    skipReconciliation: evidence !== undefined,
  });
  const report = buildReport({
    network: config.passphrase,
    contract: config.distributor,
    distributionId: distribution.id,
    asset,
    payout: distribution.payout,
    total: distribution.total,
    recordLedger,
    exclude,
    snapshot: resolution.snapshot,
  });
  return { ...resolution, ...report, source: evidence ? "archived evidence" : "live ledger" };
}

export interface Comparison {
  field: "root" | "leaf count" | "allocated" | "report hash";
  computed: string;
  onChain: string;
  matches: boolean;
}

export function compareSnapshot(published: DistributionSnapshot, report: Report): Comparison[] {
  const rows: [Comparison["field"], string, string][] = [
    ["root", bytesToHex(report.tree.root), bytesToHex(published.root)],
    ["leaf count", String(report.leaves.length), String(published.leafCount)],
    ["allocated", String(report.allocated), String(published.allocated)],
    ["report hash", bytesToHex(report.reportHash), bytesToHex(published.reportHash)],
  ];
  return rows.map(([field, computed, onChain]) => ({ field, computed, onChain, matches: computed === onChain }));
}

/** The attestor's message, computed locally from a recomputed report rather than taken from the contract. */
export const reportAttestationMessage = (config: ClientConfig, id: bigint, report: Report): Uint8Array =>
  attestationMessage({
    networkPassphrase: config.passphrase,
    contract: config.distributor,
    id,
    root: report.tree.root,
    leafCount: report.leaves.length,
    allocated: report.allocated,
    reportHash: report.reportHash,
  });
