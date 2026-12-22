import { canonicalJson } from "./canonical.js";
import {
  HistoryGapError,
  type ChainReader,
  type Classification,
  type EventSource,
  type LoadedEvents,
  type RawEvent,
} from "./types.js";

/** Everything needed to repeat a resolution after the RPC has forgotten the events. */
export interface Evidence {
  version: 1;
  asset: string;
  recordLedger: number;
  /** by contract id, only up to the record ledger */
  events: Record<string, RawEvent[]>;
  /** by "contract token" */
  classifications: Record<string, Classification>;
}

export const serializeEvidence = (evidence: Evidence): string => canonicalJson(evidence);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const isEvent = (v: unknown): v is RawEvent =>
  isObject(v) &&
  [v.id, v.contractId, v.txHash, v.value].every((s) => typeof s === "string") &&
  Number.isInteger(v.ledger) &&
  Array.isArray(v.topics) &&
  v.topics.every((t) => typeof t === "string");

const isClassification = (v: unknown): v is Classification =>
  isObject(v) &&
  (v.kind === "vault" || v.kind === "unknown" || (v.kind === "blend-pool" && Number.isInteger(v.reserveIndex)));

export function deserializeEvidence(json: string): Evidence {
  const v: unknown = JSON.parse(json);
  if (
    !isObject(v) ||
    v.version !== 1 ||
    typeof v.asset !== "string" ||
    !Number.isInteger(v.recordLedger) ||
    !isObject(v.events) ||
    !Object.entries(v.events).every(
      ([id, list]) => Array.isArray(list) && list.every((e) => isEvent(e) && e.contractId === id),
    ) ||
    !isObject(v.classifications) ||
    !Object.values(v.classifications).every(isClassification)
  ) {
    throw new TypeError("Not a valid Lookthrough evidence file");
  }
  return v as unknown as Evidence;
}

export class EvidenceSource implements EventSource {
  constructor(private readonly evidence: Evidence) {}

  async load(contractId: string, toLedger = this.evidence.recordLedger): Promise<LoadedEvents> {
    const events = this.evidence.events[contractId];
    if (!events) throw new HistoryGapError(`The evidence has no history for ${contractId}`);
    const to = Math.min(toLedger, this.evidence.recordLedger);
    return {
      events: events.filter((e) => e.ledger <= to),
      fromLedger: events.reduce((min, e) => Math.min(min, e.ledger), to),
      toLedger: to,
    };
  }
}

/** Classifications only: evidence holds no live state, so resolve with `skipReconciliation`. */
export class EvidenceReader implements ChainReader {
  constructor(private readonly evidence: Evidence) {}

  async latestLedger(): Promise<number> {
    return this.evidence.recordLedger;
  }

  async classify(contractId: string, asset: string): Promise<Classification> {
    const found = this.evidence.classifications[`${contractId} ${asset}`];
    if (!found) throw new HistoryGapError(`The evidence has no classification for ${contractId}`);
    return found;
  }

  totalSupply(): Promise<bigint> {
    return Promise.reject(new Error("Archived evidence cannot read live supply"));
  }

  blendSupply(): Promise<bigint> {
    return Promise.reject(new Error("Archived evidence cannot read live supply"));
  }

  balance(): Promise<bigint> {
    return Promise.reject(new Error("Archived evidence cannot read live balances"));
  }

  blendShares(): Promise<bigint> {
    return Promise.reject(new Error("Archived evidence cannot read live positions"));
  }
}
