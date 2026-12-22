import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { Distribution, Recomputed } from "@lookthrough/core";
import { archive } from "../src/archive.js";

const directory = mkdtempSync(join(tmpdir(), "archive-"));
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const zero = new Uint8Array(32);
const snapshot = { root: zero, leafCount: 0, allocated: 0n, reportHash: zero, opensAt: 0n };
const evidence = { version: 1, asset: "A", recordLedger: 5, events: {}, classifications: {} };

it("saves only what is eligible and matches, and goes on after a failure", async () => {
  const payouts: Record<string, Partial<Distribution>> = {
    1: {},
    2: { snapshot: null },
    3: { parent: { id: 1n, index: 0 } },
    4: { cancelled: true },
    5: {}, // does not match
    6: {}, // history gone
    7: {}, // other error
    8: {}, // too big
    9: {}, // stale file
    10: {}, // already there
  };
  writeFileSync(join(directory, "9.json"), JSON.stringify({ ...evidence, recordLedger: 4 }));
  writeFileSync(join(directory, "10.json"), JSON.stringify(evidence, null, 2));
  const lines: string[] = [];
  const result = await archive({
    directory,
    limit: 200,
    count: async () => 10n,
    get: async (id) =>
      ({ id, asset: "A", recordLedger: 5, snapshot, parent: null, cancelled: false, ...payouts[String(id)] }) as Distribution,
    compute: async ({ id }) => {
      if (id === 6n) throw new RangeError("gone");
      if (id === 7n) throw new Error("boom\n::error::x");
      return {
        tree: { root: zero },
        leaves: id === 5n ? [{}] : [],
        allocated: 0n,
        reportHash: zero,
        evidence: id === 8n ? { ...evidence, asset: "A".repeat(6 * 1024 * 1024) } : evidence,
      } as unknown as Recomputed;
    },
    isHistoryProblem: (error) => error instanceof RangeError,
    log: (line) => lines.push(line),
  });

  expect(result).toEqual({ saved: 2, there: 1, skipped: 3, failed: 1 });
  expect(readdirSync(directory).sort()).toEqual(["1.json", "10.json", "9.json"]);
  expect(JSON.parse(readFileSync(join(directory, "9.json"), "utf8")).recordLedger).toBe(5);
  expect(readFileSync(join(directory, "10.json"), "utf8")).toBe(JSON.stringify(evidence, null, 2));
  expect(lines).toContain("Error for 7: boom ::error::x");
  expect(lines.at(-1)).toBe("Saved 2, already there 1, skipped 3");
});
