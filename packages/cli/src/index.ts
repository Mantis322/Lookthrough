#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  DistributorClient,
  FollowUpError,
  HistoryGapError,
  InconsistentHistoryError,
  ReconciliationError,
  buildFollowUpReport,
  compareSnapshot,
  deserializeEvidence,
  generateAttestorKey,
  keypairSigner,
  openReport,
  parsePayoutList,
  recompute,
  reportAttestationMessage,
  runScenario,
  serializeEvidence,
  signAttestation,
  simulateRead,
  testnet,
  type Distribution,
  type Evidence,
  type Recomputed,
} from "@lookthrough/core";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { archive } from "./archive.js";

const USAGE = `lookthrough (Stellar testnet)

  follow-up <id> --list file.csv [--report out.json]
  resolve <id> [--evidence out.json] [--report out.json] [--from-ledger n] [--exclude G...]
  verify <id> [--report file.json] [--evidence file.json] [--from-ledger n] [--exclude G...]
  attestor-key [--out file.json]
  attest <id> --key file.json [--report file.json] [--secret-file file] [--from-ledger n] [--exclude G...]
  list [--limit n]
  archive <directory> [--limit n]
  demo [--out directory]

follow-up makes the report for held money from a list of "address,amount" lines.
archive saves evidence files for the newest payouts (default 200) while RPC still has their events.
attest pays its fee from the secret key in LOOKTHROUGH_SECRET or --secret-file.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    evidence: { type: "string" },
    report: { type: "string" },
    list: { type: "string" },
    "from-ledger": { type: "string" },
    exclude: { type: "string", multiple: true },
    key: { type: "string" },
    out: { type: "string" },
    "secret-file": { type: "string" },
    limit: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

// `npm run` starts in the package root; paths are meant relative to where the user typed the command
const local = (path: string): string => resolve(process.env.INIT_CWD ?? process.cwd(), path);
const save = (path: string, content: string, flag = "w"): void => {
  mkdirSync(dirname(local(path)), { recursive: true });
  writeFileSync(local(path), content, { flag, mode: 0o600 });
};
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
/** 7-decimal token units */
const units = (amount: bigint): string =>
  `${amount / 10_000_000n}.${String(amount % 10_000_000n).padStart(7, "0")}`.replace(/\.?0+$/, "");

function integer(text: string | undefined, name: string): number | undefined {
  if (text === undefined) return undefined;
  if (!/^\d+$/.test(text)) throw new Error(`${name} must be a whole number`);
  return Number(text);
}

function distributionId(): bigint {
  const id = positionals[1];
  if (!id || !/^\d+$/.test(id)) throw new Error("Give the distribution id, for example: lookthrough verify 1");
  return BigInt(id);
}

async function compute(distribution: Distribution, evidence?: Evidence): Promise<Recomputed> {
  const fromLedger = integer(values["from-ledger"], "--from-ledger");
  return recompute({
    config: testnet,
    distribution,
    ...(evidence && { evidence }),
    ...(fromLedger !== undefined && { fromLedger }),
    ...(values.exclude && { exclude: values.exclude }),
  });
}

function printLeaves(result: Recomputed): void {
  for (const leaf of result.leaves) {
    console.log(`  ${leaf.holder}  ${units(leaf.amount).padStart(14)}${leaf.held ? "  held" : ""}`);
  }
  console.log(`Source:      ${result.source}${result.reconciled ? ", reconciled with live state" : ""}`);
  console.log(`Root:        ${hex(result.tree.root)}`);
  console.log(`Report hash: ${hex(result.reportHash)}`);
}

/** What reading an issuer's report does and does not prove. */
const ISSUER_LIST_NOTE =
  "This proves the file is exactly what the issuer committed on chain and that its entries match the published root. " +
  "It does NOT prove the entries are correct: an issuer list cannot be recomputed from the ledger.";

async function followUpCommand(): Promise<void> {
  if (!values.list) throw new Error("Give the list of holders with --list file.csv");
  const distribution = await new DistributorClient(testnet).get(distributionId());
  const decimals = Number(
    await simulateRead(new rpc.Server(testnet.rpcUrl), testnet.passphrase, distribution.payout, "decimals"),
  );
  const entries = parsePayoutList(readFileSync(local(values.list), "utf8"), decimals);
  const result = buildFollowUpReport({ config: testnet, distribution, entries });
  console.log(result.report);
  console.log(`Root:        ${hex(result.tree.root)}`);
  console.log(`Report hash: ${hex(result.reportHash)}`);
  const out = values.report ?? `.lookthrough/follow-up-${distribution.id}.json`;
  save(out, result.report);
  console.log(`Report saved to ${local(out)}. Publish it as the issuer, and share the file so holders can collect.`);
}

async function verifyReportFile(distribution: Distribution, path: string): Promise<void> {
  const { leaves, reportHash } = openReport({ config: testnet, distribution, json: readFileSync(local(path), "utf8") });
  for (const leaf of leaves) console.log(`  ${leaf.holder}  ${units(leaf.amount).padStart(14)}${leaf.held ? "  held" : ""}`);
  console.log(`Report hash ${hex(reportHash)} matches the chain, as do the root, leaf count and allocated amount.`);
  console.log(
    distribution.parent
      ? ISSUER_LIST_NOTE
      : "This proves the file is what was published. It does not recompute the holders: run verify without --report for that.",
  );
}

async function resolveCommand(): Promise<void> {
  const distribution = await new DistributorClient(testnet).get(distributionId());
  const result = await compute(distribution);
  printLeaves(result);
  if (values.evidence) save(values.evidence, serializeEvidence(result.evidence));
  if (values.report) save(values.report, result.report);
}

const isHistoryProblem = (error: unknown): boolean =>
  error instanceof HistoryGapError || error instanceof ReconciliationError || error instanceof InconsistentHistoryError;

function committedEvidence(id: bigint): Evidence | undefined {
  // dist/index.js -> repository root
  const file = new URL(`../../../deployments/evidence/${id}.json`, import.meta.url);
  return existsSync(file) ? deserializeEvidence(readFileSync(file, "utf8")) : undefined;
}

async function verifyCommand(): Promise<void> {
  const id = distributionId();
  const distribution = await new DistributorClient(testnet).get(id);
  if (!distribution.snapshot) throw new Error(`Distribution ${id} has no published snapshot yet`);
  if (values.report) return verifyReportFile(distribution, values.report);
  const evidence = values.evidence ? deserializeEvidence(readFileSync(local(values.evidence), "utf8")) : undefined;
  let result: Recomputed;
  try {
    result = await compute(distribution, evidence);
  } catch (error) {
    const archived = evidence || !isHistoryProblem(error) ? undefined : committedEvidence(id);
    if (!archived) throw error;
    console.log(`The live ledger can no longer reproduce this distribution: ${(error as Error).message}`);
    console.log(`Falling back to deployments/evidence/${id}.json.`);
    result = await compute(distribution, archived);
  }
  printLeaves(result);
  if (result.source === "archived evidence") {
    console.log("Note: archived evidence is NOT reconciled with live state. It shows the snapshot follows from this file.");
  }
  const rows = compareSnapshot(distribution.snapshot, result);
  for (const row of rows) {
    console.log(`${row.matches ? "match   " : "MISMATCH"} ${row.field}: computed ${row.computed}, on chain ${row.onChain}`);
  }
  const ok = rows.every((row) => row.matches);
  console.log(ok ? `Distribution ${id} is verified.` : `Distribution ${id} does NOT match its published snapshot.`);
  if (!ok) process.exitCode = 1;
}

function attestorKeyCommand(): void {
  const path = values.out ?? ".lookthrough/attestor.json";
  const key = generateAttestorKey();
  // "wx" refuses to overwrite an existing key
  try {
    save(path, JSON.stringify({ algorithm: "ML-DSA-65", publicKey: hex(key.publicKey), secretKey: hex(key.secretKey) }), "wx");
  } catch (error) {
    if ((error as { code?: string }).code !== "EEXIST") throw error;
    throw new Error(`${local(path)} already exists. Keys are never overwritten; choose another --out.`);
  }
  console.log(`Attestor key written to ${local(path)}. Keep it private.`);
}

async function attestCommand(): Promise<void> {
  const id = distributionId();
  if (!values.key) throw new Error("Give the attestor key file with --key");
  const key = JSON.parse(readFileSync(local(values.key), "utf8")) as { publicKey: string; secretKey: string };
  const secret = values["secret-file"]
    ? readFileSync(local(values["secret-file"]), "utf8").trim()
    : process.env.LOOKTHROUGH_SECRET;
  if (!secret) throw new Error("Set LOOKTHROUGH_SECRET or pass --secret-file to pay the transaction fee");
  const client = new DistributorClient(testnet, keypairSigner(Keypair.fromSecret(secret)));
  const distribution = await client.get(id);
  if (!distribution.snapshot) throw new Error(`Distribution ${id} has no published snapshot yet`);
  if (!distribution.attestor || hex(distribution.attestor) !== key.publicKey) {
    throw new Error(`This key is not the registered attestor of distribution ${id}`);
  }
  let result: Parameters<typeof reportAttestationMessage>[2];
  if (distribution.parent && values.report) {
    // openReport refuses anything that does not match the chain
    result = { report: "", ...openReport({ config: testnet, distribution, json: readFileSync(local(values.report), "utf8") }) };
    console.log(ISSUER_LIST_NOTE);
  } else {
    const computed = await compute(distribution);
    const wrong = compareSnapshot(distribution.snapshot, computed).filter((row) => !row.matches);
    if (wrong.length > 0) {
      throw new Error(`Refusing to sign: the published ${wrong.map((row) => row.field).join(", ")} does not match the recomputation`);
    }
    result = computed;
  }
  const signature = signAttestation(
    reportAttestationMessage(testnet, id, result),
    Uint8Array.from(Buffer.from(key.secretKey, "hex")),
  );
  const { txHash } = await client.attest(id, signature);
  console.log(`Attested distribution ${id} in transaction ${txHash}`);
}

async function listCommand(): Promise<void> {
  const limit = integer(values.limit, "--limit") ?? 10;
  const { items, total } = await new DistributorClient(testnet).list({ limit });
  console.log(`${total} distribution(s) on ${testnet.distributor}`);
  for (const d of items) {
    console.log(`  #${d.id}  ${d.status.padEnd(19)} ${units(d.paid)} of ${units(d.total)} paid, record ledger ${d.recordLedger}`);
  }
}

async function archiveCommand(): Promise<void> {
  const directory = positionals[1];
  if (!directory) throw new Error("Give the directory, for example: lookthrough archive deployments/evidence");
  const client = new DistributorClient(testnet);
  const { failed } = await archive({
    directory: local(directory),
    limit: integer(values.limit, "--limit") ?? 200,
    count: () => client.count(),
    get: (id) => client.get(id),
    compute: (distribution) => recompute({ config: testnet, distribution }),
    isHistoryProblem,
    log: (line) => console.log(line),
  });
  if (failed > 0) process.exitCode = 1;
}

async function demoCommand(): Promise<void> {
  const out = values.out ?? ".lookthrough/demo";
  const started = Date.now();
  const result = await runScenario({
    network: testnet,
    onEvent: (event) => {
      const at = `${((Date.now() - started) / 1000).toFixed(1)}s`.padStart(7);
      if (event.status === "running") console.log(`${at}  ${event.title}`);
      else console.log(`${at}    ${event.detail}${event.txHash ? `\n             tx ${event.txHash}` : ""}`);
    },
  });
  save(`${out}/evidence-${result.distributionId}.json`, serializeEvidence(result.evidence));
  save(`${out}/report-${result.distributionId}.json`, result.report);
  save(
    `${out}/featured-${result.distributionId}.json`,
    JSON.stringify({
      featuredDistribution: String(result.distributionId),
      featuredReportHash: hex(result.reportHash),
      featuredTransactions: {
        ...result.transactions,
        ...Object.fromEntries(result.collected.map((c) => [c.name.toLowerCase(), c.txHash])),
      },
    }),
  );
  console.log("");
  for (const c of result.collected) console.log(`  ${c.name.padEnd(6)}${units(c.amount).padStart(5)} DUSD  (${c.method})  ${c.to}`);
  console.log(`\nDistribution #${result.distributionId} finished in ${(result.durationMs / 1000).toFixed(1)}s`);
  console.log(`Verify it:  npm run verify -- ${result.distributionId}`);
  console.log(`Evidence:   npm run verify -- ${result.distributionId} --evidence ${out}/evidence-${result.distributionId}.json`);
}

const commands: Record<string, () => void | Promise<void>> = {
  resolve: resolveCommand,
  verify: verifyCommand,
  "attestor-key": attestorKeyCommand,
  attest: attestCommand,
  list: listCommand,
  archive: archiveCommand,
  demo: demoCommand,
  "follow-up": followUpCommand,
};

const command = commands[positionals[0] ?? ""];
if (values.help || !command) {
  console.log(USAGE);
  if (!values.help) process.exitCode = 1;
} else {
  try {
    await command();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    if (error instanceof FollowUpError) {
      console.error("Check or sign it from the issuer's report file instead: --report file.json");
    }
    if (error instanceof ReconciliationError || error instanceof InconsistentHistoryError) {
      console.error(
        "The events RPC still has do not add up to the live state. RPC keeps about 7 days: older history is missing, " +
          "or --from-ledger is too late. Verify with an archived evidence file (--evidence) instead.",
      );
    } else if (error instanceof HistoryGapError) {
      console.error("Verify with an archived evidence file (--evidence) instead.");
    }
    process.exitCode = 1;
  }
}
