# Lookthrough: architecture

Status: approved design, 2026-12-21. Everything user-visible and everything in this repository is in English.

## Problem

When a tokenized fund share is supplied to a lending pool or a vault, the ledger shows the pool as the holder.
A dividend paid "to holders" therefore goes to the pool contract, not to the people who own the position.
Reality and Merkl solve this on EVM chains. We found no equivalent on Stellar.

## Product

An issuer funds one payout. Lookthrough reads through Blend pools and SEP-56 vaults (nested to any depth),
finds the owners behind them on the record ledger, and lets each of them collect their share.
Anyone can recompute the result from ledger events and get the same Merkle root.

Users: fund issuers and transfer agents (pay), investors with positions in DeFi (collect), independent attestors and
anyone curious (verify).

### Non-goals

Tax withholding, KYC, price feeds, custody, mainnet deployment, contract upgrades, protocol fees.
Anti-goal: guessing. A contract we cannot see through is shown as such and its money is kept safe.

## Approaches considered

1. **Pools forward dividends themselves.** Needs every protocol to integrate. Rejected: deployed Blend pools are immutable.
2. **On-chain look-through at claim time** (`pool.get_positions`). Reads today's position, not the record date's. Rejected: exploitable.
3. **Off-chain deterministic replay + on-chain Merkle root + independent attestation.** Works with existing contracts, exact for any
   record ledger, recomputable by anyone. **Chosen.** Trade-off: correctness of the root is checked by people re-running it, not by the contract.

## 2026 Stellar features used, and why

| Feature | Use |
|---|---|
| CAP-87 ML-DSA (Protocol 30) | An independent attestor signs the snapshot with ML-DSA-65; the contract verifies it before claims open. |
| CAP-84 muxed contract addresses (Protocol 30) | `claim` pays to a `MuxedAddress`, so a holder can collect straight into an exchange or custodian sub-account (`M…` or `W…`). |
| CAP-73 `trust` (Protocol 26) | A holder with no trustline for the payout asset opens it and collects in one signature. |
| CAP-67 unified events | Classic payments and contract transfers are replayed from one event stream. |
| Blend v2, OpenZeppelin Stellar Contracts 0.8 (SEP-56) | The two kinds of intermediary we see through. The vault is built with `soroban-sdk` 28, which OpenZeppelin 0.8.0 requires. |

Deliberately not used: CAP-85 fleets, x402, ZK, passkeys. None of them improves this product.

## Contract: `distributor`

Immutable, no admin. One instance serves every issuer. Amounts are `i128` in the payout token's smallest unit.

```rust
pub struct Distribution {
    pub issuer: Address, pub asset: Address, pub payout: Address,
    pub total: i128, pub record_ledger: u32,
    pub review_secs: u64,            // time between publish and first claim
    pub claim_deadline: u64,         // unix seconds; reclaim allowed after it
    pub attestor: Option<BytesN<1952>>, // ML-DSA-65 public key
    pub parent: Option<(u64, u32)>,  // set when created by resolve_held
    pub snapshot: Option<Snapshot>, pub attested: bool,
    pub paid: i128, pub cancelled: bool, pub reclaimed: bool,
}
pub struct Snapshot { pub root: BytesN<32>, pub leaf_count: u32, pub allocated: i128,
                      pub report_hash: BytesN<32>, pub opens_at: u64 }
pub struct Leaf { pub index: u32, pub holder: Address, pub amount: i128, pub held: bool }
pub enum Status { AwaitingRecord, AwaitingSnapshot, AwaitingAttestation, InReview, Open, Expired, Cancelled, Reclaimed }
```

| Function | Auth | Rule |
|---|---|---|
| `announce(issuer, asset, payout, total, record_ledger, review_secs, claim_deadline, attestor) -> u64` | issuer | `total > 0`; `record_ledger >= current`; deadline > now + review_secs. Pulls funds; the received balance delta must equal `total`. Ids start at 1. |
| `cancel(id)` | issuer | Only while the current ledger `<= record_ledger`, no snapshot, and no parent. Refunds all. |
| `publish(id, root, leaf_count, allocated, report_hash)` | issuer | Current ledger `> record_ledger`; `0 < allocated <= total`; `leaf_count > 0`; now < deadline; `now + review_secs < deadline`. May be repeated only before claims open; each publish resets `attested` and restarts the review. |
| `attest(id, signature)` | none | Verifies ML-DSA-65 over `attestation_message(id)` with context `lookthrough/v1`. Requires an attestor key and a snapshot. |
| `claim(id, leaf, proof, to: MuxedAddress, open_trustline: bool)` | leaf.holder | Status `Open`. Works for held leaves too, since only the holder can authorize. With `open_trustline`, `to` must be the holder; calls `trust` first. `to` may not be the distributor itself. |
| `push(id, leaf, proof)` | none | Same, but pays the holder directly. Rejects held leaves. Lets anyone sponsor delivery. |
| `resolve_held(id, leaf, proof) -> u64` | issuer | Marks a held leaf as spent and creates a child distribution with that amount, same asset, payout, record ledger, review time, deadline and attestor. No tokens move. Requires status `Open` and enough time left for the child's review. |
| `reclaim(id)` | issuer | After the deadline: returns `total - paid`. Once. |
| `get(id)`, `status(id)`, `count()`, `is_spent(id, index)`, `attestation_message(id)`, `leaf_hash(id, leaf)` | none | Reads. |

In the contract source, `parent` and `snapshot` are declared as a vec and a symbol-keyed map, because soroban-sdk 30.1.0 does not compile the
typed options with its test utilities. The encoding is the same, but the generated contract spec does not name those two types.

`paid` counts claims, pushes and resolved held leaves. Every payment requires `paid + amount <= allocated`.
Storage: `Distribution` persistent per id; spent flags persistent, packed 128 per `u128` word; TTL extended on every touch.
State is written before token calls.

### Hashing (must match in Rust and TypeScript)

- Leaf: `sha256(0x00 || XDR(ScVal::Vec[Symbol("LT_LEAF"), Address(contract), U64(id), U32(index), Address(holder), I128(amount), Bool(held)]))`
- Node: `sha256(0x01 || min(a,b) || max(a,b))`. An odd node is promoted unchanged. A single leaf is its own root with an empty proof.
- Attestation message: `sha256(XDR(ScVal::Vec[Symbol("LT_ATTEST"), Bytes(network_id), Address(contract), U64(id), BytesN(root), U32(leaf_count), I128(allocated), BytesN(report_hash)]))`

Shared vectors live in `fixtures/hash-vectors.json` and are asserted by both test suites.

## Contract: `vault`

A minimal SEP-56 vault built on OpenZeppelin `stellar-tokens` 0.8 that supplies its deposits to a Blend pool as non-collateral
supply (request type 0) and withdraws from it (type 1). It exists to demonstrate nesting: investor, vault, Blend, fund. Shares are a SEP-41 token.
Constructor: `(asset, pool, name, symbol)`.

## Resolver (`packages/core`)

1. **Load events** for the asset contract, from the oldest ledger the RPC node retains (or a given start) to the latest, plus every
   intermediary discovered on the way. Sources: RPC `getEvents`, or an evidence file. RPC cannot say when a contract was created, so step 5,
   not this one, proves that nothing earlier is missing. A hole inside the scanned range is an error.
2. **Replay balances** from `transfer`, `mint`, `burn`, `clawback`. Classic issuer payments appear as mint and burn.
3. **Classify** each contract holder: Blend pool (Blend's pool factory says `is_pool`), vault (its Wasm hash is on our list of reviewed,
   non-upgradeable vault code and `query_asset` equals the asset), otherwise unknown. Answering `query_asset` is not enough: a hostile contract
   could hold one unit, emit made-up share events, and block or distort everyone's result. Unknown contracts are held, never guessed at.
4. **See through.**
   Blend: replay bToken shares from `supply`, `supply_collateral`, `withdraw`, `withdraw_collateral` and user-liquidation `fill_auction`
   (auction type 0: `lot` bTokens move from the user to the filler). The pool's own token balance is split by bToken share, supply plus collateral.
   Tokens lent out are not in the pool and already count for whoever holds them, so nothing is counted twice.
   Vault: replay share-token balances. The vault's units, wherever they sit, are split by shares.
   Repeat until only accounts and unknown contracts remain. Cycles and depth over 8 become unknown.
   One owner reached by several routes is merged into one leaf; the routes are kept in the report.
5. **Reconcile.** The replay up to the latest ledger must equal live balances (`balance`, `get_positions`) and live totals (token supply,
   Blend `b_supply`). A mismatch is an error. The totals catch a holder who has not moved since before the scan began. A Stellar asset contract
   has no supply call, so that one number comes from Horizon.
   This is what shows the event history was complete. If new events arrive during the check, retry. Claimable balances and classic liquidity
   pools have no address a contract can pay, so their share is held and returns to the issuer after the deadline.
6. **Allocate** with integer arithmetic. At each split and in the final payout: floor, then give leftover units to the largest remainders,
   ties by address string ascending. Units are conserved exactly. Excluded addresses are removed before the final payout; exclusions are
   not recorded on chain, so only the CLI offers them and the issuer has to share the list with verifiers. Zero amounts are dropped.
7. **Emit** leaves sorted by holder string, `held = true` for unknown contracts, the Merkle root, and a canonical JSON report whose
   sha256 is `report_hash`.

The report deliberately contains no wall-clock time or head ledger, so every honest run is byte-identical.

**Evidence file:** the raw events and classifications behind a report. Testnet RPC keeps 7 days of events, so the evidence is what lets
someone repeat the computation later. The UI must label which source was used: "live ledger" or "archived evidence".
Archived evidence cannot be reconciled with live state, and the UI says so.

## Scenario engine

One module, used by both `npm run demo` and the web sandbox. With throwaway Friendbot accounts on testnet it: issues a regulated demo
fund (auth required, revocable, clawback) and a demo dollar; deploys a Blend pool through Blend's own factory (admin on-ice, which allows supply),
and a vault; Alice holds 500 in her wallet, Bob supplies 300 to Blend as collateral, Carol deposits 200 in the vault, which supplies Blend; 1,000 demo
dollars are announced; the snapshot is resolved, published, attested; each owner collects. Alice receives 500, Bob 300, Carol 200.
A naive payout, for comparison, sends 500 to the Blend pool.

## Web app (`apps/web`)

Static React + Vite, hash routing, no backend. Routes: `/` overview, `/distributions`, `/d/:id`, `/collect`, `/issue`, `/attest`, `/sandbox`, `/how`.

## Trust model (state it plainly in the README)

- The issuer publishes the root. The contract cannot tell whether the root is right; the review window, the attestor and public recomputation can.
- Funds can never exceed what was deposited, go to anyone without a leaf, or, once the record ledger has closed, return to the issuer before the deadline.
- The issuer can move a held leaf to a child distribution before the holding contract claims it, and then publishes who gets that amount.
  The attestor, if there is one, must sign the child too.
- An issuer that is also the attestor gives no independent assurance. The UI shows both identities.
- Unaudited, testnet only.
