import type { ScenarioResult, ScenarioStep } from "@lookthrough/core";
import { useState } from "react";
import { ErrorNotice } from "../components/Action";
import { Example, exampleNote } from "../components/Example";
import { Loading, TxLink } from "../components/bits";
import { buildBlocks } from "../components/paneModel";
import { blockName } from "../components/names";
import { Pane } from "../components/Pane";
import { formatMoney } from "../lib/amount";
import { knownNames } from "../lib/knownNames";
import { start, useSandboxRun, type Run } from "../lib/sandboxRun";
import { useWallet } from "../wallet";

/** the demo dollar has the seven decimals of every classic asset */
const DOLLAR = { decimals: 7, symbol: "DUSD" };

const PLAN: [ScenarioStep, string][] = [
  ["accounts", "Create throwaway accounts"],
  ["assets", "Issue a regulated demo fund and a demo dollar"],
  ["protocols", "Deploy a Blend lending pool and a vault"],
  ["positions", "Investors take their positions"],
  ["announce", "Announce a 1,000 dollar dividend"],
  ["resolve", "Look through the pool and the vault"],
  ["publish", "Publish the snapshot"],
  ["attest", "Independent attestor signs with ML-DSA-65"],
  ["collect", "Owners collect"],
  ["verify", "Read the balances from chain"],
];

export default function Sandbox() {
  const run = useSandboxRun();
  const started = run.running || Object.keys(run.steps).length > 0;
  return (
    <>
      <h1>See a payout happen on testnet</h1>
      <p>
        Your browser creates throwaway accounts, a fund, a Blend pool and a vault, pays a 1,000 dollar dividend and lets each owner collect. Every step
        is a real testnet transaction. No wallet is needed, and it takes about 80 seconds. Keep this tab open.
      </p>
      <p>
        Alice holds 500 fund shares in a wallet. Bob lends 300 to a Blend pool. Carol puts 200 in a vault, which lends them to the same pool.
      </p>
      <div className="actions">
        <button type="button" className="button" disabled={run.running} onClick={() => void start()}>
          {run.running ? "Running" : started ? "Run again" : "Run it live on testnet"}
        </button>
      </div>
      {run.error !== undefined && (
        <ErrorNotice error={run.error} title="The run stopped; run it again to start fresh" />
      )}

      <div className="sandbox">
        <Steps run={run} />
        <div>
          {run.preview ? (
            <section aria-labelledby="who">
              <h2 id="who">Who the payout reaches</h2>
              <Pane snapshot={run.preview.snapshot} amounts={run.preview.amounts} currency={DOLLAR} names={knownNames()} autoOpen={run.result !== undefined} />
            </section>
          ) : (
            <section aria-label="Example of the result">
              <p className="quiet">{exampleNote} Your run replaces this with its own result.</p>
              <Example />
            </section>
          )}
          {run.result && run.preview && <Outcome result={run.result} amounts={run.preview.amounts} />}
          {run.result && run.people && <Continue result={run.result} people={run.people} />}
        </div>
      </div>
    </>
  );
}

function Steps({ run }: { run: Run }) {
  return (
    <ol className="steps" aria-live="polite">
      {PLAN.map(([id, title]) => {
        const event = run.steps[id];
        return (
          <li key={id} data-state={event?.status ?? "pending"}>
            <h3>{title}</h3>
            {event?.status === "running" && <Loading>{event.detail}</Loading>}
            {event?.status === "error" && (
              <p>
                <strong>Failed.</strong> {event.detail}
              </p>
            )}
            {event?.status === "done" && (
              <p>
                <strong>Done.</strong> {event.txHash && <TxLink hash={event.txHash} />}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** What the ledger's holders would have been paid, next to what each owner really received. */
function Outcome({ result, amounts }: { result: ScenarioResult; amounts: Map<string, bigint> }) {
  const names = knownNames();
  const naive = buildBlocks(result.snapshot, amounts);
  return (
    <section aria-labelledby="outcome">
      <h2 id="outcome">What each person received</h2>
      <div className="scroll">
        <table className="stack">
          <caption>With Lookthrough, read from chain</caption>
          <thead>
            <tr>
              <th scope="col">Owner</th>
              <th scope="col">Payment</th>
              <th scope="col" className="num">
                Received
              </th>
            </tr>
          </thead>
          <tbody>
            {result.collected.map((c) => (
              <tr key={c.name}>
                <th scope="row">{c.name}</th>
                <td>
                  <TxLink hash={c.txHash}>{c.method === "push" ? "Pushed by a sponsor" : c.method === "claim" ? "Claimed" : "Claimed to a sub-account"}</TxLink>
                </td>
                <td className="num">{formatMoney(c.amount, DOLLAR)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="scroll">
        <table>
          <caption>A payout to whoever the ledger shows</caption>
          <thead>
            <tr>
              <th scope="col">Holder</th>
              <th scope="col" className="num">
                Would receive
              </th>
            </tr>
          </thead>
          <tbody>
            {naive.map((block) => (
              <tr key={block.key}>
                <th scope="row">{blockName(block, names)}</th>
                <td className="num">{formatMoney(block.amount, DOLLAR)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        <a className="button-quiet" href={`#/d/${result.distributionId}`}>
          Open payout {String(result.distributionId)}
        </a>
      </p>
    </section>
  );
}

/** The run's accounts are throwaway, so the visitor can take one over and use the rest of the site with it. */
function Continue({ result, people }: { result: ScenarioResult; people: NonNullable<Run["people"]> }) {
  const { useSecret } = useWallet();
  const [as, setAs] = useState("");
  const bank = people.find((p) => p.name === "the dollar bank");
  return (
    <section aria-labelledby="continue">
      <h2 id="continue">Continue as one of them</h2>
      <p>These are throwaway testnet accounts, kept only in this tab. Take one over to use the other pages as that person.</p>
      <div className="actions">
        {people
          .filter((p) => p !== bank)
          .map((p) => (
            <button key={p.name} type="button" className="button-quiet" onClick={() => void useSecret(p.secret).then(() => setAs(p.name))}>
              Continue as {p.name}
            </button>
          ))}
      </div>
      {as && (
        <p role="status">
          You are now {as}.{" "}
          {as === "the issuer" ? (
            <a href={`#/d/${result.distributionId}`}>Open the payout you issued</a>
          ) : (
            <a href="#/collect">See what {as} has collected</a>
          )}
          .
        </p>
      )}
      {bank && (
        <p>
          {/* the bank issues the demo dollar, so it always has enough for another payout */}
          <a href={`#/issue?asset=${result.asset}&payout=${result.payout}`} onClick={() => void useSecret(bank.secret)}>
            Fund another payout for this fund
          </a>
          , signing as the demo dollar's bank.
        </p>
      )}
    </section>
  );
}
