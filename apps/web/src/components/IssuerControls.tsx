import type { Distribution, DistributionStatus, Recomputed } from "@lookthrough/core";
import { useState } from "react";
import { formatMoney, type Currency } from "../lib/amount";
import { client } from "../lib/chain";
import { useWallet } from "../wallet";
import { Action, Done, type Receipt } from "./Action";
import { Address, Notice } from "./bits";

interface Props {
  distribution: Distribution;
  status: DistributionStatus;
  computed?: Recomputed;
  currency: Currency;
  onDone(): void;
}

/** What the connected issuer can do now; renders nothing for anyone else. */
export function IssuerControls({ distribution: d, status, computed, currency, onDone }: Props) {
  const { signer } = useWallet();
  const [receipt, setReceipt] = useState<Receipt & { title: string }>();
  if (!signer || signer.address !== d.issuer) return null;
  const contract = client(signer);
  const money = (v: bigint) => formatMoney(v, currency);

  const publishable = ["AwaitingSnapshot", "AwaitingAttestation", "InReview"].includes(status) && d.paid === 0n;
  // an evidence file cannot be compared with live balances, so it may check a list but never publish one
  const live = computed?.source === "live ledger" ? computed : undefined;
  // the button for a finished step disappears, so its receipt is kept here
  const finished = (title: string) => (sent: Receipt) => {
    setReceipt({ ...sent, title });
    onDone();
  };

  const held = status === "Open" && computed ? computed.leaves.filter((l) => l.held) : [];

  const cancellable = status === "AwaitingRecord" && !d.parent;
  const publishing = publishable && computed !== undefined;
  if (!receipt && !cancellable && !publishing && held.length === 0 && status !== "Expired") return null;

  return (
    <section aria-labelledby="issuer">
      <h2 id="issuer">Your actions as issuer</h2>
      {receipt && <Done {...receipt} />}

      {cancellable && (
        <Action
          label={`Cancel and refund ${money(d.total)}`}
          quiet
          warning="Cancelling ends this payout for good."
          run={() => contract.cancel(d.id)}
          silent
          onDone={finished("Cancelled and refunded")}
        />
      )}

      {publishable && computed && !live && (
        <Notice tone="info" title="Publishing needs the live ledger">
          <p>This list comes from an evidence file, which cannot be compared with live balances.</p>
        </Notice>
      )}

      {publishable && live && (
        <Action
          label={d.snapshot ? "Publish snapshot again" : "Publish snapshot"}
          warning={
            d.snapshot
              ? "Publishing again restarts the review time and removes any attestation."
              : "Owners will be paid from this list. It can only be changed before collection opens."
          }
          run={() =>
            contract.publish(d.id, {
              root: live.tree.root,
              leafCount: live.leaves.length,
              allocated: live.allocated,
              reportHash: live.reportHash,
            })
          }
          silent
          onDone={finished("Snapshot published")}
        />
      )}

      {held.map((leaf) => (
        <Held key={leaf.index} id={d.id} holder={leaf.holder} label={`Move ${money(leaf.amount)} to a follow-up payout`} computed={computed!} index={leaf.index} onDone={onDone} />
      ))}

      {status === "Expired" && (
        <Action
          label={`Reclaim ${money(d.total - d.paid)}`}
          warning="This returns everything not yet paid to you. Owners can no longer collect it."
          run={() => contract.reclaim(d.id)}
          silent
          onDone={finished("Reclaimed")}
        />
      )}
    </section>
  );
}

function Held({ id, holder, label, computed, index, onDone }: { id: bigint; holder: string; label: string; computed: Recomputed; index: number; onDone(): void }) {
  const { signer } = useWallet();
  const [child, setChild] = useState<bigint>();
  return (
    <div>
      <p>
        Held for <Address value={holder} />
      </p>
      <Action
        label={label}
        quiet
        warning="The holding contract can no longer collect this once moved."
        run={async () => {
          if (await client().isSpent(id, index)) throw new Error("This amount has already been collected or moved.");
          const sent = await client(signer).resolveHeld(id, computed.leaves[index]!, computed.tree.proofs[index]!);
          setChild(sent.result);
          return sent;
        }}
        onDone={onDone}
      />
      {child !== undefined && (
        <p>
          <a href={`#/d/${child}`}>Write the list for follow-up payout {String(child)}</a>
        </p>
      )}
    </div>
  );
}
