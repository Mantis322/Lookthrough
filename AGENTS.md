# Working on Lookthrough

Read `docs/architecture.md` first. It is the source of truth for hashing, status rules and the resolver.

## Layout

| Path | What |
|---|---|
| `contracts/distributor` | Holds payouts, verifies proofs and attestations, pays. No admin, no upgrades. |
| `contracts/vault` | A small SEP-56 vault that lends to Blend, so nesting can be shown with a real contract |
| `packages/core` | Resolver, Merkle tree, reports, contract client and the demo scenario. Runs in Node and the browser. |
| `packages/cli` | `resolve`, `verify`, `attest`, `follow-up`, `list`, `demo` |
| `apps/web` | The web app: static files, no backend |

## Run the demo

Node 22.12 or newer. No environment variables, no secrets. Needs internet access to Stellar testnet.

```
npm ci
npm run demo
```

Success ends with `Alice 500`, `Bob 300`, `Carol 200` and a distribution number `n`. Then `npm run verify -- n` must print `is verified`.
Payout 1 is the committed example: `npm run verify -- 1`.

## Web app

```
npm run build -w @lookthrough/core
npm run dev
```

`npm run build` writes static files to `apps/web/dist`; any static host works. `vercel.json` holds the settings for Vercel, which serves https://lookthrough-xi.vercel.app from `main`.

## Checks

```
npm run typecheck
npm test
npm run build
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

`npm run test:live` runs against testnet and creates payouts there.

## Contracts

Rust stable with target `wasm32v1-none`, Stellar CLI 30.

```
npm run deploy
```

Builds, deploys and writes `deployments/testnet.json` and `packages/core/src/config.ts`. The deployer key is created in `.lookthrough/`, which git ignores.
Never commit that folder. Extending the code's lifetime costs a few hundred testnet XLM from Friendbot. A new deployment starts with no payouts, so run the demo again
and replace the featured payout and its evidence.

`contracts/vault` uses `soroban-sdk` 28 because `stellar-tokens` 0.8.0 requires it. The distributor uses 30.

## Environment variables

Only `lookthrough attest` needs one: `LOOKTHROUGH_SECRET`, the secret key of the account that pays its fee (or `--secret-file`).

## Rules

- Amounts are `bigint` in the token's smallest unit. Never use floating point for money.
- Rust and TypeScript hashing must match `fixtures/hash-vectors.json`.
- The report format is hashed on chain. Changing it breaks every published payout.
- The resolver must fail rather than return a partial or guessed result.
