import type { Distribution } from "@lookthrough/core";
import { useEffect, useState } from "react";
import { formatMoney, type Currency } from "../lib/amount";
import { client, receiving } from "../lib/chain";
import { parseDestination } from "../lib/destination";
import type { PayoutList } from "../lib/distribution";
import { useWallet } from "../wallet";
import { Action } from "./Action";

interface Props {
  distribution: Distribution;
  money: Currency;
  list: PayoutList;
  index: number;
  onDone?(): void;
}

/** The signed-in holder collects one leaf, to itself or elsewhere. */
export function Claim({ distribution: d, money, list, index, onDone }: Props) {
  const { signer } = useWallet();
  const [done, setDone] = useState(false);
  const [other, setOther] = useState("");
  const [needsTrustline, setNeedsTrustline] = useState(false);
  const leaf = list.leaves[index]!;
  const holder = leaf.holder;
  const amount = formatMoney(leaf.amount, money);

  useEffect(() => {
    receiving(d.payout, holder).then(
      (r) => setNeedsTrustline(r === "no trustline"),
      () => setNeedsTrustline(false),
    );
  }, [d.payout, holder]);

  async function claim() {
    const destination = parseDestination(other || holder);
    let openTrustline = false;
    if (destination.base) {
      const state = await receiving(d.payout, destination.base);
      if (state === "no account") throw new Error("The receiving account does not exist. Fund it with Friendbot first.");
      if (state === "no trustline") {
        if (destination.to !== holder) {
          throw new Error(`The receiving account cannot hold ${money.symbol} yet. Add its trustline, or collect to your own address.`);
        }
        openTrustline = true;
      }
    }
    return client(signer).claim(d.id, leaf, list.tree.proofs[index]!, { to: destination.to, openTrustline });
  }

  return (
    <>
      <details>
        <summary>Pay to another address</summary>
        <div className="field">
          <label htmlFor={`to-${d.id}`}>Receiving address</label>
          <input id={`to-${d.id}`} type="text" value={other} spellCheck={false} onChange={(e) => setOther(e.target.value)} />
          <span className="hint">An exchange or custodian sub-account (M… or W…) works too.</span>
        </div>
      </details>
      {needsTrustline && !other && <p>Your account has no trustline for {money.symbol}. Collecting opens it in the same signature.</p>}
      <Action
        label={`Collect ${amount}`}
        warning="The payment cannot be reversed. Check the receiving address."
        run={claim}
        disabled={done}
        onDone={() => {
          setDone(true);
          onDone?.();
        }}
      />
    </>
  );
}
