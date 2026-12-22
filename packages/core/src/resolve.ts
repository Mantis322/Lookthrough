import { StrKey } from "@stellar/stellar-sdk";
import { allocate, compareStrings } from "./allocate.js";
import type { Evidence } from "./evidence.js";
import { replayBalances, replayBlendShares } from "./replay.js";
import {
  ReconciliationError,
  type ChainReader,
  type Classification,
  type EventSource,
  type LoadedEvents,
  type Mismatch,
} from "./types.js";

const MAX_DEPTH = 8;
const CONCURRENCY = 8;
const RETRIES = 3;

export type HeldReason =
  | "unknown contract"
  | "not a claimable account"
  | "no recorded depositors"
  | "cycle"
  | "too deep";

/** `path` lists the intermediaries from the asset to the owner; empty means a direct holding. */
export interface Route {
  path: string[];
  units: bigint;
}

export interface Owner {
  holder: string;
  units: bigint;
  held: boolean;
  reason?: HeldReason;
  routes: Route[];
}

export interface Intermediary {
  address: string;
  /** the token it holds: the asset, or a vault's share token */
  token: string;
  kind: Classification["kind"];
  units: bigint;
  /** set when its units stay with the contract itself */
  reason?: HeldReason;
}

export interface Snapshot {
  totalUnits: bigint;
  owners: Owner[];
  intermediaries: Intermediary[];
}

export interface Resolution {
  snapshot: Snapshot;
  reconciled: boolean;
  evidence: Evidence;
}

export interface ResolveInput {
  asset: string;
  recordLedger: number;
  reader: ChainReader;
  source: EventSource;
  /** only for archived evidence, which has no live state to compare with */
  skipReconciliation?: boolean;
  /** pause before reading again after a mismatch */
  retryWaitMs?: number;
}

interface Node {
  address: string;
  token: string;
  kind: Classification["kind"];
  shares: Map<string, bigint>;
  children: string[];
  incoming: Route[];
  reason?: HeldReason;
}

const nodeKey = (address: string, token: string): string => `${address} ${token}`;
const positive = (balances: Map<string, bigint>): Map<string, bigint> =>
  new Map([...balances].filter(([, units]) => units > 0n));

export async function resolveSnapshot(input: ResolveInput): Promise<Resolution> {
  for (let attempt = 0; ; attempt++) {
    const run = await resolveOnce(input);
    const reconciled = !input.skipReconciliation;
    const mismatches = reconciled ? await reconcile(input, run) : [];
    if (mismatches.length === 0) return { snapshot: run.snapshot, reconciled, evidence: run.evidence };
    if (attempt === RETRIES) throw new ReconciliationError(mismatches);
    // events, live state and supply come from nodes that can trail each other by a few seconds
    await new Promise((resolve) => setTimeout(resolve, input.retryWaitMs ?? 2000));
  }
}

interface Run {
  snapshot: Snapshot;
  evidence: Evidence;
  loaded: Map<string, LoadedEvents>;
  tokens: Set<string>;
  pools: [pool: string, token: string][];
}

async function resolveOnce({ asset, recordLedger, reader, source, skipReconciliation }: ResolveInput): Promise<Run> {
  const loaded = new Map<string, LoadedEvents>();
  const classifications: Record<string, Classification> = {};
  const tokens = new Set([asset]);
  const pools: Run["pools"] = [];

  async function load(contractId: string): Promise<LoadedEvents> {
    let result = loaded.get(contractId);
    if (!result) {
      result = await source.load(contractId, skipReconciliation ? recordLedger : undefined);
      if (result.toLedger < recordLedger) {
        throw new RangeError(`History of ${contractId} ends at ledger ${result.toLedger}, before the record ledger ${recordLedger}`);
      }
      loaded.set(contractId, result);
    }
    return result;
  }

  const roots = positive(replayBalances((await load(asset)).events, recordLedger));

  const nodes = new Map<string, Node>();
  const queue: Node[] = [];
  function visit(address: string, token: string): string {
    const key = nodeKey(address, token);
    if (!nodes.has(key)) {
      const node: Node = { address, token, kind: "unknown", shares: new Map(), children: [], incoming: [] };
      nodes.set(key, node);
      queue.push(node);
    }
    return key;
  }
  for (const holder of roots.keys()) if (StrKey.isValidContract(holder)) visit(holder, asset);

  // the queue grows while it is walked
  for (const node of queue) {
    const classification = await reader.classify(node.address, node.token);
    classifications[nodeKey(node.address, node.token)] = classification;
    node.kind = classification.kind;
    if (node.kind === "unknown") {
      node.reason = "unknown contract";
      continue;
    }
    const { events } = await load(node.address);
    let childToken = node.token;
    if (node.kind === "vault") {
      childToken = node.address;
      tokens.add(childToken);
      node.shares = positive(replayBalances(events, recordLedger, true));
    } else {
      pools.push([node.address, node.token]);
      node.shares = positive(replayBlendShares(events, node.token, recordLedger));
    }
    if (node.shares.size === 0) node.reason = "no recorded depositors";
    for (const holder of node.shares.keys()) {
      if (StrKey.isValidContract(holder)) node.children.push(visit(holder, childToken));
    }
  }

  // shortcut: one reachability walk per node, switch to Tarjan if graphs ever reach thousands of contracts
  const reachesItself = (start: string): boolean => {
    const stack = [...nodes.get(start)!.children];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const key = stack.pop()!;
      if (key === start) return true;
      if (seen.has(key)) continue;
      seen.add(key);
      stack.push(...nodes.get(key)!.children);
    }
    return false;
  };
  const cyclic = [...nodes.keys()].filter(reachesItself);
  for (const key of cyclic) nodes.get(key)!.reason = "cycle";
  for (const key of cyclic) nodes.get(key)!.children = [];

  // topological order: a node is split only once all of its inbound units are known
  const pending = new Map([...nodes.keys()].map((key) => [key, 0]));
  for (const node of nodes.values()) for (const child of node.children) pending.set(child, pending.get(child)! + 1);
  const depth = new Map<string, number>();
  const order = [...nodes.keys()].filter((key) => pending.get(key) === 0);
  for (const key of order) {
    for (const child of nodes.get(key)!.children) {
      depth.set(child, Math.max(depth.get(child) ?? 1, (depth.get(key) ?? 1) + 1));
      pending.set(child, pending.get(child)! - 1);
      if (pending.get(child) === 0) order.push(child);
    }
  }

  const owners = new Map<string, Owner>();
  function own(holder: string, path: string[], units: bigint, reason?: HeldReason): void {
    let owner = owners.get(holder);
    if (!owner) {
      owner = { holder, units: 0n, held: false, routes: [] };
      owners.set(holder, owner);
    }
    owner.units += units;
    if (reason) {
      owner.held = true;
      owner.reason = reason;
    }
    const route = owner.routes.find((r) => r.path.join() === path.join());
    if (route) route.units += units;
    else owner.routes.push({ path, units });
  }
  function give(holder: string, token: string, path: string[], units: bigint): void {
    if (units === 0n) return;
    if (StrKey.isValidContract(holder)) nodes.get(nodeKey(holder, token))!.incoming.push({ path, units });
    else own(holder, path, units, StrKey.isValidEd25519PublicKey(holder) ? undefined : "not a claimable account");
  }

  for (const [holder, units] of roots) give(holder, asset, [], units);

  const intermediaries: Intermediary[] = [];
  for (const key of order) {
    const node = nodes.get(key)!;
    const units = node.incoming.reduce((sum, r) => sum + r.units, 0n);
    if (units === 0n) continue;
    const reason = node.reason ?? ((depth.get(key) ?? 1) > MAX_DEPTH ? "too deep" : undefined);
    intermediaries.push({ address: node.address, token: node.token, kind: node.kind, units, ...(reason && { reason }) });
    const incoming = node.incoming.sort((a, b) => compareStrings(a.path.join(), b.path.join()));
    if (reason) {
      for (const route of incoming) own(node.address, route.path, route.units, reason);
      continue;
    }
    const childToken = node.kind === "vault" ? node.address : node.token;
    const need = allocate(units, node.shares);
    // spread each inbound route over what every holder is still owed, so routes and holders both add up exactly
    for (const route of incoming) {
      for (const [holder, part] of allocate(route.units, need)) {
        need.set(holder, need.get(holder)! - part);
        give(holder, childToken, [...route.path, node.address], part);
      }
    }
  }

  const events: Record<string, LoadedEvents["events"]> = {};
  for (const [id, result] of loaded) events[id] = result.events.filter((e) => e.ledger <= recordLedger);

  return {
    snapshot: {
      totalUnits: [...roots.values()].reduce((sum, units) => sum + units, 0n),
      owners: [...owners.values()]
        .sort((a, b) => compareStrings(a.holder, b.holder))
        .map((o) => ({ ...o, routes: o.routes.sort((a, b) => compareStrings(a.path.join(), b.path.join())) })),
      intermediaries: intermediaries.sort(
        (a, b) => compareStrings(a.address, b.address) || compareStrings(a.token, b.token),
      ),
    },
    evidence: { version: 1, asset, recordLedger, events, classifications },
    loaded,
    tokens,
    pools,
  };
}

async function reconcile({ asset, reader }: ResolveInput, run: Run): Promise<Mismatch[]> {
  const checks: (Omit<Mismatch, "live"> & { read: () => Promise<bigint> })[] = [];
  // claimable balances and liquidity pools have no balance to query
  const queryable = (address: string): boolean =>
    StrKey.isValidContract(address) || StrKey.isValidEd25519PublicKey(address);
  const sum = (balances: Map<string, bigint>): bigint => [...balances.values()].reduce((a, b) => a + b, 0n);
  for (const token of run.tokens) {
    // every token but the asset is a vault's share token
    const balances = replayBalances(run.loaded.get(token)!.events, Infinity, token !== asset);
    // a holder that has not moved since before the history starts appears nowhere else
    checks.push({ contract: token, asset: token, address: "total supply", replayed: sum(balances), read: () => reader.totalSupply(token) });
    for (const [address, replayed] of balances) {
      if (queryable(address)) {
        checks.push({ contract: token, asset: token, address, replayed, read: () => reader.balance(token, address) });
      }
    }
  }
  for (const [pool, token] of run.pools) {
    const shares = replayBlendShares(run.loaded.get(pool)!.events, token);
    checks.push({ contract: pool, asset: token, address: "total supply", replayed: sum(shares), read: () => reader.blendSupply(pool, token) });
    for (const [address, replayed] of shares) {
      checks.push({ contract: pool, asset: token, address, replayed, read: () => reader.blendShares(pool, token, address) });
    }
  }

  const mismatches: Mismatch[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < checks.length) {
        const { read, ...check } = checks[next++]!;
        const live = await read();
        if (live !== check.replayed) mismatches.push({ ...check, live });
      }
    }),
  );
  return mismatches.sort((a, b) => compareStrings(a.contract + a.address, b.contract + b.address));
}
