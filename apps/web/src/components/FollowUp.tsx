import { buildFollowUpReport, parsePayoutList, type Distribution, type DistributionStatus, type Report } from "@lookthrough/core";
import { useState } from "react";
import { formatMoney, formatUnits, type Currency } from "../lib/amount";
import { client, testnet } from "../lib/chain";
import { followUpLists, type PayoutList } from "../lib/distribution";
import { describeError } from "../lib/errors";
import { download } from "../lib/keys";
import { useAsync } from "../lib/useAsync";
import { useWallet } from "../wallet";
import { Action } from "./Action";
import { Address } from "./bits";
import { Claim } from "./Claim";
import { LeafState } from "./LeafState";
import { FromTheIssuer, ReportFile } from "./ReportFile";

interface Props {
  distribution: Distribution;
  status: DistributionStatus;
  money: Currency;
  onDone(): void;
}

/** A follow-up payout: the issuer writes its list, everyone else opens the published report file. */
export function FollowUp({ distribution: d, status, money, onDone }: Props) {
  const { signer } = useWallet();
  const [list, setList] = useState<PayoutList | undefined>(() => followUpLists.get(`${d.id}`));
  const writable = signer?.address === d.issuer && ["AwaitingSnapshot", "AwaitingAttestation", "InReview"].includes(status) && d.paid === 0n;
  const spent = useAsync(
    async () => list && client().spent(d.id, list.leaves.map((l) => l.index)),
    `follow ${d.id} ${list?.leaves.length} ${d.paid}`,
  );
  const mine = list?.leaves.findIndex((l) => l.holder === signer?.address) ?? -1;

  return (
    <section aria-labelledby="list">
      <h2 id="list">Who this follow-up pays</h2>
      <FromTheIssuer />
      {writable && <Editor distribution={d} money={money} onList={setList} onDone={onDone} />}
      {d.snapshot ? (
        <ReportFile distribution={d} onOpen={setList} />
      ) : (
        !writable && <p className="quiet">The issuer has not published the list yet.</p>
      )}
      {list && d.snapshot && (
        <>
          <div className="scroll">
            <table className="stack">
              <thead>
                <tr>
                  <th scope="col">Owner</th>
                  <th scope="col">Collected</th>
                  <th scope="col" className="num">
                    Payout
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.leaves.map((leaf) => (
                  <tr key={leaf.index}>
                    <th scope="row">
                      <Address value={leaf.holder} />
                    </th>
                    <td data-label="Collected: ">
                      {spent.data ? (
                        <LeafState
                          distribution={d}
                          status={status}
                          leaf={leaf}
                          proof={list.tree.proofs[leaf.index]!}
                          spent={spent.data.has(leaf.index)}
                          onDone={onDone}
                        />
                      ) : (
                        "Checking"
                      )}
                    </td>
                    <td className="num" data-label="Payout: ">
                      {formatMoney(leaf.amount, money)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {status === "Open" && mine >= 0 && spent.data && !spent.data.has(mine) && (
            <Claim distribution={d} money={money} list={list} index={mine} onDone={onDone} />
          )}
        </>
      )}
    </section>
  );
}

function Editor({ distribution: d, money, onList, onDone }: { distribution: Distribution; money: Currency; onList(l: PayoutList): void; onDone(): void }) {
  const { signer } = useWallet();
  const [text, setText] = useState("");
  // the file is the only copy of the list, so publishing waits until it was saved
  const [saved, setSaved] = useState<string>();

  let remaining = d.total;
  let report: Report | undefined;
  let problem = "";
  if (text.trim()) {
    try {
      const entries = parsePayoutList(text, money.decimals);
      remaining -= entries.reduce((sum, e) => sum + e.amount, 0n);
      if (remaining === 0n) report = buildFollowUpReport({ config: testnet, distribution: d, entries });
    } catch (e) {
      problem = describeError(e);
    }
  }

  return (
    <>
      <div className="field">
        <label htmlFor="entries">Your list, one "address, amount" per line</label>
        <textarea id="entries" rows={5} value={text} spellCheck={false} aria-describedby="entries-left" onChange={(e) => setText(e.target.value)} />
        <span className="hint" id="entries-left" role="status">
          {problem ||
            (remaining === 0n
              ? "The list adds up to the total."
              : remaining > 0n
                ? `${formatUnits(remaining, money.decimals)} ${money.symbol} still to assign.`
                : `${formatUnits(-remaining, money.decimals)} ${money.symbol} too much.`)}
        </span>
      </div>
      {report && (
        <>
          <h3>Review before publishing</h3>
          <ul>
            {report.leaves.map((l) => (
              <li key={l.index}>
                <Address value={l.holder} keep={8} /> receives {formatMoney(l.amount, money)}
              </li>
            ))}
          </ul>
          <p>Download the report first and give it to the owners and the attestor. Without it nobody can collect, and it cannot be rebuilt from the ledger.</p>
          <div className="actions">
            <button
              type="button"
              className="button"
              onClick={() => {
                download(`${d.id}.report.json`, report.report);
                setSaved(report.report);
              }}
            >
              Download report
            </button>
          </div>
          <Action
            label={d.snapshot ? "Publish list again" : "Publish list"}
            warning="These people will be paid. Nobody can check your choice against the ledger."
            run={async () => {
              const ready = report;
              const sent = await client(signer).publish(d.id, {
                root: ready.tree.root,
                leafCount: ready.leaves.length,
                allocated: ready.allocated,
                reportHash: ready.reportHash,
              });
              followUpLists.set(`${d.id}`, ready);
              onList(ready);
              return sent;
            }}
            disabled={saved !== report.report}
            onDone={onDone}
          />
        </>
      )}
    </>
  );
}
