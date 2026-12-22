export default function How() {
  return (
    <>
      <h1>How a payout finds its owners</h1>
      <p>
        When a fund share is supplied to a lending pool or a vault, the ledger shows the contract as the holder. A dividend paid to holders would go to
        that contract. Lookthrough works out who is behind it and lets each of them collect.
      </p>

      <section>
        <h2>The mechanism</h2>
        <ol className="steps">
          <li>
            <h3>The issuer funds the payout</h3>
            <p>
              The money moves into the distributor contract and a record ledger is named. A ledger is Stellar's block, closed about every five seconds.
              The record ledger is the moment whose holdings count.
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
          The contract does enforce this: it never pays out more than was deposited, never pays anyone who is not on the list, and never returns funds to
          the issuer before the claim deadline. It has no admin and cannot be upgraded.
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
