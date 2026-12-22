# Web design direction

**Subject:** a shareholder register, and what is hidden behind some of its lines.
**Audience:** fund operations people, investors, hackathon judges. **Job of the site:** show in ten seconds that a pool is hiding owners, then prove it live.

## The one memorable thing: the pane

A partition chart of one payout. Bar heights are proportional to money.
Left column: what the ledger shows (Alice 500, Blend pool 500). A glass pane covers what is behind the pool. Drag the pane, or press
"Look through", and the pool's block opens into its owners (Bob 300, vault 200), then the vault opens into Carol 200.
Under it, two totals change as it moves: "Reaches owners: $500" becomes "$1,000"; "Stuck in contracts: $500" becomes "$0".
The same component renders real distributions on `/d/:id`. It is the hero; everything around it stays quiet.
Keyboard: a real range input. Screen readers and small screens: a nested list or table with the same data. Reduced motion: no animation.

## Tokens

| Token | Light | Dark |
|---|---|---|
| paper | `#EEF3F1` | `#10231F` |
| surface | `#FBFDFC` | `#17302B` |
| ink | `#14302B` | `#E8F1EE` |
| muted | `#4C635E` | `#A3BAB4` |
| line | `#C9D6D2` | `#2C4A43` |
| action (plum) | `#8A1F63` on it `#FFFFFF` | `#F08FC6` on it `#10231F` |
| wallet | `#0B8F70` | `#17A07D` |
| lending pool | `#4A63D3` | `#5F82EA` |
| vault | `#C9790A` | `#C07C1C` |
| held | `#6E7B78` + diagonal hatch | `#8FA39E` + diagonal hatch |

Entity colors never carry text and never change meaning. Every colored mark has a written label. Plum is only for actions and focus.
Success and error states use an icon and words.

**Type:** Archivo variable, one family, self-hosted via `@fontsource-variable/archivo` (the build with the width axis). Width carries the
personality: headlines at width 118 to 125, weight 620, tight leading; body width 100, weight 400; figures use `font-variant-numeric: tabular-nums`.
Addresses and hashes are in the same family with tabular figures, shortened in the middle, with a copy button. No monospace except code samples.

**Layout:** left aligned, 12 columns, max width 1200 px, text max 68 characters. Register-like rows for lists, not card grids.
Radius: 2 px on chart blocks, 6 px on controls, none on page sections. No drop shadows; depth comes only from the pane.

## Avoid

All-caps eyebrows, middle-dot meta strings, arrows on buttons, gradient washes, identical card grids, one highlighted word in a headline,
stat-tile rows, emoji, fade-up on scroll, crypto clichés (glow, coins, orbits).

## Voice

Plain and exact. "Blend pool holds 500 units for 2 owners." Buttons name the act: "Fund payout", "Publish snapshot", "Collect $300.00".
Say "payout", "record ledger", "owner", "held". Explain "record ledger" on first use.
Errors say what happened and what to do next. Testnet and "unaudited" are stated once, in the footer and on signing screens.

## Pages

- `/` Hero sentence: "Dividends that reach the owners, not the pool." Pane with the featured testnet payout. Then: how it works in three real steps
  (record, look through, collect), how to check us (recompute, attestor), and one call to action: "Run it live on testnet" leading to the sandbox.
- `/distributions` register of all payouts on the contract with status.
- `/d/:id` pane, status with what happens next, owners table with routes, "Recompute this snapshot" (runs the resolver in the browser and compares roots,
  naming the source: live ledger or archived evidence), attestation details, transactions, held items.
- `/collect` connect a wallet, or paste an address to look only; lists what that address can collect. Options: open trustline, pay to another address.
- `/issue` steps: fund, wait for the record ledger, resolve and review, publish. Resumable from chain state.
- `/attest` create a key file, or load one; recompute first, sign only if the roots match.
- `/sandbox` runs the full scenario with throwaway testnet accounts, each step with its transaction link and the pane filling in as it goes.
- `/how` the mechanism, trust model, limits.
