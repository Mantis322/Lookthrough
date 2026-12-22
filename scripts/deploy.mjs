// Deploys the distributor and uploads the vault Wasm to testnet. Build first: stellar contract build && npm run build.
// --force deploys a fresh distributor even when the Wasm is unchanged.
import {
  Address,
  Contract,
  Keypair,
  Operation,
  SorobanDataBuilder,
  StrKey,
  hash,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { keypairSigner, sendTransaction } from "../packages/core/dist/client.js";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const network = {
  network: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
  blendPoolFactory: "CDV6RX4CGPCOKGTBFS52V3LMWQGZN3LCQTXF5RVPOOCG4XVMHXQ4NTF6",
  oracle: "CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI",
};
const out = path("deployments/testnet.json");
const previous = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : undefined;
const wasm = (name) => readFileSync(path(`target/wasm32v1-none/release/lookthrough_${name}.wasm`));
const distributor = wasm("distributor");
const vault = wasm("vault");
const distributorHash = hash(distributor);
const distributorWasmHash = Buffer.from(distributorHash).toString("hex");
const vaultHash = hash(vault);
const vaultWasmHash = Buffer.from(vaultHash).toString("hex");

const keyFile = path(".lookthrough/deployer.secret");
mkdirSync(path(".lookthrough"), { recursive: true });
if (!existsSync(keyFile)) writeFileSync(keyFile, Keypair.random().secret(), { mode: 0o600, flag: "wx" });
const key = Keypair.fromSecret(readFileSync(keyFile, "utf8").trim());
const server = new rpc.Server(network.rpcUrl);
await server.getAccount(key.publicKey()).catch(async () => {
  const response = await fetch(`${network.friendbotUrl}?addr=${key.publicKey()}`);
  if (!response.ok) throw new Error(`Friendbot answered ${response.status}`);
});
const send = (operation, sorobanData) =>
  sendTransaction(server, network.passphrase, [keypairSigner(key)], [operation], sorobanData ? { sorobanData } : {});

/** Pays the rent of the shared entries up front, so users' calls do not have to. */
async function extendTtl(address) {
  const setting = await server.getLedgerEntries(
    xdr.LedgerKey.configSetting(
      new xdr.LedgerKeyConfigSetting({ configSettingId: xdr.ConfigSettingId.configSettingStateArchival }),
    ),
  );
  const { maxEntryTtl } = setting.entries[0].val.configSetting.stateArchivalSettings;
  const extendTo = Math.min(120 * 17_280, maxEntryTtl - 1);
  const code = (wasmHash) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: new xdr.Hash(wasmHash) }));
  // one entry per transaction: all three together exceed the largest fee a transaction can carry
  const entries = {
    instance: new Contract(address).getFootprint(),
    "distributor code": code(distributorHash),
    "vault code": code(vaultHash),
  };
  for (const [name, entry] of Object.entries(entries)) {
    const { txHash, fee } = await send(
      Operation.extendFootprintTtl({ extendTo }),
      new SorobanDataBuilder().setReadOnly([entry]).build(),
    );
    console.log(`Extended the ${name} TTL to ${extendTo} ledgers for ${fee} stroops (${txHash})`);
  }
}

if (!process.argv.includes("--force") && previous?.distributorWasmHash === distributorWasmHash && previous.vaultWasmHash === vaultWasmHash) {
  console.log(`Already deployed: ${previous.distributor}`);
  await extendTtl(previous.distributor);
} else {
  await send(Operation.uploadContractWasm({ wasm: vault }));
  await send(Operation.uploadContractWasm({ wasm: distributor }));
  const created = await send(
    Operation.createCustomContract({
      address: new Address(key.publicKey()),
      wasmHash: distributorHash,
      salt: randomBytes(32),
    }),
  );
  const address = scValToNative(created.result);
  if (!StrKey.isValidContract(address)) throw new Error("Deployment returned no contract address");

  // the featured distribution of an earlier distributor is deliberately not carried over
  const deployment = {
    ...network,
    distributor: address,
    distributorWasmHash,
    vaultWasmHash,
    // every vault build that was ever reviewed stays see-through
    reviewedVaultWasmHashes: [...new Set([...(previous?.reviewedVaultWasmHashes ?? []), vaultWasmHash])],
    deployedAt: new Date().toISOString(),
    deployTx: created.txHash,
  };
  writeFileSync(out, `${JSON.stringify(deployment, null, 2)}\n`);
  console.log(JSON.stringify(deployment, null, 2));
  await extendTtl(address);
}
execFileSync(process.execPath, [path("scripts/generate-config.mjs")], { stdio: "inherit" });
