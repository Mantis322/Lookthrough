# Lookthrough implementation plan

**Goal:** Ship a working, tested testnet product that pays dividends through Blend pools and vaults to the real owners.
**Architecture:** see [architecture.md](architecture.md). It is the source of truth for names, rules and hashing.
**Execution:** Sonnet subagents write the code task by task. The lead reviews every task and runs the checks independently.

## Global constraints

- English everywhere: code, comments, UI, docs, commit messages.
- Rust: `soroban-sdk = "30.1.0"`, `stellar-tokens = "0.8.0"`, target `wasm32v1-none`, built with `stellar contract build` (CLI 30.1.0).
- TypeScript: strict, ESM, Node >= 22.12, `@stellar/stellar-sdk` 17.5.0, `@noble/post-quantum` 0.8.0, `@noble/hashes`, tests with vitest. npm workspaces.
- `packages/core` runs unchanged in Node and the browser: no `node:` imports, no `Buffer` in public types (use `Uint8Array`, `bigint`, `string`).
- No secret is ever committed. No mocks presented as real. No unfinished stubs.
- Commits only by the lead.

## Review focus

1. A holder reached through both a wallet and a pool: exactly one merged leaf.
2. Asset history older than RPC retention: a clear error, not a smaller holder list.
3. Token moves between the record ledger and now: the snapshot still reflects the record ledger.
4. A pool or vault with a balance but no recorded depositors (a donation): becomes held, never divides by zero, never vanishes.
5. The issuer re-publishes after an attestation: the old signature must not open claims.

## Tasks

### 1. `contracts/distributor`
Files: `Cargo.toml` (workspace), `contracts/distributor/src/{lib,types,storage,merkle,events,test}.rs`.
Produces: the interface in architecture.md, exactly. Errors are a `contracterror` enum with stable numbers.
Tests: every rule in the function table, both sides; exact auth trees for `announce`, `claim`, `reclaim`; replayed claim; wrong proof;
wrong id with a valid proof; republish clears attestation; real ML-DSA-65 vector; claim to a muxed address; held leaf push rejected;
`resolve_held` then full child lifecycle; conservation property over randomized claim orders.
Check: `cargo test`, `cargo clippy --all-targets -- -D warnings`, `stellar contract build`.

### 2. `packages/core`: hashing, allocation, replay, see-through
Files: `packages/core/src/{types,xdr,merkle,attest,allocate,events,replay,resolve,report,index}.ts`, `fixtures/hash-vectors.json`.
Pure functions; chain access only through the `EventSource` and `ChainReader` interfaces.
Tests: fixtures against Rust; conservation property tests; all five review-focus cases; liquidation transfer; nested vault; cycle.

### 3. `contracts/vault`
Tests: deposit and withdraw against a mock pool that implements Blend's `submit`; share accounting; auth.

### 4. `packages/core`: RPC adapters, contract client, scenario; `packages/cli`
Files: `packages/core/src/{rpc,client,scenario}.ts`, `packages/cli/src/index.ts`.
CLI: `lookthrough resolve <id>`, `verify <id>`, `attest <id>`, `demo`.
Check: `npm run demo` passes on testnet with 500 / 300 / 200.

### 5. `apps/web`
All routes. Design direction supplied by the lead before the task starts. Checked in the browser at 375, 768 and 1280 px, light and dark.

### 6. Release
Testnet deployment recorded in `deployments/testnet.json`, featured distribution with committed evidence, README, AGENTS.md, CI, LICENSE.
