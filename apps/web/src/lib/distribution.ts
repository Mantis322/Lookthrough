import {
  compareSnapshot,
  deserializeEvidence,
  recompute,
  type Comparison,
  type Distribution,
  type Evidence,
  type Recomputed,
  type Report,
} from "@lookthrough/core";
import { testnet } from "./chain";

const files = import.meta.glob<string>(["../../../../deployments/evidence/*.json", "!**/*.report.json"], { query: "?url", import: "default", eager: true });
const evidenceUrls = new Map(Object.entries(files).map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1, -5), url]));

async function archived(d: Distribution): Promise<Evidence | undefined> {
  const url = evidenceUrls.get(String(d.id));
  if (!url) return undefined;
  const response = await fetch(url);
  if (!response.ok) throw new Error("The archived evidence file could not be downloaded. Reload the page.");
  const evidence = deserializeEvidence(await response.text());
  return evidence.asset === d.asset && evidence.recordLedger === d.recordLedger ? evidence : undefined;
}

// written by .github/workflows/evidence.yml
const BRANCH = "https://raw.githubusercontent.com/Mantis322/Lookthrough/evidence";
const MAX_BYTES = 5_000_000;

/** Not trusted: used only if it reproduces every value the contract holds. Any failure means there is no archive. */
async function fromBranch(d: Distribution): Promise<Recomputed | undefined> {
  if (!d.snapshot) return undefined;
  try {
    const response = await fetch(`${BRANCH}/${d.id}.json`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return undefined;
    const file = await response.blob();
    if (file.size > MAX_BYTES) return undefined;
    // recompute refuses a file for another asset or record ledger
    const computed = await recompute({ config: testnet, distribution: d, evidence: deserializeEvidence(await file.text()) });
    return compareSnapshot(d.snapshot, computed).every((r) => r.matches) ? computed : undefined;
  } catch {
    return undefined;
  }
}

/** Live ledger first; the committed evidence when RPC can no longer reproduce the history. */
async function run(d: Distribution): Promise<Recomputed> {
  try {
    return await recompute({ config: testnet, distribution: d });
  } catch (error) {
    // forgotten events show up as a gap, a failed replay or a failed reconciliation, so any of them
    const evidence = await archived(d);
    if (evidence) return recompute({ config: testnet, distribution: d, evidence });
    const found = await fromBranch(d);
    if (!found) throw error;
    return found;
  }
}

const cache = new Map<string, Promise<Recomputed>>();

/** `fresh` repeats the work, for the person who asked to check it themselves. */
export function report(d: Distribution, fresh = false): Promise<Recomputed> {
  const key = `${d.id}`;
  let found = fresh ? undefined : cache.get(key);
  if (!found) {
    found = run(d);
    found.catch(() => cache.delete(key));
    cache.set(key, found);
  }
  return found;
}

/** What claiming needs: the leaves and their proofs. */
export type PayoutList = Pick<Report, "leaves" | "tree">;

/** Follow-up lists opened from a report file in this visit; they cannot be recomputed from the ledger. */
export const followUpLists = new Map<string, PayoutList>();

/** Repeats the computation from a file the visitor picked. */
export async function fromFile(d: Distribution, text: string): Promise<Recomputed> {
  const computed = await recompute({ config: testnet, distribution: d, evidence: deserializeEvidence(text) });
  // only a file that reproduces the published snapshot may stand in for the live ledger elsewhere, e.g. when collecting
  if (d.snapshot && compareSnapshot(d.snapshot, computed).every((r) => r.matches)) cache.set(`${d.id}`, Promise.resolve(computed));
  return computed;
}

/** Undefined until a snapshot is published. */
export const check = (d: Distribution, computed: Recomputed): Comparison[] | undefined =>
  d.snapshot ? compareSnapshot(d.snapshot, computed) : undefined;

export const amountsOf = (computed: Recomputed) => new Map(computed.leaves.map((l) => [l.holder, l.amount]));
