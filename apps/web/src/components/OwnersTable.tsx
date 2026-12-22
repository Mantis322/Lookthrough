import type { Snapshot } from "@lookthrough/core";
import type { ReactNode } from "react";
import { formatMoney, type Currency } from "../lib/amount";
import { shorten } from "../lib/text";
import { Address } from "./bits";
import { kindWord, type Names } from "./names";

interface Props {
  snapshot: Snapshot;
  amounts: Map<string, bigint>;
  currency: Currency;
  names?: Names;
  /** an extra column, such as whether the owner has collected */
  extra?: { title: string; cell(holder: string): ReactNode };
}

export function OwnersTable({ snapshot, amounts, currency, names = {}, extra }: Props) {
  const contract = (address: string) =>
    names[address] ?? `${kindWord[snapshot.intermediaries.find((i) => i.address === address)?.kind === "vault" ? "vault" : "blend-pool"]} ${shorten(address)}`;
  const via = (path: string[]) => (path.length ? path.map(contract).join(", then ") : "Directly");
  return (
    <div className="scroll">
      <table className="stack">
        <thead>
          <tr>
            <th scope="col">Owner</th>
            <th scope="col">Held through</th>
            {extra && <th scope="col">{extra.title}</th>}
            <th scope="col" className="num">
              Payout
            </th>
          </tr>
        </thead>
        <tbody>
          {snapshot.owners
            .filter((o) => amounts.get(o.holder))
            .map((o) => (
              <tr key={o.holder}>
                <th scope="row">
                  {names[o.holder] && <strong>{names[o.holder]} </strong>}
                  <Address value={o.holder} />
                  {o.held && <span className="hint">Held: {o.reason}</span>}
                </th>
                <td data-label="Held through: ">{o.routes.map((r) => via(r.path)).join("; ")}</td>
                {extra && <td data-label={`${extra.title}: `}>{extra.cell(o.holder)}</td>}
                <td className="num" data-label="Payout: ">{formatMoney(amounts.get(o.holder)!, currency)}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
