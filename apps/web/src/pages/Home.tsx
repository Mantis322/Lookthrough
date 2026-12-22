import { Example, exampleNote } from "../components/Example";
import { FeaturedTransactions } from "../components/FeaturedTransactions";
import { Pane } from "../components/Pane";
import { featured } from "../lib/featured";
import { knownNames } from "../lib/knownNames";

const audiences = [
  ["Issuers and transfer agents", "Pay a dividend that arrives with owners, including those behind a pool or a vault.", "issue", "Fund a payout"],
  ["Investors in DeFi", "Collect your share of a fund you lent or deposited, without withdrawing it first.", "collect", "Collect"],
  ["Attestors and auditors", "Recompute any payout from ledger events and compare it with what was published.", "distributions", "Check a payout"],
] as const;

function Hero() {
  const intro = (
    <>
      <h1>Dividends that reach the owners, not the pool</h1>
      <p>
        When fund shares sit in a lending pool or a vault, the ledger lists the contract as the holder. Lookthrough finds the people behind it and pays
        them.
      </p>
      <div className="actions">
        <a className="button" href="#/sandbox">
          Run it live on testnet
        </a>
        {featured && (
          <a className="button-quiet" href={`#/d/${featured.id}`}>
            Open this payout
          </a>
        )}
      </div>
      {featured ? (
        <>
          <p className="quiet">Shown: testnet payout {String(featured.id)}, drawn from its saved report.</p>
          <FeaturedTransactions />
        </>
      ) : (
        <p className="quiet">{exampleNote}</p>
      )}
    </>
  );
  if (!featured) return <Example intro={intro} />;
  // the featured payout is a scenario run, so it is paid in the seven-decimal demo dollar
  return (
    <Pane snapshot={featured.snapshot} amounts={featured.amounts} currency={{ decimals: 7, symbol: "DUSD" }} names={knownNames()} intro={intro} />
  );
}

export function Home() {
  return (
    <>
      <section aria-label="One payout, seen through">
        <Hero />
      </section>

      <section aria-labelledby="bob">
        <h2 id="bob">Why Bob gets nothing today</h2>
        <div className="columns">
          <div>
            <h3>Bob lends his fund shares</h3>
            <p>
              Bob owns 300 shares of a fund, and the fund pays its owners a dividend when it earns. To earn interest too, he puts his shares into Blend,
              a lending app on Stellar where people pool what they own and borrowers pay to use it.
            </p>
          </div>
          <div>
            <h3>His name disappears</h3>
            <p>
              The ledger, Stellar's public record of who holds what, no longer says Bob. It says Blend pool. On dividend day the money goes to the pool,
              a program that does not know it is Bob's.
            </p>
          </div>
          <div>
            <h3>Lookthrough finds him</h3>
            <p>
              It is like a letter that names the building but not the flat. Lookthrough works out who lives there and delivers to the right door. Bob's
              shares stay in the pool and keep earning.
            </p>
          </div>
        </div>
        <p>
          <a href="#/how">New to funds, pools and vaults? Start with the basics</a>
        </p>
      </section>

      <section aria-labelledby="works">
        <h2 id="works">From funding to payment</h2>
        <ol className="steps columns">
          <li>
            <h3>Record</h3>
            <p>The issuer funds the payout and names a record ledger, the moment whose holdings count.</p>
          </li>
          <li>
            <h3>Look through</h3>
            <p>Lookthrough replays the ledger's events and opens every Blend pool and vault it can prove, down to the people behind them.</p>
          </li>
          <li>
            <h3>Collect</h3>
            <p>Each owner collects their own share, even if the ledger only ever showed a contract.</p>
          </li>
        </ol>
      </section>

      <section aria-labelledby="who">
        <h2 id="who">Who uses Lookthrough</h2>
        <ul className="audiences">
          {audiences.map(([who, what, path, action]) => (
            <li key={path}>
              <h3>{who}</h3>
              <p>{what}</p>
              <a href={`#/${path}`}>{action}</a>
            </li>
          ))}
        </ul>
        <p>
          <a href="#/how">Step by step for funds and owners</a>
        </p>
      </section>

      <section aria-labelledby="check">
        <h2 id="check">Check any payout yourself</h2>
        <p>
          Every payout page has a button that redoes the whole computation in your browser and compares it with what is on the contract. An independent
          attestor can require the same before any money moves. Read <a href="#/how">who you have to trust</a>.
        </p>
      </section>
    </>
  );
}
