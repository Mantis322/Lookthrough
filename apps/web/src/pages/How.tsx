export default function How() {
  return (
    <>
      <h1>How a payout finds its owners</h1>
      <p>
        When a fund share is supplied to a lending pool or a vault, the ledger shows the contract as the holder. A dividend paid to holders would go to
        that contract. Lookthrough works out who is behind it and lets each of them collect.
      </p>

      <section aria-labelledby="basics">
        <h2 id="basics">The basics</h2>
        <dl className="facts">
          <dt>Fund share</dt>
          <dd>A part of a fund that many people pay into. When the fund earns, it pays its owners. That payment is a dividend.</dd>
          <dt>Ledger</dt>
          <dd>Stellar's public record of who holds what. Anyone can read it. A new page of it closes about every five seconds.</dd>
          <dt>Lending pool</dt>
          <dd>A shared pot. People put in what they own and borrowers pay interest to use it. Blend runs such pools on Stellar. It is made by another team, not by us.</dd>
          <dt>Vault</dt>
          <dd>A program that takes deposits and puts them to work for the depositors, for example in a lending pool.</dd>
          <dt>Contract</dt>
          <dd>A program on Stellar that holds money and follows fixed rules. Ours has no admin and cannot be changed.</dd>
          <dt>Wallet</dt>
          <dd>An app that holds your keys and signs for you. You need one to collect, but not to look.</dd>
        </dl>
      </section>

      <section aria-labelledby="money">
        <h2 id="money">Where the money goes</h2>
        <p>
          Investors never deposit money into Lookthrough. They buy shares from the fund, keep them or lend them, and come here only to collect.
        </p>
        <p>
          The fund is the one that pays in. It deposits the dividend it wants to pay out, and after the deadline it can take back whatever nobody
          collected.
        </p>
      </section>

      <section aria-labelledby="run-fund">
        <h2 id="run-fund">If you run a fund</h2>
        <ol className="steps">
          <li>
            <h3>Connect the wallet you pay from</h3>
            <p>
              Use Connect at the top right. There is no sign-up. The account that funds a payout is the only one that can publish or cancel it.
            </p>
          </li>
          <li>
            <h3>Fill in the payout</h3>
            <p>
              On the <a href="#/issue">Issue page</a>, name your fund token, the token you pay in, the total and the moment owners are counted. You do not upload a list of
              people.
            </p>
          </li>
          <li>
            <h3>Fund it</h3>
            <p>
              The money moves into the contract. You can cancel and take it back until the record ledger closes.
            </p>
          </li>
          <li>
            <h3>Check the owners and publish</h3>
            <p>
              After the record ledger, the page shows who is behind each pool and vault. Publish the list when it looks right. If you named an attestor, they
              sign it next.
            </p>
          </li>
          <li>
            <h3>Tell the owners, then take back what is left</h3>
            <p>
              Copy the link for owners from the payout page and send it to them. They collect after the review time. After the claim deadline you can reclaim
              whatever nobody collected.
            </p>
          </li>
        </ol>
      </section>

      <section aria-labelledby="own-shares">
        <h2 id="own-shares">If you own fund shares</h2>
        <ol className="steps">
          <li>
            <h3>Keep or lend your shares</h3>
            <p>
              Hold them in your wallet, or put them into a Blend pool or a vault we can read. You do not register anywhere and you do not pay in.
            </p>
          </li>
          <li>
            <h3>Look up your address</h3>
            <p>
              On the <a href="#/collect">Collect page</a>, connect your wallet or paste an address. It lists the recent payouts that owe you something.
            </p>
          </li>
          <li>
            <h3>Collect</h3>
            <p>
              Sign once and the money arrives in your wallet. Your shares stay where they are. If you do nothing until the claim deadline, the fund can take the
              money back.
            </p>
          </li>
        </ol>
      </section>

      <section>
        <h2>The mechanism</h2>
        <ol className="steps">
          <li>
            <h3>The issuer funds the payout</h3>
            <p>
              The money moves into the distributor contract and a record ledger is named: the moment whose holdings count.
            </p>
          </li>
          <li>
            <h3>The holdings are replayed</h3>
            <p>
              Every transfer, mint, burn and clawback of the fund token is added up to the record ledger. Where a Blend pool or a reviewed vault holds
              units, its own deposit events show whose they are. This repeats until only accounts and unknown contracts remain.
            </p>
          </li>
          <li>
            <h3>The result is published</h3>
            <p>
              The issuer publishes one fingerprint of the whole list (a Merkle root) and a hash of the report. A review time starts. If an attestor was
              named, they must recompute the list and sign it with a post-quantum ML-DSA key before anyone can collect.
            </p>
          </li>
          <li>
            <h3>Owners collect</h3>
            <p>Each owner proves their line of the list and is paid. They can open a trustline in the same signature, or send to an exchange sub-account.</p>
          </li>
        </ol>
      </section>

      <section>
        <h2>Who you have to trust</h2>
        <p>
          The issuer publishes the list. The contract cannot tell whether the list is right. The review time, the attestor and anyone who recomputes it
          can. If the issuer is also the attestor, the signature adds no independent assurance, so both identities are shown on every payout.
        </p>
        <p>
          The contract does enforce this: it never pays out more than was deposited, never pays anyone who is not on the list, and once
          the record ledger has closed, never returns funds to the issuer before the claim deadline. Until then the issuer can cancel. It has no admin and
          cannot be upgraded.
        </p>
      </section>

      <section>
        <h2>Limits</h2>
        <ul>
          <li>Testnet only and unaudited.</li>
          <li>
            A contract Lookthrough cannot see through is never guessed at. Its share is held. The issuer can later move it to a follow-up payout once it
            knows the owners.
          </li>
          <li>Claimable balances and classic liquidity pools cannot be paid by a contract, so their share is held and returns after the deadline.</li>
          <li>
            Testnet servers keep about seven days of events. After that a payout can only be recomputed from the archived evidence file, which cannot be
            compared with live balances.
          </li>
          <li>No tax withholding, identity checks, price feeds or custody.</li>
        </ul>
      </section>
    </>
  );
}
