<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Lookthrough: dividends that reach the owners, not the pool. The ledger shows Alice with 500 and a Blend pool with 500. Behind the pool are Bob with 300 and, through a vault, Carol with 200.">
</p>

**[Open the live site](https://lookthrough-xi.vercel.app)** or [watch a payout happen in the sandbox](https://lookthrough-xi.vercel.app/#/sandbox). It runs on Stellar testnet and needs no wallet.

When fund shares sit in a lending pool or a vault, the Stellar ledger lists the contract as the holder. A dividend paid "to holders" goes to that
contract, and the people who own the shares get nothing.

Lookthrough finds the owners behind Blend pools and vaults at a chosen moment, and lets each of them collect their share from one on-chain payout.
Anyone can recompute the list of owners and compare it with the contract.

![The home page with the pane open: a Blend pool holding 500 opens into 300 for its lender and 200 for a depositor behind a vault](docs/images/pane.png)

## In plain words

**Bob owns 300 shares of a fund.** A fund pools many people's money and invests it. When it earns, it pays its owners. That payment is a dividend.

**Bob lends his shares out.** He puts them into [Blend](https://www.blend.capital), a lending app on Stellar made by another team. People put what they
own into a shared pool, borrowers pay interest to use it, and Bob earns part of that interest.

**Now his name is gone.** Stellar's ledger, the public record of who holds what, no longer says "Bob: 300". It says "Blend pool: 300". On dividend day
the money goes to the pool. The pool is a program that does not know the money is Bob's, so Bob gets nothing.

It is like a letter that names the building but not the flat. Lookthrough finds out who lives there and delivers to the right door:

1. The fund puts the whole dividend into our contract, a program on Stellar that holds the money and follows fixed rules.
2. Lookthrough reads the pool's records and works out that 300 of its shares are Bob's.
3. The fund publishes the list of owners. Anyone can redo the calculation and check it.
4. Bob opens the site, connects his wallet and collects his money. His shares stay in the pool and keep earning.

**Investors never deposit money into Lookthrough.** They buy shares from the fund and come here only to collect. The fund is the one that pays in, and
after a deadline it can take back whatever nobody collected.

## Try it

You need Node 22.12 or newer and internet access. No keys, wallet or configuration.

```
npm ci
npm run demo
```

In about 80 seconds this makes throwaway testnet accounts, issues a demo fund and a demo dollar, opens a pool through Blend's own factory, takes three
positions and pays a 1,000 dollar dividend. Every step is a real testnet transaction. It ends with who was paid:

| | Position | Paid to the ledger's holders | Paid with Lookthrough |
|---|---|--:|--:|
| Alice | 500 in a wallet | 500 | 500 |
| Bob | 300 lent to the Blend pool | 0 | 300 |
| Carol | 200 in a vault that lends to the same pool | 0 | 200 |
| The Blend pool | holds Bob's and Carol's 500 | 500, stuck | 0 |

To do the same in the browser, open the [sandbox](https://lookthrough-xi.vercel.app/#/sandbox). When the run ends you can carry on as the issuer, Alice, Bob or Carol, with no
wallet installed. To run the web app on your own machine:

```
npm run build -w @lookthrough/core
npm run dev
```

## How to use it

There is no sign-up. You connect a Stellar wallet set to testnet, or let the site make a throwaway test account.

**If you run a fund**

1. Connect the wallet you pay from and open **Issue**.
2. Name your fund token, the token you pay in, the total, and the moment owners are counted. You do not upload a list of people.
3. Fund the payout. The money moves into the contract. You can cancel until the record ledger closes.
4. Check the owners the site found behind each pool and vault, then publish the list. If you named an attestor, they sign it next.
5. Send owners the link from the payout page, and download the list as a CSV file for your records.
6. After the claim deadline, reclaim whatever nobody collected.

**If you own fund shares**

1. Keep your shares in your wallet, or lend them through a Blend pool or a vault Lookthrough can read. You do not register and you do not pay in.
2. Open **Collect** and connect your wallet, or paste an address to look only. It lists the recent payouts that owe you something.
3. Collect with one signature. Your shares stay where they are. Do it before the claim deadline, or the fund can take the money back.

Anyone can pay a fund's owners, with their own money. So every payout page says whether the account that paid in also issued the fund token. That
identifies the account, not the company behind it.

## Contracts on testnet

| Contract | Address | Whose |
|---|---|---|
| **Distributor** | [`CDUHK2MQ4AJ33KPKAOA4YCBAO74IVMZLNLKH5QGRMPUVNXCH64VLDIPU`](https://stellar.expert/explorer/testnet/contract/CDUHK2MQ4AJ33KPKAOA4YCBAO74IVMZLNLKH5QGRMPUVNXCH64VLDIPU) | Ours. Holds and pays every payout |
| Vault in payout 1 | [`CC5QUI7GHRGNZVLEDAB5A7TOJVXVUQDW2YNQ62VAYA4DYQFG3EIA24AP`](https://stellar.expert/explorer/testnet/contract/CC5QUI7GHRGNZVLEDAB5A7TOJVXVUQDW2YNQ62VAYA4DYQFG3EIA24AP) | Ours. Lends to the pool below |
| Blend pool in payout 1 | [`CCVTVGCDO6QPFSBSO4M47AV6GKY2ZUXYNLVVI7EZXTPWYPEERT2SE3CP`](https://stellar.expert/explorer/testnet/contract/CCVTVGCDO6QPFSBSO4M47AV6GKY2ZUXYNLVVI7EZXTPWYPEERT2SE3CP) | Blend's code, opened by our demo |
| Fund token in payout 1 | [`CBMLMRPTDMJQXVMV4DQHZLE46QWLF5R5Z4LBS4P2RWH4PB4WV2JDHFAD`](https://stellar.expert/explorer/testnet/contract/CBMLMRPTDMJQXVMV4DQHZLE46QWLF5R5Z4LBS4P2RWH4PB4WV2JDHFAD) | Demo asset |
| DUSD, paid out in payout 1 | [`CCUWKJN7RBHJC7FWQBXU5ZFTCOWC22YFSDSE5JGA37DCIW3L4UVGRQEG`](https://stellar.expert/explorer/testnet/contract/CCUWKJN7RBHJC7FWQBXU5ZFTCOWC22YFSDSE5JGA37DCIW3L4UVGRQEG) | Demo asset |
| Blend pool factory | [`CDV6RX4CGPCOKGTBFS52V3LMWQGZN3LCQTXF5RVPOOCG4XVMHXQ4NTF6`](https://stellar.expert/explorer/testnet/contract/CDV6RX4CGPCOKGTBFS52V3LMWQGZN3LCQTXF5RVPOOCG4XVMHXQ4NTF6) | Blend's |

The distributor was deployed in [`c5d49095…`](https://stellar.expert/explorer/testnet/tx/c5d49095402efe72d1ed1dbb83420a06a281d96da75d56453a804eb0ff713434). Every demo run opens its own pool, vault and
tokens. The code hashes are in [`deployments/testnet.json`](deployments/testnet.json).

## Check it yourself

This rebuilds payout 1 from ledger events and compares the result with the contract:

```
npm run verify -- 1
```

| Payout 1, step by step | |
|---|---|
| Payout 1 funded | [`bbfc7eba…`](https://stellar.expert/explorer/testnet/tx/bbfc7eba9435b11e78733b6665ddc9ad11736b5a61b7edd464ea0297786effee) |
| List of owners published | [`69fbee4a…`](https://stellar.expert/explorer/testnet/tx/69fbee4a5fe591af8925b8586e5184d2bee7501ce6b3881e8a039ec414afbc76) |
| Attestor's post-quantum signature verified by the contract | [`0691fe2d…`](https://stellar.expert/explorer/testnet/tx/0691fe2dac92139899fa34f8abddbbe86f27d8db5ba74d9a26f0ed7336b7d41f) |
| Alice opens a trustline and collects 500 with one signature | [`083a9756…`](https://stellar.expert/explorer/testnet/tx/083a9756c0eed6876ca786e1eca8492bc6cec50d845694f321220076d7c92494) |
| Bob's 300 is delivered by someone else, who pays the fee | [`e51b33ab…`](https://stellar.expert/explorer/testnet/tx/e51b33ab4cecc18865420f8ce2cc252f3e34d600c5bfaa0d5f70736e886146ca) |
| Carol collects 200 into a sub-account | [`283a24fc…`](https://stellar.expert/explorer/testnet/tx/283a24fcbb5fecd61cfe2b9530c6ca32e92627d7cdda162a01f0748409af553d) |

Testnet servers forget events after about 7 days. From then on the command uses the [evidence file](deployments/evidence) saved in this repository and
says so. That file still shows that the list follows from the events, but it can no longer be compared with live balances.

A [script](scripts/archive-evidence.sh) run by cron saves the evidence of new payouts to the `evidence` branch every six hours, so owners can still collect
in the site after the events are gone. The site uses such a file only if it reproduces exactly what the contract holds.

## How it works

1. **Fund.** The issuer locks the payout in the distributor contract and names a record ledger, the moment whose holdings count.
2. **Look through.** Lookthrough replays the fund token's events up to that ledger. Where a Blend pool or a reviewed vault holds shares, it replays that
   contract's events too, up to 8 levels deep. It then compares the replay with live balances and total supply, and gives no answer if anything differs.
3. **Publish and attest.** The issuer publishes one fingerprint of the list (a Merkle root) and the hash of a report anyone can reproduce. If an
   attestor was named, nobody can collect until the contract has verified their signature.
4. **Collect.** Each owner proves their line and is paid, or anyone delivers it to them. After the deadline the issuer can take back what is left.

If Lookthrough cannot see through a contract, it does not guess. That share is held: the contract can claim it, or the issuer can pay the owners in a
follow-up payout once they are known.

The hashing, status rules and trust model are in [docs/architecture.md](docs/architecture.md).

### New in Stellar, used here

| Feature | What it does in Lookthrough |
|---|---|
| ML-DSA-65 verification (CAP-87, Protocol 30) | The contract checks the attestor's post-quantum signature |
| Muxed contract addresses (CAP-84, Protocol 30) | Owners collect straight into an exchange or custodian sub-account |
| `trust` on asset contracts (CAP-73, Protocol 26) | Owners open a trustline and collect in one signature |
| Unified asset events (CAP-67) | Classic payments and contract transfers arrive as one stream to replay |

## Who it is for

- **Fund issuers and transfer agents** pay one amount to one contract instead of chasing every pool and vault.
- **Investors** can lend or deposit fund shares without giving up the income.
- **Attestors and auditors** recompute a payout and sign it before any money moves.

RedStone counted $3.56B of real-world assets on Stellar on October 16, 2026, and only $4.2M of it, about 0.1%, was posted as lending collateral
([source](https://www.redstone.finance/research/next-phase-rwa-stellar-2026/)). Losing the dividend is one reason not to lend a fund share. On other
networks the issuer Reality works with Merkl on the same problem ([source](https://www.bernama.com/en/press/news.php?id=2632204)). We looked for an
equivalent on Stellar and did not find one.

## What it does not do

- **It runs on testnet only and is unaudited.** Do not use it with money that matters.
- **The contract cannot tell whether a published list is right.** The review time, the attestor and anyone who recomputes it can. An issuer who is also
  the attestor adds no assurance. The contract does make sure that a payout never exceeds its deposit, that only listed owners are paid, and that
  once the record ledger has closed, nothing returns to the issuer before the deadline. Until then the issuer can cancel.
- **A follow-up payout is the issuer's word.** The issuer supplies that list; it is not computed from the ledger. The issuer can also move a held share
  before the contract holding it claims it. If the payout has an attestor, they have to sign the follow-up too.
- **It sees through Blend v2 pools and one reviewed vault build.** Shares in other lending markets, other vaults and classic liquidity pools are held.
- **It needs the full event history.** A fund with events older than the server keeps, about 7 days on testnet, needs an archive or an indexer. That is
  not built.
- **The total supply of a Stellar asset comes from Horizon**, because asset contracts do not expose it.
- **The fund, the dollar and the people in the demo are made up.** The transactions, Blend's pool code and its factory are real. The demo pool is in
  Blend's "on ice" status, which allows deposits but no borrowing.
- Tax withholding, identity checks, price feeds and custody are not included.

## Development

The contracts need stable Rust with the `wasm32v1-none` target, and Stellar CLI 30 to deploy. No environment variables are needed, except
`LOOKTHROUGH_SECRET` for `lookthrough attest`: the secret key of the testnet account that pays its fee.

```
npm run typecheck
npm test
npm run build
cargo test --workspace
```

`npm run deploy` puts a new distributor on testnet. How the pieces fit together is in [docs/architecture.md](docs/architecture.md).

Everything here was written during the hackathon with AI assistance (Claude).
Licensed under [Apache-2.0](LICENSE).
