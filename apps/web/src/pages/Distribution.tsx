import type { Recomputed } from "@lookthrough/core";
import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { useEffect, useState } from "react";
import { ErrorNotice } from "../components/Action";
import { Downloads } from "../components/Downloads";
import { Address, explorer, Loading, TxLink, useCopy } from "../components/bits";
import { FundedBy } from "../components/FundedBy";
import { FeaturedTransactions } from "../components/FeaturedTransactions";
import { FollowUp } from "../components/FollowUp";
import { LeafState } from "../components/LeafState";
import { IssuerControls } from "../components/IssuerControls";
import { OwnersTable } from "../components/OwnersTable";
import { Pane } from "../components/Pane";
import { Recompute, SourceNote } from "../components/Verify";
import { formatMoney, type Currency } from "../lib/amount";
import { activity, client, currency, latestLedger, testnet, type Activity } from "../lib/chain";
import { amountsOf, report } from "../lib/distribution";
import { knownNames } from "../lib/knownNames";
import { nextStep, paidInFull, statusText } from "../lib/status";
import { formatDate, formatDuration } from "../lib/text";
import { useAsync } from "../lib/useAsync";

export default function DistributionPage({ id }: { id: bigint }) {
  const head = useAsync(async () => {
    const contract = client();
    const d = await contract.get(id);
    const [status, money, ledger] = await Promise.all([contract.status(id), currency(d.payout), latestLedger()]);
    return { d, status, money, ledger };
  }, `head ${id}`);

  const d = head.data?.d;
  const recorded = d !== undefined && !d.cancelled && head.data!.status !== "AwaitingRecord";
  // a follow-up's list is its issuer's; recomputing it from the ledger would name the wrong people
  const followUp = Boolean(d?.parent);
  const computed = useAsync(async () => (recorded && !followUp ? report(d!) : undefined), `report ${id} ${recorded} ${followUp}`);
  const [filed, setFiled] = useState<Recomputed>();
  const found = filed ?? computed.data;
  const spent = useAsync(async () => {
    const leaves = found?.leaves;
    return leaves && client().spent(id, leaves.map((l) => l.index));
  }, `spent ${id} ${found?.leaves.length} ${head.data?.d.paid}`);
  const events = useAsync(() => activity(id), `activity ${id} ${head.data?.status} ${head.data?.d.paid}`);

  // waiting states change by themselves
  const waiting = head.data && ["AwaitingRecord", "InReview"].includes(head.data.status);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(head.reload, 10_000);
    return () => clearInterval(timer);
  }, [waiting, head.reload]);

  if (!head.data) {
    return (
      <>
        <h1>Payout {String(id)}</h1>
        {head.error !== undefined ? (
          <ErrorNotice error={head.error} title="This payout could not be read" retry={head.reload} />
        ) : (
          <Loading>Reading the contract</Loading>
        )}
      </>
    );
  }

  const { status, money, ledger } = head.data;
  const data = head.data.d;
  const amounts = found && amountsOf(found);
  const names = knownNames();
  const leafOf = (holder: string) => found?.leaves.find((l) => l.holder === holder);
  // published, and money an owner can still collect
  const shareable = Boolean(data.snapshot) && !data.cancelled && data.paid < data.total && status !== "Expired" && status !== "Reclaimed";

  return (
    <>
      <div className="summary">
        <div>
      <h1>
        {formatMoney(data.total, money)} payout, no. {String(id)}
      </h1>
      <p>
        <strong>{statusText(status, data)}.</strong>{" "}
        {paidInFull(status, data) ? "Nothing is left to collect from this payout." : nextStep(status, {
          recordLedger: data.recordLedger,
          claimDeadline: data.claimDeadline,
          opensAt: data.snapshot?.opensAt,
          latestLedger: ledger,
        })}
      </p>
      {status === "AwaitingAttestation" && (
        <p>
          <a href={`#/attest?id=${id}`}>Attest this payout</a>
        </p>
      )}
      {shareable && (
        <div className="actions">
          {status === "Open" && (
            <a className="button" href={`#/collect?payout=${id}`}>
              Collect your share
            </a>
          )}
          {!data.parent && <OwnerLink id={id} />}
        </div>
      )}

        </div>
        <dl className="facts" aria-label="Payout record">
          <dt>Issuer</dt>
          <dd>
            <Address value={data.issuer} />
          </dd>
          <dt>Paid by the fund?</dt>
          <dd>
            <FundedBy d={data} />
          </dd>
          <dt>Fund token</dt>
          <dd>
            <Address value={data.asset} />
          </dd>
          <dt>Payout token</dt>
          <dd>
            {money.symbol} <Address value={data.payout} />
          </dd>
          <dt>Record ledger</dt>
          <dd>{data.recordLedger}, the moment whose holdings count</dd>
          <dt>Claim deadline</dt>
          <dd>{formatDate(data.claimDeadline)}</dd>
          <dt>Review time</dt>
          <dd>{formatDuration(Number(data.reviewSecs))}</dd>
          <dt>Attestor</dt>
          <dd>
            {data.attestor
              ? `ML-DSA-65 key ${bytesToHex(sha256(data.attestor)).slice(0, 16)}, ${data.attested ? "signed" : "not signed yet"}`
              : "None. Only recomputing checks this payout."}
          </dd>
          {data.parent && (
            <>
              <dt>Follows up</dt>
              <dd>
                <a href={`#/d/${data.parent.id}`}>Held amount from payout {String(data.parent.id)}</a>
              </dd>
            </>
          )}
          <dt>Contract</dt>
          <dd>
            <a href={explorer("contract", testnet.distributor)} target="_blank" rel="noreferrer">
              Distributor on the explorer
            </a>
          </dd>
        </dl>
      </div>

      {data.parent ? (
        <FollowUp distribution={data} status={status} money={money} onDone={head.reload} />
      ) : (
      <section aria-label="Who the payout reaches">
        {found && amounts && (
          <>
            <Pane snapshot={found.snapshot} amounts={amounts} currency={money} names={names} table={false} />
            <SourceNote source={found.source} />
          </>
        )}
        {recorded && !found && computed.loading && <Loading>Replaying the ledger to find the owners</Loading>}
        {!found && computed.error !== undefined && <ErrorNotice error={computed.error} title="The owners could not be worked out" retry={computed.reload} />}
        {!recorded && !data.cancelled && <p className="quiet">Owners appear here once ledger {data.recordLedger} has closed.</p>}
      </section>
      )}

      {recorded && !followUp && (
        <section aria-labelledby="verify">
          <h2 id="verify">Check it yourself</h2>
          <Recompute distribution={data} onFile={setFiled} />
          {found && data.snapshot && <Downloads id={id} computed={found} currency={money} spent={spent.data} />}
        </section>
      )}

      {found && amounts && (
        <section aria-labelledby="owners">
          <h2 id="owners">Owners</h2>
          <p className="quiet">
            These rows are computed in your browser. {data.snapshot ? "Use the check above to compare them with what was published." : "Nothing is published yet."}
          </p>
          <OwnersTable
            snapshot={found.snapshot}
            amounts={amounts}
            currency={money}
            names={names}
            extra={{
              title: "Collected",
              cell: (holder) => {
                const leaf = leafOf(holder);
                if (!leaf || !spent.data) return spent.error ? "Unknown" : "Checking";
                return (
                  <LeafState
                    distribution={data}
                    status={status}
                    leaf={leaf}
                    proof={found.tree.proofs[leaf.index]!}
                    spent={spent.data.has(leaf.index)}
                    onDone={head.reload}
                  />
                );
              },
            }}
          />
          {status === "Open" && !paidInFull(status, data) && (
            <p className="quiet">Anyone can deliver an unpaid amount to its owner and pay the fee. The money still goes to the owner.</p>
          )}
          {found.leaves.some((l) => l.held) && (
            <p>
              A held amount belongs to a contract Lookthrough cannot see through, so nobody is guessed at. The holding contract can claim it, or the
              issuer can move it to a follow-up payout.
            </p>
          )}
        </section>
      )}

      <IssuerControls
        distribution={data}
        status={status}
        computed={found}
        currency={money}
        onDone={() => {
          head.reload();
          computed.reload();
        }}
      />

      <section aria-labelledby="record">
        <h2 id="record">Transactions</h2>
        {events.loading && !events.data && <Loading>Reading events</Loading>}
        {events.error !== undefined && <ErrorNotice error={events.error} title="Events could not be read" retry={events.reload} />}
        {events.data?.length === 0 && <p className="quiet">RPC no longer keeps events this old. The explorer has the full history.</p>}
        {events.data?.length === 0 && String(id) === testnet.featuredDistribution && <FeaturedTransactions />}
        {events.data && events.data.length > 0 && <Transactions events={events.data} money={money} />}
      </section>
    </>
  );
}

/** The link names the payout only, never an owner. */
function OwnerLink({ id }: { id: bigint }) {
  const { copied, copy } = useCopy();
  return (
    <button type="button" className="button-quiet" onClick={() => copy(`${location.origin}${location.pathname}#/collect?payout=${id}`)}>
      {copied ? "Copied" : "Copy link for owners"}
    </button>
  );
}

const eventWords: Record<string, string> = {
  announced: "Funded",
  cancelled: "Cancelled and refunded",
  published: "Snapshot published",
  attested: "Attested",
  paid: "Paid to an owner",
  held_resolved: "Held amount moved to a follow-up",
  reclaimed: "Reclaimed by the issuer",
};

function Transactions({ events, money }: { events: Activity[]; money: Currency }) {
  return (
    <div className="scroll">
      <table className="stack">
        <thead>
          <tr>
            <th scope="col">What</th>
            <th scope="col" className="num">
              Amount
            </th>
            <th scope="col" className="num">
              Ledger
            </th>
            <th scope="col">Transaction</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e, i) => {
            const amount = e.data.amount ?? e.data.total ?? e.data.refunded ?? e.data.allocated;
            return (
              <tr key={i}>
                <th scope="row">
                  {eventWords[e.name] ?? e.name}
                  {typeof e.data.child === "bigint" && <a href={`#/d/${e.data.child}`}> payout {String(e.data.child)}</a>}
                </th>
                <td className="num" data-label={typeof amount === "bigint" ? "Amount: " : undefined}>
                  {typeof amount === "bigint" ? formatMoney(amount, money) : ""}
                </td>
                <td className="num" data-label="Ledger: ">
                  {e.ledger}
                </td>
                <td>
                  <TxLink hash={e.txHash} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
