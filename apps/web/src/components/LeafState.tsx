import type { Distribution, DistributionStatus, Leaf } from "@lookthrough/core";
import { client } from "../lib/chain";
import { useWallet } from "../wallet";
import { Action } from "./Action";

interface Props {
  distribution: Distribution;
  status: DistributionStatus;
  leaf: Leaf;
  proof: Uint8Array[];
  spent: boolean;
  onDone(): void;
}

/** Whether a leaf has been paid, and if not, the chance for anyone to pay the fee and deliver it. */
export function LeafState({ distribution: d, status, leaf, proof, spent, onDone }: Props) {
  const { signer } = useWallet();
  if (spent) return leaf.held ? "Collected or moved" : "Yes";
  if (status !== "Open" || leaf.held || !signer) return "Not yet";
  return <Action label="Deliver to owner" quiet run={() => client(signer).push(d.id, leaf, proof)} onDone={onDone} />;
}
