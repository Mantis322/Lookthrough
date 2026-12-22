import { useState } from "react";
import { ErrorNotice } from "../components/Action";
import { Loading } from "../components/bits";
import { formatMoney } from "../lib/amount";
import { client, currency } from "../lib/chain";
import { statusText } from "../lib/status";
import { useAsync } from "../lib/useAsync";

const PAGE = 10;

export default function Distributions() {
  const [limit, setLimit] = useState(PAGE);
  const list = useAsync(async () => {
    const { items, total } = await client().list({ limit });
    const rows = await Promise.all(items.map(async (d) => ({ ...d, currency: await currency(d.payout) })));
    return { rows, total };
  }, `list ${limit}`);
  const [shown, setShown] = useState<NonNullable<typeof list.data>>();
  if (list.data && list.data !== shown) setShown(list.data);

  return (
    <>
      <h1>Every payout on the contract</h1>
      {list.error !== undefined && <ErrorNotice error={list.error} title="The payouts could not be read" retry={list.reload} />}
      {shown && shown.rows.length === 0 && (
        <p>
          No payout has been announced yet. <a href="#/sandbox">Run one on testnet</a> or <a href="#/issue">issue your own</a>.
        </p>
      )}
      {shown && shown.rows.length > 0 && (
        <div className="scroll">
          <table className="stack">
            <thead>
              <tr>
                <th scope="col">No.</th>
                <th scope="col">Payout</th>
                <th scope="col" className="num">
                  Record ledger
                </th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Paid
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.rows.map((d) => (
                <tr key={String(d.id)}>
                  <td data-label="No. ">{String(d.id)}</td>
                  <th scope="row">
                    <a href={`#/d/${d.id}`}>{formatMoney(d.total, d.currency)} payout</a>
                  </th>
                  <td className="num" data-label="Record ledger: ">
                    {d.recordLedger}
                  </td>
                  <td>{statusText(d.status, d)}</td>
                  <td className="num" data-label="Paid: ">
                    {formatMoney(d.paid, d.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.loading && <Loading>Reading the contract</Loading>}
      {shown && BigInt(shown.rows.length) < shown.total && !list.loading && (
        <button type="button" className="button-quiet" onClick={() => setLimit(limit + PAGE)}>
          Show older payouts
        </button>
      )}
    </>
  );
}
