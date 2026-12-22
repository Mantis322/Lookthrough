import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  compareSnapshot,
  deserializeEvidence,
  serializeEvidence,
  type Distribution,
  type Recomputed,
} from "@lookthrough/core";

const MAX_BYTES = 5 * 1024 * 1024;

export interface ArchiveInput {
  directory: string;
  limit: number;
  count: () => Promise<bigint>;
  get: (id: bigint) => Promise<Distribution>;
  /** recomputes from the live ledger */
  compute: (distribution: Distribution) => Promise<Recomputed>;
  isHistoryProblem: (error: unknown) => boolean;
  log: (line: string) => void;
}

/** True when the file already holds the history this distribution needs. A damaged file does not. */
function alreadySaved(file: string, distribution: Distribution): boolean {
  if (!existsSync(file)) return false;
  try {
    const evidence = deserializeEvidence(readFileSync(file, "utf8"));
    return evidence.asset === distribution.asset && evidence.recordLedger === distribution.recordLedger;
  } catch {
    return false;
  }
}

/** Saves evidence for the newest published distributions while RPC still has their events. */
export async function archive({ directory, limit, count, get, compute, isHistoryProblem, log }: ArchiveInput) {
  const result = { saved: 0, there: 0, skipped: 0, failed: 0 };
  // error text can carry contract data: one line each, so it cannot pose as a CI command
  const oneLine = (error: unknown): string => String(error instanceof Error ? error.message : error).replace(/\s+/g, " ");
  const skip = (id: bigint, why: string): void => {
    result.skipped++;
    log(`Skipped ${id}: ${why}`);
  };
  mkdirSync(directory, { recursive: true });
  const total = await count();
  // shortcut: only the newest `limit` ids, so a flood of new distributions can push one out; raise --limit if it does
  for (let id = total; id > 0n && id > total - BigInt(limit); id--) {
    try {
      const distribution = await get(id);
      if (!distribution.snapshot || distribution.parent || distribution.cancelled) continue;
      const file = join(directory, `${id}.json`);
      if (alreadySaved(file, distribution)) {
        result.there++;
        continue;
      }
      const computed = await compute(distribution);
      const wrong = compareSnapshot(distribution.snapshot, computed).filter((row) => !row.matches);
      if (wrong.length > 0) {
        skip(id, `the published ${wrong.map((row) => row.field).join(", ")} does not match (holders may be excluded)`);
        continue;
      }
      const json = serializeEvidence(computed.evidence);
      if (Buffer.byteLength(json) > MAX_BYTES) {
        skip(id, "the evidence file would be larger than 5 MB");
        continue;
      }
      writeFileSync(`${file}.tmp`, json);
      renameSync(`${file}.tmp`, file);
      result.saved++;
      log(`Saved ${id}`);
    } catch (error) {
      if (isHistoryProblem(error)) {
        skip(id, oneLine(error));
      } else {
        result.failed++;
        log(`Error for ${id}: ${oneLine(error)}`);
      }
    }
  }
  log(`Saved ${result.saved}, already there ${result.there}, skipped ${result.skipped}`);
  return result;
}
